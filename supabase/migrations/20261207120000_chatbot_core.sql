-- 학사 챗봇 핵심 스키마·온톨로지 그래프·3등급 권한(RLS)·감사 기록·단일 하이브리드 검색 RPC
-- 근거: ADR 0035(범위·개인정보), 0036(Supabase+pgvector·학번 겹침),
--       0037(bge-m3+2글자 BM25 RRF), 0046(단일 DB RPC·int4range·온톨로지 그래프 2표·서버 경유 RLS 전달),
--       0047(관리자/담당자/운영자·파트·단일 판정 함수 chatbot_can·감사 기록).

create extension if not exists vector;

-- ── 1. 열거형 ────────────────────────────────────────────────────────────────
do $$ begin
  -- review: 운영자 공개 요청(담당자 확인 대기, ADR 0047)
  create type public.chatbot_doc_status as enum ('processing', 'preview', 'review', 'published', 'archived', 'trashed');
exception when duplicate_object then null; end $$;

do $$ begin
  -- admin: 서비스 관리자(전체) / manager: 담당자(교학팀·부처, 파트 단위) / operator: 운영자(학과 조교·교수, 학과 단위)
  create type public.chatbot_admin_role as enum ('admin', 'manager', 'operator');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.chatbot_reply_mode as enum ('curated', 'answer', 'clarify', 'refuse');
exception when duplicate_object then null; end $$;

-- ── 2. 핵심 테이블 ───────────────────────────────────────────────────────

-- 2-1. 파트 (ADR 0047): 담당자가 맡는 '학과 묶음 + 학교 공통 문서 종류'. 관리자가 만들고 담당자에게 지정한다.
create table if not exists public.chatbot_parts (
  id bigserial primary key,
  name text not null unique,
  created_at timestamptz not null default now()
);

-- 파트 범위 1행 = 학과 하나(학과 문서 11·14·15 종류에 적용) 또는 공통 문서 종류 하나
create table if not exists public.chatbot_part_scopes (
  id bigserial primary key,
  part_id bigint not null references public.chatbot_parts (id) on delete cascade,
  dept text,
  category text,
  constraint chatbot_part_scope_one_chk check ((dept is null) <> (category is null)),
  unique nulls not distinct (part_id, dept, category)
);

-- 2-1b. 권한 부여 (ADR 0047): 한 사람이 여러 행(여러 파트·학과)을 가질 수 있다.
-- 등급과 범위 조합은 DB 제약으로 강제한다(automation-portal UserRole 생성자 검사와 같은 역할).
create table if not exists public.chatbot_admin_roles (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.chatbot_admin_role not null,
  part_id bigint references public.chatbot_parts (id) on delete cascade, -- 담당자 필수
  dept text,                                                              -- 운영자 필수
  expires_at timestamptz,                                                 -- 운영자 필수(조교 교체 대비)
  granted_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint chatbot_admin_scope_chk check (
    (role = 'admin' and part_id is null and dept is null) or
    (role = 'manager' and part_id is not null and dept is null) or
    (role = 'operator' and part_id is null and dept is not null and dept <> '전체' and expires_at is not null)
  ),
  unique nulls not distinct (user_id, role, part_id, dept)
);
create index if not exists chatbot_admin_roles_user_idx on public.chatbot_admin_roles (user_id);

-- 2-2. 학사 문서 메타데이터 및 본문
-- year_range: Postgres int4range — '전체'='(,)', '2026'='[2026,2026]', '2023~'='[2023,)', '~2022'='(,2022]'
--             검색 필터(@>)와 업로드 시 학번 겹침 경고(&&)를 문자열 파싱 없이 네이티브 처리한다(ADR 0046 결정 2).
create table if not exists public.chatbot_documents (
  id bigserial primary key,
  doc_key text not null unique,
  title text not null,
  category text not null,              -- '01_학칙규정' .. '15_학과공지'
  college text,                        -- 단과대명 (학과 문서일 때 채움, 표시·그래프용. 권한 판정은 파트·학과로 한다)
  dept text not null default '전체',   -- '전체' 또는 학과명
  campus text not null default '공통', -- '공통' | '천안'
  years_label text not null default '전체',
  year_range int4range not null default '(,)'::int4range,
  url text not null default '',
  source_hash text,                    -- 원본 파일 SHA-256 (주간 증분 수집 변경 감지)
  storage_path text,                   -- 업로드 원본 PDF 경로 (Supabase Storage)
  parsed_text text not null default '',-- 미리보기/오타 수정용 원문
  revised_date text,                   -- 규정 개정일 (예: '2026-11-01')
  status public.chatbot_doc_status not null default 'preview',
  review_note text,                    -- 담당자 반려 사유 (운영자에게 보임)
  replaced_by bigint references public.chatbot_documents (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists chatbot_docs_status_cat_dept_idx on public.chatbot_documents (status, category, dept);
create index if not exists chatbot_docs_year_gist_idx on public.chatbot_documents using gist (year_range);

-- 2-3. 검색용 문서 조각 (청크 + 문서 길이 dl + 1024차원 bge-m3 벡터)
create table if not exists public.chatbot_chunks (
  id bigserial primary key,
  doc_id bigint not null references public.chatbot_documents (id) on delete cascade,
  chunk_idx int not null,
  prefix text not null default '',
  content text not null,
  d2q_questions text[] not null default '{}',
  dl int not null default 0,                -- 청크 총 2글자 토큰 수 (BM25 길이 보정)
  embedding vector(1024),
  unique (doc_id, chunk_idx)
);
create index if not exists chatbot_chunks_doc_idx on public.chatbot_chunks (doc_id);

-- 2-3b. 2글자 BM25 정규화 역색인 (TOAST 병목 해소: M1 실측에서 jsonb bigram_tf는 쿼리당 8~10초,
--       B-Tree PK(term, chunk_id)는 TOAST 해제 0회로 수십 ms 이내에 정확 BM25Okapi를 계산한다)
create table if not exists public.chatbot_chunk_terms (
  term text not null,
  chunk_id bigint not null references public.chatbot_chunks (id) on delete cascade,
  tf smallint not null,
  primary key (term, chunk_id)
);
create index if not exists chatbot_chunk_terms_chunk_idx on public.chatbot_chunk_terms (chunk_id);

-- 2-4. 온톨로지·시간축 그래프 표 2종 (ADR 0046 결정 6: HydraDB 개념을 Postgres에 경량 이식)
-- node_type: 'college' | 'dept' | 'year_band' | 'concept' | 'document'
-- embedding: 개념·학과 노드의 의미 벡터(bge-m3). 키워드 사전 하드코딩 없이 질문 벡터로 노드를 자동 매칭한다.
create table if not exists public.chatbot_graph_nodes (
  id text primary key,
  node_type text not null,
  label text not null,
  doc_id bigint references public.chatbot_documents (id) on delete cascade,
  embedding vector(1024),
  meta jsonb not null default '{}'::jsonb
);
create index if not exists chatbot_gnodes_type_idx on public.chatbot_graph_nodes (node_type);
create index if not exists chatbot_gnodes_doc_idx on public.chatbot_graph_nodes (doc_id);

-- rel: 'belongs_to'(학과→단과대) | 'applies_to'(문서→학과/학번) | 'supersedes'(신판→구판) | 'references'(규정→규정) | 'covers'(문서→개념)
create table if not exists public.chatbot_graph_edges (
  id bigserial primary key,
  src_id text not null references public.chatbot_graph_nodes (id) on delete cascade,
  rel text not null,
  dst_id text not null references public.chatbot_graph_nodes (id) on delete cascade,
  weight real not null default 1.0,
  valid_range int4range not null default '(,)'::int4range,
  meta jsonb not null default '{}'::jsonb,
  unique (src_id, rel, dst_id)
);
create index if not exists chatbot_gedges_src_rel_idx on public.chatbot_graph_edges (src_id, rel);
create index if not exists chatbot_gedges_dst_rel_idx on public.chatbot_graph_edges (dst_id, rel);

-- 2-5. 지정 답 (ADR 0036: 답 못 한/👎 질문에 지정한 답변, LLM보다 우선 매칭)
-- active=false: 운영자가 지정해 담당자 확인을 기다리는 답 (ADR 0047). 검색 RPC는 active만 쓴다.
create table if not exists public.chatbot_curated_answers (
  id bigserial primary key,
  category text not null default '09_FAQ',
  college text,
  dept text not null default '전체',
  question text not null,
  variants text[] not null default '{}',
  answer text not null,
  doc_id bigint references public.chatbot_documents (id) on delete set null,
  embedding vector(1024),
  approved_by uuid references auth.users (id) on delete set null,
  active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2-6. 챗봇 질의 로그 (ADR 0009·0035: 학번·이름·졸업현황 등 개인정보 칼럼 원천 배제)
create table if not exists public.chatbot_logs (
  id bigserial primary key,
  question text not null,
  mode public.chatbot_reply_mode not null,
  top_cos real,
  gap_cos real,
  top_bm25 real,
  chunk_ids bigint[] not null default '{}',
  doc_ids bigint[] not null default '{}',
  model text,
  latency_ms jsonb not null default '{}'::jsonb,
  feedback smallint check (feedback in (-1, 1)),
  college_hint text,
  dept_hint text,
  year_hint int,
  resolved_curated_id bigint references public.chatbot_curated_answers (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists chatbot_logs_unresolved_idx on public.chatbot_logs (created_at desc)
  where resolved_curated_id is null and (mode = 'refuse' or feedback = -1);

-- 2-7. 감사 기록 (ADR 0047, automation-portal AuditLog 방식): 바뀐 일 + 비공개 PDF 내려받기.
-- 변경과 같은 트랜잭션에서 트리거가 쓰므로 서버 코드가 빠뜨릴 수 없다. 고치기·지우기 정책은 두지 않는다.
-- category·dept는 '이 기록이 어느 범위의 일인가'이며, 열람 판정은 문서와 같은 chatbot_can('view', ...)을 쓴다.
create table if not exists public.chatbot_audit_log (
  id bigserial primary key,
  actor_id uuid,          -- null = 시스템(자동 수집·Actions)
  actor_role text not null, -- 그때 대상에 대한 등급: admin | manager | operator | system
  action text not null,   -- doc.create | doc.edit | doc.review | doc.published | doc.preview | doc.trashed | doc.archived | doc.purge | doc.download | curated.* | grant.* | part.*
  target_type text not null, -- document | curated | grant | part
  target_id bigint,
  category text,
  dept text,
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default now()
);
create index if not exists chatbot_audit_created_idx on public.chatbot_audit_log (created_at desc);
create index if not exists chatbot_audit_target_idx on public.chatbot_audit_log (target_type, target_id);

-- ── 3. 권한 판정: 범위 함수 1개 + 판정 함수 1개 (ADR 0047) ────────────────────
-- 규칙의 출처는 chatbot_can() 하나다. 모든 RLS 정책·트리거·RLS를 건너뛰는 함수가 이 함수만 부른다.
-- RLS는 단건 조회와 목록 조회에 같은 정책을 자동으로 붙이므로 '열 수 있다 ⇔ 목록에 보인다'가 구조적으로 성립한다
-- (automation-portal TaskReadPolicy가 canRead와 visibleTo를 한 객체에 둔 것과 같은 목적을 DB가 강제).
-- 권한은 JWT 클레임에 싣지 않고 매번 권한 표에서 읽는다: 회수·만료가 다음 요청부터 바로 적용된다.

create or replace function public.chatbot_is_dept_category(p_category text)
returns boolean
language sql immutable as $$
  select p_category in ('11_교육과정', '14_학과안내', '15_학과공지');
$$;

-- 대상(문서 종류, 학과)에 대한 현재 사용자의 최고 등급: 3 관리자 / 2 담당자 / 1 운영자 / 0 없음
-- 학과가 정해진 대상(학과 문서 종류, 또는 종류가 없는 로그·권한 행)은 학과로, 나머지는 문서 종류로 판정한다.
-- 운영자는 학과로 판정되는 대상에만 닿는다: 학과 이름을 붙인 학칙 같은 공통 종류 문서는 운영자 범위가 아니다.
-- ponytail: 행마다 권한 표를 다시 읽는다. 문서 수천 건 규모에서는 충분, 수만 건이 되면 내 범위를 한 번 펼쳐 조인한다.
create or replace function public.chatbot_scope_level(p_category text, p_dept text)
returns int
language sql stable security definer set search_path = '' as $$
  select coalesce(max(
    case
      when g.role = 'admin' then 3
      when g.role = 'manager' and exists (
        select 1 from public.chatbot_part_scopes s
        where s.part_id = g.part_id
          and ((k.by_dept and s.dept = p_dept)
               or (not k.by_dept and p_category is not null and s.category = p_category))
      ) then 2
      when g.role = 'operator' and k.by_dept and g.dept = p_dept then 1
      else 0
    end), 0)
  from public.chatbot_admin_roles g
  cross join (
    select (p_dept is not null and p_dept <> '전체'
            and (p_category is null or public.chatbot_is_dept_category(p_category))) as by_dept
  ) k
  where g.user_id = auth.uid()
    and (g.expires_at is null or g.expires_at > now());
$$;

-- 행위별 최소 등급 (ADR 0047 표). 윗 등급은 자기 범위 안에서 아랫 등급의 행위를 모두 할 수 있다.
create or replace function public.chatbot_can(p_action text, p_category text, p_dept text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select public.chatbot_scope_level(p_category, p_dept) >= case p_action
    when 'view'    then 1 -- 비공개 문서·답 못 한 질문·감사 기록 보기, 비공개 PDF 내려받기
    when 'edit'    then 1 -- 올리기·미리보기 수정·공개 요청·공개 내리기·휴지통·되돌리기·답 요청
    when 'publish' then 2 -- 공개·승인·반려·겹침 정리(구판 보관)·지정 답 사용
    when 'grant'   then 2 -- 그 학과 운영자 지정·회수 (담당자·관리자 지정은 'admin')
    when 'admin'   then 3 -- 영구 삭제·담당자/관리자 지정·파트 관리·자동 수집 (대상 없이 (null, null)로 부른다)
    else 99
  end;
$$;

-- 감사 기록의 '그때 등급'
create or replace function public.chatbot_actor_role(p_category text, p_dept text)
returns text
language sql stable security definer set search_path = '' as $$
  select case
    when auth.uid() is null then 'system'
    else (array['none', 'operator', 'manager', 'admin'])[public.chatbot_scope_level(p_category, p_dept) + 1]
  end;
$$;

-- 내 권한 목록 (화면 표시용, 만료된 행 제외)
create or replace function public.chatbot_my_grants()
returns table (id bigint, role text, part_id bigint, part_name text, dept text, expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select g.id, g.role::text, g.part_id, p.name, g.dept, g.expires_at
  from public.chatbot_admin_roles g
  left join public.chatbot_parts p on p.id = g.part_id
  where g.user_id = auth.uid() and (g.expires_at is null or g.expires_at > now())
  order by g.role, p.name, g.dept;
$$;

-- 권한 행을 다룰 수 있는가: 운영자 행은 그 학과 'grant'(담당자 이상), 담당자·관리자 행은 관리자만 (한 단계 아래만 부여)
create or replace function public.chatbot_can_grant(p_role public.chatbot_admin_role, p_dept text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when p_role = 'operator' then public.chatbot_can('grant', null, p_dept)
    else public.chatbot_can('admin', null, null)
  end;
$$;

-- 3-1. 문서 상태 규칙: RLS의 '수정' 권한만으로 운영자가 공개하지 못하게 DB가 막는다.
create or replace function public.chatbot_doc_guard()
returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  -- 로그인 사용자 요청(anon·authenticated)만 검사한다. 서버 비밀 키·Actions(service_role·postgres)는
  -- 서버가 chatbot_can으로 먼저 판정한 뒤에만 실행된다(ADR 0047 '우회 경로').
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.status not in ('processing', 'preview') then
      raise exception '새 문서는 미리보기로만 등록할 수 있어요.' using errcode = '42501';
    end if;
    -- 원본 PDF 경로는 자기 문서 폴더(upload/<uuid>/...) 안만: 다른 문서의 PDF 경로를 적어
    -- 서버 비밀 키로 서명받는 것(다른 학과 원본 열람)을 막는다
    if new.storage_path is not null and not (
      new.doc_key ~ '^upload/[0-9a-f-]{36}$'
      and starts_with(new.storage_path, new.doc_key || '/')
      and position('..' in new.storage_path) = 0
    ) then
      raise exception '원본 파일 위치가 올바르지 않아요.' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.doc_key is distinct from old.doc_key or new.storage_path is distinct from old.storage_path then
    raise exception '문서 키와 원본 파일 위치는 바꿀 수 없어요.' using errcode = '42501';
  end if;
  -- 공개 처리 중(Actions)인 문서는 담당자 이상만 고친다: 승인한 내용과 공개되는 내용이 달라지지 않게
  if old.status = 'processing' and not public.chatbot_can('publish', old.category, old.dept) then
    raise exception '처리 중인 문서는 끝난 뒤 고칠 수 있어요.' using errcode = '42501';
  end if;
  if new.status in ('published', 'archived', 'processing') and new.status is distinct from old.status
     and not public.chatbot_can('publish', new.category, new.dept) then
    raise exception '공개·보관·공개 처리 잠금은 담당자 이상만 할 수 있어요.' using errcode = '42501';
  end if;
  if old.status = 'published' and new.status = 'published'
     and not public.chatbot_can('publish', new.category, new.dept) then
    raise exception '공개된 문서는 공개를 내린 뒤 고칠 수 있어요.' using errcode = '42501';
  end if;
  if new.review_note is distinct from old.review_note
     and not public.chatbot_can('publish', new.category, new.dept) then
    raise exception '반려 사유는 담당자 이상만 적을 수 있어요.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists chatbot_doc_guard on public.chatbot_documents;
create trigger chatbot_doc_guard
  before insert or update on public.chatbot_documents
  for each row execute function public.chatbot_doc_guard();

-- 3-2. 마지막 관리자는 회수할 수 없다 (관리 공백 방지)
create or replace function public.chatbot_keep_last_admin()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role = 'admin' and (tg_op = 'DELETE' or new.role <> 'admin')
     and not exists (
       select 1 from public.chatbot_admin_roles g
       where g.role = 'admin' and g.id <> old.id and (g.expires_at is null or g.expires_at > now())
     ) then
    raise exception '마지막 관리자는 회수할 수 없어요.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists chatbot_keep_last_admin on public.chatbot_admin_roles;
create trigger chatbot_keep_last_admin
  before update or delete on public.chatbot_admin_roles
  for each row execute function public.chatbot_keep_last_admin();

-- 3-3. 감사 기록 트리거: 변경과 같은 트랜잭션에서 누가·그때 등급·무엇을·전후 값을 남긴다.
create or replace function public.chatbot_audit()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  r jsonb := coalesce(to_jsonb(new), to_jsonb(old));
  v_type text;
  v_action text;
  v_cat text;
  v_dept text;
begin
  if tg_table_name = 'chatbot_documents' then
    v_type := 'document';
    v_cat := r ->> 'category';
    v_dept := r ->> 'dept';
    v_action := case tg_op
      when 'INSERT' then 'doc.create'
      when 'DELETE' then 'doc.purge'
      else case when (o ->> 'status') is distinct from (n ->> 'status') then 'doc.' || (n ->> 'status') else 'doc.edit' end
    end;
    -- 본문은 커서 감사에 넣지 않고 바뀌었는지만 남긴다
    if tg_op = 'UPDATE' and (o ->> 'parsed_text') is distinct from (n ->> 'parsed_text') then
      n := n || '{"text_changed": true}'::jsonb;
    end if;
    o := o - 'parsed_text';
    n := n - 'parsed_text';
  elsif tg_table_name = 'chatbot_curated_answers' then
    v_type := 'curated';
    v_cat := case when r ->> 'dept' = '전체' then r ->> 'category' end; -- 4-6 정책과 같은 판정 대상
    v_dept := r ->> 'dept';
    v_action := case tg_op
      when 'INSERT' then 'curated.create'
      when 'DELETE' then 'curated.delete'
      else case when not (o ->> 'active')::boolean and (n ->> 'active')::boolean then 'curated.approve' else 'curated.edit' end
    end;
    o := o - 'embedding';
    n := n - 'embedding';
  elsif tg_table_name = 'chatbot_admin_roles' then
    -- 운영자 행은 그 학과 범위(종류 없음 → 학과로 판정), 담당자·관리자 행은 관리자만 본다
    v_type := 'grant';
    v_dept := r ->> 'dept';
    v_action := 'grant.' || case tg_op when 'INSERT' then 'add' when 'DELETE' then 'remove' else 'change' end;
  else
    v_type := 'part'; -- chatbot_parts, chatbot_part_scopes: 관리자만 본다
    v_action := 'part.' || lower(tg_op);
  end if;

  insert into public.chatbot_audit_log
    (actor_id, actor_role, action, target_type, target_id, category, dept, before_data, after_data)
  values
    (auth.uid(), public.chatbot_actor_role(v_cat, v_dept), v_action, v_type, (r ->> 'id')::bigint, v_cat, v_dept, o, n);
  return null;
end;
$$;

drop trigger if exists chatbot_audit on public.chatbot_documents;
create trigger chatbot_audit after insert or update or delete on public.chatbot_documents
  for each row execute function public.chatbot_audit();
drop trigger if exists chatbot_audit on public.chatbot_curated_answers;
create trigger chatbot_audit after insert or update or delete on public.chatbot_curated_answers
  for each row execute function public.chatbot_audit();
drop trigger if exists chatbot_audit on public.chatbot_admin_roles;
create trigger chatbot_audit after insert or update or delete on public.chatbot_admin_roles
  for each row execute function public.chatbot_audit();
drop trigger if exists chatbot_audit on public.chatbot_parts;
create trigger chatbot_audit after insert or update or delete on public.chatbot_parts
  for each row execute function public.chatbot_audit();
drop trigger if exists chatbot_audit on public.chatbot_part_scopes;
create trigger chatbot_audit after insert or update or delete on public.chatbot_part_scopes
  for each row execute function public.chatbot_audit();

-- 3-4. 비공개 PDF 내려받기: 판정 → 감사 기록 → 저장 경로 반환. 서버는 이 경로로만 60초 임시 링크를 만든다.
create or replace function public.chatbot_log_download(p_doc_id bigint)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  d record;
begin
  select id, category, dept, storage_path into d from public.chatbot_documents where id = p_doc_id;
  if not found or d.storage_path is null or not public.chatbot_can('view', d.category, d.dept) then
    raise exception '내려받을 수 없는 문서예요.' using errcode = '42501';
  end if;
  insert into public.chatbot_audit_log (actor_id, actor_role, action, target_type, target_id, category, dept)
  values (auth.uid(), public.chatbot_actor_role(d.category, d.dept), 'doc.download', 'document', d.id, d.category, d.dept);
  return d.storage_path;
end;
$$;

-- ── 4. Row Level Security (RLS) 정책: 모두 chatbot_can() 하나로 판정 ─────────
alter table public.chatbot_parts enable row level security;
alter table public.chatbot_part_scopes enable row level security;
alter table public.chatbot_admin_roles enable row level security;
alter table public.chatbot_documents enable row level security;
alter table public.chatbot_chunks enable row level security;
alter table public.chatbot_chunk_terms enable row level security;
alter table public.chatbot_graph_nodes enable row level security;
alter table public.chatbot_graph_edges enable row level security;
alter table public.chatbot_curated_answers enable row level security;
alter table public.chatbot_logs enable row level security;
alter table public.chatbot_audit_log enable row level security;

-- 4-1. 파트: 관리자는 전체, 담당자는 자기 파트만 읽기. 쓰기는 관리자만.
drop policy if exists parts_select on public.chatbot_parts;
create policy parts_select on public.chatbot_parts
  for select to authenticated
  using (public.chatbot_can('admin', null, null)
         or exists (select 1 from public.chatbot_my_grants() g where g.part_id = chatbot_parts.id));

drop policy if exists parts_write on public.chatbot_parts;
create policy parts_write on public.chatbot_parts
  for all to authenticated
  using (public.chatbot_can('admin', null, null))
  with check (public.chatbot_can('admin', null, null));

drop policy if exists part_scopes_select on public.chatbot_part_scopes;
create policy part_scopes_select on public.chatbot_part_scopes
  for select to authenticated
  using (public.chatbot_can('admin', null, null)
         or exists (select 1 from public.chatbot_my_grants() g where g.part_id = chatbot_part_scopes.part_id));

drop policy if exists part_scopes_write on public.chatbot_part_scopes;
create policy part_scopes_write on public.chatbot_part_scopes
  for all to authenticated
  using (public.chatbot_can('admin', null, null))
  with check (public.chatbot_can('admin', null, null));

-- 4-2. 권한 행: 본인 행 읽기 + 한 단계 아래만 부여·회수
drop policy if exists admin_roles_select on public.chatbot_admin_roles;
create policy admin_roles_select on public.chatbot_admin_roles
  for select to authenticated
  using (user_id = auth.uid() or public.chatbot_can_grant(role, dept));

drop policy if exists admin_roles_manage on public.chatbot_admin_roles;
create policy admin_roles_manage on public.chatbot_admin_roles
  for all to authenticated
  using (public.chatbot_can_grant(role, dept))
  with check (public.chatbot_can_grant(role, dept));

-- 4-3. 문서: 공개 문서는 누구나, 비공개는 범위 안 'view'. 상태 전환 규칙은 chatbot_doc_guard 트리거.
drop policy if exists docs_select on public.chatbot_documents;
create policy docs_select on public.chatbot_documents
  for select to authenticated, anon
  using (status = 'published' or public.chatbot_can('view', category, dept));

drop policy if exists docs_insert on public.chatbot_documents;
create policy docs_insert on public.chatbot_documents
  for insert to authenticated
  with check (public.chatbot_can('edit', category, dept));

drop policy if exists docs_update on public.chatbot_documents;
create policy docs_update on public.chatbot_documents
  for update to authenticated
  using (public.chatbot_can('edit', category, dept))
  with check (public.chatbot_can('edit', category, dept));

drop policy if exists docs_delete on public.chatbot_documents;
create policy docs_delete on public.chatbot_documents
  for delete to authenticated
  using (public.chatbot_can('admin', null, null));

-- 4-4. 청크·역색인: 부모 문서 권한 상속. 청크는 공개할 때만 바뀌므로 쓰기는 'publish'.
drop policy if exists chunks_select on public.chatbot_chunks;
create policy chunks_select on public.chatbot_chunks
  for select to authenticated, anon
  using (exists (
    select 1 from public.chatbot_documents d
    where d.id = chatbot_chunks.doc_id
      and (d.status = 'published' or public.chatbot_can('view', d.category, d.dept))
  ));

drop policy if exists chunks_write on public.chatbot_chunks;
create policy chunks_write on public.chatbot_chunks
  for all to authenticated
  using (exists (
    select 1 from public.chatbot_documents d
    where d.id = chatbot_chunks.doc_id and public.chatbot_can('publish', d.category, d.dept)
  ))
  with check (exists (
    select 1 from public.chatbot_documents d
    where d.id = chatbot_chunks.doc_id and public.chatbot_can('publish', d.category, d.dept)
  ));

drop policy if exists chunk_terms_select on public.chatbot_chunk_terms;
create policy chunk_terms_select on public.chatbot_chunk_terms
  for select to authenticated, anon
  using (exists (
    select 1 from public.chatbot_chunks c
    join public.chatbot_documents d on d.id = c.doc_id
    where c.id = chatbot_chunk_terms.chunk_id
      and (d.status = 'published' or public.chatbot_can('view', d.category, d.dept))
  ));

drop policy if exists chunk_terms_write on public.chatbot_chunk_terms;
create policy chunk_terms_write on public.chatbot_chunk_terms
  for all to authenticated
  using (exists (
    select 1 from public.chatbot_chunks c
    join public.chatbot_documents d on d.id = c.doc_id
    where c.id = chatbot_chunk_terms.chunk_id and public.chatbot_can('publish', d.category, d.dept)
  ))
  with check (exists (
    select 1 from public.chatbot_chunks c
    join public.chatbot_documents d on d.id = c.doc_id
    where c.id = chatbot_chunk_terms.chunk_id and public.chatbot_can('publish', d.category, d.dept)
  ));

-- 4-5. 그래프 노드·엣지: 읽기는 공개(문서 노드는 공개 또는 범위 안), 쓰기는 관리자 또는 그 문서 'publish'
drop policy if exists gnodes_select on public.chatbot_graph_nodes;
create policy gnodes_select on public.chatbot_graph_nodes
  for select to authenticated, anon
  using (
    doc_id is null or exists (
      select 1 from public.chatbot_documents d
      where d.id = chatbot_graph_nodes.doc_id
        and (d.status = 'published' or public.chatbot_can('view', d.category, d.dept))
    )
  );

drop policy if exists gnodes_write on public.chatbot_graph_nodes;
create policy gnodes_write on public.chatbot_graph_nodes
  for all to authenticated
  using (
    public.chatbot_can('admin', null, null) or exists (
      select 1 from public.chatbot_documents d
      where d.id = chatbot_graph_nodes.doc_id and public.chatbot_can('publish', d.category, d.dept)
    )
  )
  with check (
    public.chatbot_can('admin', null, null) or exists (
      select 1 from public.chatbot_documents d
      where d.id = chatbot_graph_nodes.doc_id and public.chatbot_can('publish', d.category, d.dept)
    )
    -- 학과 노드는 그 학과를 공개할 수 있는 사람이 처음 공개할 때 만든다 (publish RPC의 on conflict do nothing도 WITH CHECK를 거친다)
    or (node_type = 'dept' and doc_id is null and public.chatbot_can('publish', null, label))
  );

drop policy if exists gedges_select on public.chatbot_graph_edges;
create policy gedges_select on public.chatbot_graph_edges
  for select to authenticated, anon using (true);

drop policy if exists gedges_write on public.chatbot_graph_edges;
create policy gedges_write on public.chatbot_graph_edges
  for all to authenticated
  using (
    public.chatbot_can('admin', null, null) or exists (
      select 1 from public.chatbot_graph_nodes n
      join public.chatbot_documents d on d.id = n.doc_id
      where n.id = chatbot_graph_edges.src_id and public.chatbot_can('publish', d.category, d.dept)
    )
  )
  with check (
    public.chatbot_can('admin', null, null) or exists (
      select 1 from public.chatbot_graph_nodes n
      join public.chatbot_documents d on d.id = n.doc_id
      where n.id = chatbot_graph_edges.src_id and public.chatbot_can('publish', d.category, d.dept)
    )
  );

-- 4-6. 지정 답: 운영자는 사용 대기(active=false)로만 저장, 사용(active=true)은 담당자 이상.
--      질문 로그와 같이 학과가 정해진 답은 학과로, 공통 답('전체')은 문서 종류로 판정한다.
drop policy if exists curated_select on public.chatbot_curated_answers;
create policy curated_select on public.chatbot_curated_answers
  for select to authenticated, anon
  using (active or public.chatbot_can('view', case when dept = '전체' then category end, dept));

drop policy if exists curated_write on public.chatbot_curated_answers;
drop policy if exists curated_insert on public.chatbot_curated_answers;
create policy curated_insert on public.chatbot_curated_answers
  for insert to authenticated
  with check (public.chatbot_can('edit', case when dept = '전체' then category end, dept) and (not active or public.chatbot_can('publish', case when dept = '전체' then category end, dept)));

-- 고치기는 담당자 이상만: 운영자가 요청한 답을 담당자가 확인한 뒤 승인 전에 바꿔치기하지 못하게 (틀리면 담당자가 지우고 다시 요청)
drop policy if exists curated_update on public.chatbot_curated_answers;
create policy curated_update on public.chatbot_curated_answers
  for update to authenticated
  using (public.chatbot_can('publish', case when dept = '전체' then category end, dept))
  with check (public.chatbot_can('publish', case when dept = '전체' then category end, dept));

drop policy if exists curated_delete on public.chatbot_curated_answers;
create policy curated_delete on public.chatbot_curated_answers
  for delete to authenticated
  using (public.chatbot_can('publish', case when dept = '전체' then category end, dept));

-- 4-7. 질문 로그: 생성은 서버(service_role)만. 학과가 잡힌 질문은 그 학과 범위, 아니면 FAQ 종류 범위.
drop policy if exists logs_admin_select on public.chatbot_logs;
create policy logs_admin_select on public.chatbot_logs
  for select to authenticated
  using (public.chatbot_can('view', case when dept_hint is null then '09_FAQ' end, dept_hint));

drop policy if exists logs_admin_update on public.chatbot_logs;
create policy logs_admin_update on public.chatbot_logs
  for update to authenticated
  using (public.chatbot_can('edit', case when dept_hint is null then '09_FAQ' end, dept_hint))
  with check (public.chatbot_can('edit', case when dept_hint is null then '09_FAQ' end, dept_hint));

-- 4-8. 감사 기록: 범위 안이면 누가 했든 본다(관리자 전체, 담당자 자기 파트, 운영자 자기 학과). 쓰기·고치기·지우기 정책 없음.
drop policy if exists audit_select on public.chatbot_audit_log;
create policy audit_select on public.chatbot_audit_log
  for select to authenticated
  using (public.chatbot_can('view', category, dept));

-- ── 5. 핵심 검색·관리 RPC 3종 ────────────────────────────────────────────────

-- 5-1. 학번 겹침 경고 및 대체 후보 조회 (ADR 0036 + int4range && 연산자)
create or replace function public.chatbot_find_year_overlaps(
  p_category text,
  p_dept text,
  p_year_range int4range,
  p_exclude_id bigint default null
)
returns table (id bigint, title text, years_label text, year_range int4range, updated_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select d.id, d.title, d.years_label, d.year_range, d.updated_at
  from public.chatbot_documents d
  where d.status = 'published'
    and d.category = p_category
    and d.dept = p_dept
    and d.year_range && p_year_range
    and (p_exclude_id is null or d.id <> p_exclude_id)
  order by d.updated_at desc;
$$;

-- 5-2. 0단계: 담당자 지정 답 우선 매칭 (학과 미지정 시 공통 '전체' 답만 매칭해 타 학과 답 유출 방지)
create or replace function public.match_chatbot_curated(
  p_query_emb vector(1024),
  p_dept text default null,
  p_threshold real default 0.88
)
returns table (
  curated_id bigint, question text, answer text,
  doc_id bigint, doc_title text, doc_url text, cosine_sim real
)
language sql stable security definer set search_path = public, extensions as $$
  select
    ca.id as curated_id, ca.question, ca.answer,
    ca.doc_id, coalesce(d.title, '') as doc_title, coalesce(d.url, '') as doc_url,
    (1 - (ca.embedding <=> p_query_emb))::real as cosine_sim
  from public.chatbot_curated_answers ca
  left join public.chatbot_documents d on d.id = ca.doc_id
  where ca.active = true
    and ca.embedding is not null
    and (ca.dept = '전체' or (p_dept is not null and ca.dept = p_dept))
    and (1 - (ca.embedding <=> p_query_emb)) >= p_threshold
  order by ca.embedding <=> p_query_emb asc
  limit 1;
$$;

-- 5-3. 단일 DB 왕복 하이브리드 검색: 느슨한(나이브) 온톨로지 그래프 + 학번/학과 소프트 가점 + B-Tree BM25Okapi + pgvector + RRF(k=60)
-- 설계 근거:
--   - 학번·학과를 하드 WHERE로 잘라내면 예외·공지 문서가 누락될 수 있어, 공개 상태와 명시 선택만 하드 필터로 두고
--     학번·학과 일치는 RRF 가점(소프트 부스트)으로 반영한다.
--   - 온톨로지는 하드코딩 키워드뿐 아니라 문서 벡터 기반 자동 연결(related_to) 엣지까지 2홉 확장한다.
--   - B-Tree 역색인(chatbot_chunk_terms) + plpgsql force_custom_plan으로 14초 Generic Plan 병목을 ~60ms로 해소했다.
create or replace function public.match_chatbot_chunks(
  p_query_emb vector(1024),
  p_query_terms text[],
  p_concept_ids text[] default '{}',
  p_year int default null,
  p_dept text default null,
  p_selected_doc_id bigint default null,
  p_limit int default 8,
  p_rrf_k int default 60,
  p_graph_weight real default 0.5
)
returns table (
  chunk_id bigint,
  doc_id bigint,
  doc_key text,
  doc_title text,
  doc_url text,
  category text,
  dept text,
  years_label text,
  prefix text,
  content text,
  cosine_sim real,
  bm25_score real,
  graph_score real,
  rrf_score real
)
language plpgsql stable security definer
set search_path = public, extensions
set plan_cache_mode = force_custom_plan as $$
#variable_conflict use_column
begin
return query
with
  -- 1) 공개 문서 + 명시 선택만 하드 필터 (학번·학과는 소프트 가점으로 누락 방지)
  eligible_docs as materialized (
    select
      d.id, d.doc_key, d.title, d.url, d.category, d.dept, d.years_label,
      (
        case
          when p_year is null then 0.0
          when d.year_range = '(,)'::int4range then 0.0
          when d.year_range @> p_year then 0.004
          else -0.005
        end
        +
        case
          when p_dept is null then 0.0
          when d.dept = p_dept then 0.005
          when d.dept = '전체' then 0.0
          else -0.004
        end
      )::float8 as meta_boost
    from public.chatbot_documents d
    where d.status = 'published'
      and (p_selected_doc_id is null or d.id = p_selected_doc_id)
  ),
  corpus_stats as (
    select
      greatest(count(*)::float8, 1.0) as n_docs,
      greatest(coalesce(avg(c.dl)::float8, 1.0), 1.0) as avg_dl
    from public.chatbot_chunks c
    join eligible_docs d on d.id = c.doc_id
  ),
  -- 2) Dense: pgvector 정확 코사인 유사도 상위 50 청크 (embedding을 읽는 유일한 스캔)
  dense_top as materialized (
    select
      c.id as chunk_id,
      c.doc_id,
      (1 - (c.embedding <=> p_query_emb))::float8 as cos_sim,
      row_number() over (order by c.embedding <=> p_query_emb asc) as rn
    from public.chatbot_chunks c
    join eligible_docs d on d.id = c.doc_id
    where c.embedding is not null
    order by c.embedding <=> p_query_emb asc
    limit 50
  ),
  -- 3) Sparse: 정규화 역색인(chatbot_chunk_terms) B-Tree PK(term, chunk_id) 조회로 BM25Okapi(k1=1.5, b=0.75) 계산
  bm25_hits as materialized (
    select
      t.chunk_id,
      c.doc_id,
      c.dl::float8 as dl,
      t.term,
      t.tf::float8 as tf
    from public.chatbot_chunk_terms t
    join public.chatbot_chunks c on c.id = t.chunk_id
    join eligible_docs d on d.id = c.doc_id
    where t.term = any(coalesce(p_query_terms, '{}'::text[]))
  ),
  term_df as (
    select term, count(*)::float8 as df
    from bm25_hits
    group by term
  ),
  bm25_top as materialized (
    select
      h.chunk_id,
      h.doc_id,
      sum(
        ln(((cs.n_docs - td.df + 0.5) / (td.df + 0.5)) + 1.0) *
        (h.tf * 2.5 / (h.tf + 1.5 * (0.25 + 0.75 * (h.dl / cs.avg_dl))))
      ) as bm25,
      row_number() over (
        order by sum(
          ln(((cs.n_docs - td.df + 0.5) / (td.df + 0.5)) + 1.0) *
          (h.tf * 2.5 / (h.tf + 1.5 * (0.25 + 0.75 * (h.dl / cs.avg_dl))))
        ) desc
      ) as rn
    from bm25_hits h
    join term_df td on td.term = h.term
    cross join corpus_stats cs
    group by h.chunk_id, h.doc_id
    order by bm25 desc
    limit 50
  ),
  -- 4) 프레임 기반 모델 주도 온톨로지 그래프 (키워드 하드코딩 0줄):
  --    - 질문 벡터(p_query_emb)로 개념(concept)·학과(dept) 노드를 의미 유사도로 자동 매칭
  --    - 1홉: 자동 매칭된 개념/학과 노드 + Dense 상위 문서(시드)
  --    - 2홉: 시드 문서에서 references(규정 참조) · supersedes(개정) · related_to(자동 의미 연결) 확장
  auto_concept_nodes as (
    select n.id, (1 - (n.embedding <=> p_query_emb))::float8 as sim
    from public.chatbot_graph_nodes n
    where n.node_type = 'concept'
      and n.embedding is not null
      and (1 - (n.embedding <=> p_query_emb)) >= 0.52
    order by n.embedding <=> p_query_emb asc
    limit 4
  ),
  dense_seed_docs as (
    select doc_id, max(cos_sim) as g_sc
    from dense_top
    where rn <= 8
    group by doc_id
  ),
  graph_hop1 as (
    select n_src.doc_id, sum(e.weight * acn.sim)::float8 as g_sc
    from auto_concept_nodes acn
    join public.chatbot_graph_edges e on e.rel = 'covers' and e.dst_id = acn.id
    join public.chatbot_graph_nodes n_src on n_src.id = e.src_id
    join eligible_docs ed on ed.id = n_src.doc_id
    group by n_src.doc_id
    union all
    select n_src.doc_id, sum(e.weight)::float8 as g_sc
    from public.chatbot_graph_edges e
    join public.chatbot_graph_nodes n_src on n_src.id = e.src_id
    join eligible_docs ed on ed.id = n_src.doc_id
    where (
      (cardinality(p_concept_ids) > 0 and e.rel = 'covers' and e.dst_id = any(p_concept_ids))
      or (p_dept is not null and e.rel = 'applies_to' and e.dst_id = 'dept:' || p_dept)
    )
    group by n_src.doc_id
    union all
    select doc_id, g_sc from dense_seed_docs
  ),
  graph_hop1_agg as (
    select doc_id, sum(g_sc) as g_sc from graph_hop1 group by doc_id
  ),
  graph_hop2 as (
    select n_dst.doc_id, sum(e.weight * 0.45)::float8 as g_sc
    from (select doc_id from graph_hop1_agg order by g_sc desc limit 8) seeds
    join public.chatbot_graph_nodes n_src on n_src.doc_id = seeds.doc_id
    join public.chatbot_graph_edges e on e.src_id = n_src.id and e.rel in ('references', 'supersedes', 'related_to')
    join public.chatbot_graph_nodes n_dst on n_dst.id = e.dst_id
    join eligible_docs ed on ed.id = n_dst.doc_id
    group by n_dst.doc_id
  ),
  graph_docs as (
    select
      u.doc_id,
      sum(u.g_sc) as g_score,
      row_number() over (order by sum(u.g_sc) desc) as doc_rn
    from (select doc_id, g_sc from graph_hop1_agg union all select doc_id, g_sc from graph_hop2) u
    group by u.doc_id
    order by sum(u.g_sc) desc
    limit 30
  ),
  -- 5) RRF(k=60) + 소프트 학번/학과 가점 융합
  all_cands as (
    select chunk_id from dense_top
    union
    select chunk_id from bm25_top
  ),
  fused as (
    select
      c.id as chunk_id,
      c.doc_id,
      c.prefix,
      c.content,
      coalesce(dt.cos_sim, 1 - (c.embedding <=> p_query_emb), 0.0)::real as cosine_sim,
      coalesce(bt.bm25, 0.0)::real as bm25_score,
      coalesce(gd.g_score, 0.0)::real as graph_score,
      (
        coalesce(1.0 / (p_rrf_k + dt.rn), 0.0)
        + coalesce(1.0 / (p_rrf_k + bt.rn), 0.0)
        + coalesce(p_graph_weight / (p_rrf_k + gd.doc_rn), 0.0)
        + d.meta_boost
      )::real as rrf_score
    from all_cands ac
    join public.chatbot_chunks c on c.id = ac.chunk_id
    join eligible_docs d on d.id = c.doc_id
    left join dense_top dt on dt.chunk_id = ac.chunk_id
    left join bm25_top bt on bt.chunk_id = ac.chunk_id
    left join graph_docs gd on gd.doc_id = c.doc_id
  )
select
  f.chunk_id,
  d.id as doc_id,
  d.doc_key,
  d.title as doc_title,
  d.url as doc_url,
  d.category,
  d.dept,
  d.years_label,
  f.prefix,
  f.content,
  f.cosine_sim,
  f.bm25_score,
  f.graph_score,
  f.rrf_score
from fused f
join eligible_docs d on d.id = f.doc_id
order by f.rrf_score desc, f.cosine_sim desc
limit p_limit;
end;
$$;

-- 5-4. 관리자 문서 '공개' 원자적 트랜잭션 RPC (중간 실패 시 청크 공백 방지 + RLS 권한 검증 내장)
create or replace function public.publish_chatbot_document(
  p_doc_id bigint,
  p_chunks jsonb,
  p_replace_doc_id bigint default null
)
returns int
language plpgsql security invoker set search_path = public, extensions as $$
declare
  v_doc record;
  v_item jsonb;
  v_cid bigint;
  v_cnt int := 0;
  v_node_id text;
begin
  select id, doc_key, title, category, college, dept, years_label, status into v_doc
  from public.chatbot_documents
  where id = p_doc_id;
  if not found then
    raise exception '문서를 찾을 수 없거나 권한이 없습니다.';
  end if;
  if not public.chatbot_can('publish', v_doc.category, v_doc.dept) then
    raise exception '이 문서를 공개할 권한이 없습니다.' using errcode = '42501';
  end if;
  if v_doc.status not in ('preview', 'review', 'published') then
    raise exception '미리보기·승인 대기 문서만 공개할 수 있어요.' using errcode = '22023';
  end if;
  -- 구판도 공개 권한 범위 안이어야 한다(RLS에 가려 0행 갱신으로 조용히 넘어가지 않게 명시 확인)
  if p_replace_doc_id is not null and p_replace_doc_id <> p_doc_id and not exists (
    select 1 from public.chatbot_documents r
    where r.id = p_replace_doc_id and public.chatbot_can('publish', r.category, r.dept)
  ) then
    raise exception '교체할 구판을 보관할 권한이 없습니다.' using errcode = '42501';
  end if;

  delete from public.chatbot_chunks where doc_id = p_doc_id;

  for v_item in select * from jsonb_array_elements(p_chunks) loop
    insert into public.chatbot_chunks (doc_id, chunk_idx, prefix, content, dl, embedding)
    values (
      p_doc_id,
      (v_item ->> 'chunkIdx')::int,
      coalesce(v_item ->> 'prefix', v_doc.title),
      coalesce(v_item ->> 'content', ''),
      coalesce((v_item ->> 'dl')::int, 0),
      (v_item ->> 'embedding')::vector(1024)
    )
    returning id into v_cid;

    insert into public.chatbot_chunk_terms (term, chunk_id, tf)
    select kv.key, v_cid, least((kv.value)::int, 32767)::smallint
    from jsonb_each_text(coalesce(v_item -> 'bigramTf', '{}'::jsonb)) as kv;

    v_cnt := v_cnt + 1;
  end loop;

  update public.chatbot_documents
  set status = 'published', review_note = null, updated_at = now()
  where id = p_doc_id;

  if p_replace_doc_id is not null and p_replace_doc_id <> p_doc_id then
    update public.chatbot_documents
    set status = 'archived', replaced_by = p_doc_id, updated_at = now()
    where id = p_replace_doc_id;
  end if;

  -- 문서 노드 + 학과·학번 적용 엣지 + 구판 대체 엣지를 같은 트랜잭션에서 동기화
  v_node_id := 'doc:' || v_doc.doc_key;
  insert into public.chatbot_graph_nodes (id, node_type, label, doc_id)
  values (v_node_id, 'document', v_doc.title, p_doc_id)
  on conflict (id) do update set label = excluded.label, doc_id = excluded.doc_id;

  if v_doc.dept is not null and v_doc.dept <> '전체' then
    insert into public.chatbot_graph_nodes (id, node_type, label)
    values ('dept:' || v_doc.dept, 'dept', v_doc.dept)
    on conflict (id) do nothing;
    insert into public.chatbot_graph_edges (src_id, rel, dst_id, weight)
    values (v_node_id, 'applies_to', 'dept:' || v_doc.dept, 1.0)
    on conflict (src_id, rel, dst_id) do nothing;
  end if;

  if p_replace_doc_id is not null and p_replace_doc_id <> p_doc_id then
    insert into public.chatbot_graph_edges (src_id, rel, dst_id, weight)
    select v_node_id, 'supersedes', n.id, 1.0
    from public.chatbot_graph_nodes n
    where n.doc_id = p_replace_doc_id
    on conflict (src_id, rel, dst_id) do nothing;
  end if;

  return v_cnt;
end;
$$;

-- 5-5. 담당자 겹침 정리 (ADR 0047): 내 'publish' 범위 안 공개 문서끼리 내용이 거의 같거나,
--      같은 종류·학과이면서 적용 학번이 겹치고 내용도 비슷한 쌍. 첫 조각 벡터로 비교한다.
-- ponytail: 범위 안 문서 쌍을 전부 비교(O(n²)). 파트당 수백 건 규모 전제, 수천 건이면 HNSW 근접 탐색으로 바꾼다.
-- 기준값 0.95·0.85는 측정 전 출발값이며 운영 결과로 조정한다(확인 불가).
create or replace function public.chatbot_scope_overlaps(p_same_cos real default 0.95, p_year_cos real default 0.85)
returns table (
  a_id bigint, a_title text, a_years text,
  b_id bigint, b_title text, b_years text,
  category text, dept text, cosine_sim real, year_overlap boolean
)
language sql stable security invoker set search_path = public, extensions as $$
  with mine as (
    select d.id, d.title, d.years_label, d.category, d.dept, d.year_range, c.embedding
    from public.chatbot_documents d
    join public.chatbot_chunks c on c.doc_id = d.id and c.chunk_idx = 0 and c.embedding is not null
    where d.status = 'published' and public.chatbot_can('publish', d.category, d.dept)
  ),
  pairs as (
    select a.id as a_id, a.title as a_title, a.years_label as a_years,
           b.id as b_id, b.title as b_title, b.years_label as b_years,
           a.category, a.dept,
           (1 - (a.embedding <=> b.embedding))::real as cosine_sim,
           (a.category = b.category and a.dept = b.dept and a.year_range && b.year_range) as year_overlap
    from mine a join mine b on a.id < b.id
  )
  select * from pairs
  where cosine_sim >= p_same_cos or (year_overlap and cosine_sim >= p_year_cos)
  order by cosine_sim desc
  limit 200;
$$;

-- 권한 정리: 검색 RPC는 service_role만(서버 경유), 나머지는 authenticated(RLS·chatbot_can 적용)
revoke execute on function public.match_chatbot_curated(vector, text, real) from public, anon, authenticated;
grant execute on function public.match_chatbot_curated(vector, text, real) to service_role;

revoke execute on function public.match_chatbot_chunks(vector, text[], text[], int, text, bigint, int, int, real) from public, anon, authenticated;
grant execute on function public.match_chatbot_chunks(vector, text[], text[], int, text, bigint, int, int, real) to service_role;

grant execute on function public.chatbot_find_year_overlaps(text, text, int4range, bigint) to authenticated, service_role;
grant execute on function public.chatbot_my_grants() to authenticated, service_role;
grant execute on function public.chatbot_can(text, text, text) to authenticated, service_role;
revoke execute on function public.chatbot_log_download(bigint) from public, anon;
grant execute on function public.chatbot_log_download(bigint) to authenticated;
revoke execute on function public.chatbot_scope_overlaps(real, real) from public, anon;
grant execute on function public.chatbot_scope_overlaps(real, real) to authenticated;
grant execute on function public.publish_chatbot_document(bigint, jsonb, bigint) to authenticated, service_role;

-- 감사 기록은 트리거·내려받기 함수(소유자 권한)만 쓴다. API 역할에서는 쓰기·고치기·지우기를 뺏는다.
revoke insert, update, delete, truncate on table public.chatbot_audit_log from public, anon, authenticated, service_role;
