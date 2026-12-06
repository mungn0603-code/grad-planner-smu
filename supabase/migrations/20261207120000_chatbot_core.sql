-- 학사 챗봇 핵심 스키마·온톨로지 그래프·3단계 RLS·단일 하이브리드 검색 RPC
-- 근거: ADR 0035(범위·개인정보), 0036(Supabase+pgvector·관리자 3단계 RLS·학번 겹침),
--       0037(bge-m3+2글자 BM25 RRF), 0046(단일 DB RPC·int4range·온톨로지 그래프 2표·서버 경유 RLS 전달).

create extension if not exists vector;

-- ── 1. 열거형 ────────────────────────────────────────────────────────────────
do $$ begin
  create type public.chatbot_doc_status as enum ('processing', 'preview', 'published', 'archived', 'trashed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.chatbot_admin_role as enum ('super_admin', 'college_admin', 'dept_admin');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.chatbot_reply_mode as enum ('curated', 'answer', 'clarify', 'refuse');
exception when duplicate_object then null; end $$;

-- ── 2. 핵심 테이블 7종 ───────────────────────────────────────────────────────

-- 2-1. 관리자 3단계 권한 (ADR 0036: 전체 관리자 / 단과대 운영자 / 학과 담당자)
create table if not exists public.chatbot_admin_roles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role public.chatbot_admin_role not null,
  college text, -- college_admin 필수
  dept text,    -- dept_admin 필수
  granted_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chatbot_admin_scope_chk check (
    (role = 'super_admin' and college is null and dept is null) or
    (role = 'college_admin' and college is not null and dept is null) or
    (role = 'dept_admin' and college is not null and dept is not null)
  )
);

-- 2-2. 학사 문서 메타데이터 및 본문
-- year_range: Postgres int4range — '전체'='(,)', '2026'='[2026,2026]', '2023~'='[2023,)', '~2022'='(,2022]'
--             검색 필터(@>)와 업로드 시 학번 겹침 경고(&&)를 문자열 파싱 없이 네이티브 처리한다(ADR 0046 결정 2).
create table if not exists public.chatbot_documents (
  id bigserial primary key,
  doc_key text not null unique,
  title text not null,
  category text not null,              -- '01_학칙규정' .. '15_학과공지'
  college text,                        -- 단과대명 (학과 문서일 때 채움, college_admin RLS 기준)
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

-- 2-5. 담당자 지정 답 (ADR 0036: 답 못 한/👎 질문에 담당자가 승인한 답변, LLM보다 우선 매칭)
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
  active boolean not null default true,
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

-- ── 3. Supabase Custom Access Token Auth Hook & 3단계 권한 헬퍼 ──────────────

-- JWT 발행 시 admin_role / admin_college / admin_dept 클레임 주입 (Supabase 공식 RBAC 가이드)
create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  claims jsonb := coalesce(event->'claims', '{}'::jsonb);
  r record;
begin
  select role, college, dept into r
  from public.chatbot_admin_roles
  where user_id = (event->>'user_id')::uuid;

  if found then
    claims := jsonb_set(claims, '{admin_role}', to_jsonb(r.role::text));
    claims := jsonb_set(claims, '{admin_college}', coalesce(to_jsonb(r.college), 'null'::jsonb));
    claims := jsonb_set(claims, '{admin_dept}', coalesce(to_jsonb(r.dept), 'null'::jsonb));
  else
    claims := jsonb_set(claims, '{admin_role}', 'null'::jsonb);
    claims := jsonb_set(claims, '{admin_college}', 'null'::jsonb);
    claims := jsonb_set(claims, '{admin_dept}', 'null'::jsonb);
  end if;

  return jsonb_set(event, '{claims}', claims);
end;
$$;

-- 학과 문서 여부: 01~10 학교 공통, 12 SM-CDR, 13 교양은 전체 관리자만 관리(ADR 0036)
create or replace function public.chatbot_is_dept_category(p_category text)
returns boolean
language sql immutable as $$
  select p_category in ('11_교육과정', '14_학과안내', '15_학과공지');
$$;

-- 현재 사용자 권한 조회: 쓰기(p_fresh=true)는 admin_roles PK 1행 재조회로 권한 회수 직후 공백을 막는다
create or replace function public.chatbot_current_role(p_fresh boolean default false)
returns table (role text, college text, dept text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_fresh then
    return query
      select r.role::text, r.college, r.dept
      from public.chatbot_admin_roles r
      where r.user_id = auth.uid();
  else
    return query
      select
        nullif(auth.jwt() ->> 'admin_role', ''),
        nullif(auth.jwt() ->> 'admin_college', ''),
        nullif(auth.jwt() ->> 'admin_dept', '');
  end if;
end;
$$;

create or replace function public.chatbot_is_super_admin(p_fresh boolean default true)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.chatbot_current_role(p_fresh) where role = 'super_admin');
$$;

create or replace function public.chatbot_can_manage_doc(
  p_category text, p_college text, p_dept text, p_fresh boolean default false
)
returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  r record;
begin
  select * into r from public.chatbot_current_role(p_fresh) limit 1;
  if r.role is null then return false; end if;
  if r.role = 'super_admin' then return true; end if;
  if not public.chatbot_is_dept_category(p_category) then return false; end if;
  if r.role = 'college_admin' then
    return p_college is not null and p_college = r.college;
  end if;
  if r.role = 'dept_admin' then
    return p_dept is not null and p_dept <> '전체' and p_dept = r.dept;
  end if;
  return false;
end;
$$;

-- ── 4. Row Level Security (RLS) 정책 ─────────────────────────────────────────
alter table public.chatbot_admin_roles enable row level security;
alter table public.chatbot_documents enable row level security;
alter table public.chatbot_chunks enable row level security;
alter table public.chatbot_chunk_terms enable row level security;
alter table public.chatbot_graph_nodes enable row level security;
alter table public.chatbot_graph_edges enable row level security;
alter table public.chatbot_curated_answers enable row level security;
alter table public.chatbot_logs enable row level security;

-- 4-1. chatbot_admin_roles: 본인 읽기 + super_admin 전체 관리 + college_admin 소속 단과대 dept_admin만 관리
drop policy if exists admin_roles_self_select on public.chatbot_admin_roles;
create policy admin_roles_self_select on public.chatbot_admin_roles
  for select to authenticated
  using (
    user_id = auth.uid()
    or public.chatbot_is_super_admin(true)
    or exists (
      select 1 from public.chatbot_current_role(true) r
      where r.role = 'college_admin' and chatbot_admin_roles.role = 'dept_admin' and chatbot_admin_roles.college = r.college
    )
  );

drop policy if exists admin_roles_manage on public.chatbot_admin_roles;
create policy admin_roles_manage on public.chatbot_admin_roles
  for all to authenticated
  using (
    public.chatbot_is_super_admin(true)
    or exists (
      select 1 from public.chatbot_current_role(true) r
      where r.role = 'college_admin' and chatbot_admin_roles.role = 'dept_admin' and chatbot_admin_roles.college = r.college
    )
  )
  with check (
    public.chatbot_is_super_admin(true)
    or exists (
      select 1 from public.chatbot_current_role(true) r
      where r.role = 'college_admin' and chatbot_admin_roles.role = 'dept_admin' and chatbot_admin_roles.college = r.college
    )
  );

-- 4-2. chatbot_documents: 공개 문서는 읽기 가능, 관리 범위 내 읽기·작성·수정 가능, 영구 삭제는 super_admin만(ADR 0036)
drop policy if exists docs_select on public.chatbot_documents;
create policy docs_select on public.chatbot_documents
  for select to authenticated, anon
  using (status = 'published' or public.chatbot_can_manage_doc(category, college, dept, false));

drop policy if exists docs_insert on public.chatbot_documents;
create policy docs_insert on public.chatbot_documents
  for insert to authenticated
  with check (public.chatbot_can_manage_doc(category, college, dept, true));

drop policy if exists docs_update on public.chatbot_documents;
create policy docs_update on public.chatbot_documents
  for update to authenticated
  using (public.chatbot_can_manage_doc(category, college, dept, true))
  with check (public.chatbot_can_manage_doc(category, college, dept, true));

drop policy if exists docs_delete on public.chatbot_documents;
create policy docs_delete on public.chatbot_documents
  for delete to authenticated
  using (public.chatbot_is_super_admin(true));

-- 4-3. chatbot_chunks: 부모 문서 권한을 그대로 상속
drop policy if exists chunks_select on public.chatbot_chunks;
create policy chunks_select on public.chatbot_chunks
  for select to authenticated, anon
  using (exists (
    select 1 from public.chatbot_documents d
    where d.id = chatbot_chunks.doc_id
      and (d.status = 'published' or public.chatbot_can_manage_doc(d.category, d.college, d.dept, false))
  ));

drop policy if exists chunks_write on public.chatbot_chunks;
create policy chunks_write on public.chatbot_chunks
  for all to authenticated
  using (exists (
    select 1 from public.chatbot_documents d
    where d.id = chatbot_chunks.doc_id and public.chatbot_can_manage_doc(d.category, d.college, d.dept, true)
  ))
  with check (exists (
    select 1 from public.chatbot_documents d
    where d.id = chatbot_chunks.doc_id and public.chatbot_can_manage_doc(d.category, d.college, d.dept, true)
  ));

-- 4-3b. chatbot_chunk_terms: 부모 청크의 문서 권한을 상속
drop policy if exists chunk_terms_select on public.chatbot_chunk_terms;
create policy chunk_terms_select on public.chatbot_chunk_terms
  for select to authenticated, anon
  using (exists (
    select 1 from public.chatbot_chunks c
    join public.chatbot_documents d on d.id = c.doc_id
    where c.id = chatbot_chunk_terms.chunk_id
      and (d.status = 'published' or public.chatbot_can_manage_doc(d.category, d.college, d.dept, false))
  ));

drop policy if exists chunk_terms_write on public.chatbot_chunk_terms;
create policy chunk_terms_write on public.chatbot_chunk_terms
  for all to authenticated
  using (exists (
    select 1 from public.chatbot_chunks c
    join public.chatbot_documents d on d.id = c.doc_id
    where c.id = chatbot_chunk_terms.chunk_id and public.chatbot_can_manage_doc(d.category, d.college, d.dept, true)
  ))
  with check (exists (
    select 1 from public.chatbot_chunks c
    join public.chatbot_documents d on d.id = c.doc_id
    where c.id = chatbot_chunk_terms.chunk_id and public.chatbot_can_manage_doc(d.category, d.college, d.dept, true)
  ));

-- 4-4. 그래프 노드·엣지: 읽기는 공개(문서 노드는 공개 또는 관리 범위), 쓰기는 관리자
drop policy if exists gnodes_select on public.chatbot_graph_nodes;
create policy gnodes_select on public.chatbot_graph_nodes
  for select to authenticated, anon
  using (
    doc_id is null or exists (
      select 1 from public.chatbot_documents d
      where d.id = chatbot_graph_nodes.doc_id
        and (d.status = 'published' or public.chatbot_can_manage_doc(d.category, d.college, d.dept, false))
    )
  );

drop policy if exists gnodes_write on public.chatbot_graph_nodes;
create policy gnodes_write on public.chatbot_graph_nodes
  for all to authenticated
  using (
    public.chatbot_is_super_admin(true) or (
      doc_id is not null and exists (
        select 1 from public.chatbot_documents d
        where d.id = chatbot_graph_nodes.doc_id and public.chatbot_can_manage_doc(d.category, d.college, d.dept, true)
      )
    )
  )
  with check (
    public.chatbot_is_super_admin(true) or (
      doc_id is not null and exists (
        select 1 from public.chatbot_documents d
        where d.id = chatbot_graph_nodes.doc_id and public.chatbot_can_manage_doc(d.category, d.college, d.dept, true)
      )
    )
  );

drop policy if exists gedges_select on public.chatbot_graph_edges;
create policy gedges_select on public.chatbot_graph_edges
  for select to authenticated, anon using (true);

drop policy if exists gedges_write on public.chatbot_graph_edges;
create policy gedges_write on public.chatbot_graph_edges
  for all to authenticated
  using (
    public.chatbot_is_super_admin(true) or exists (
      select 1 from public.chatbot_graph_nodes n
      join public.chatbot_documents d on d.id = n.doc_id
      where n.id = chatbot_graph_edges.src_id and public.chatbot_can_manage_doc(d.category, d.college, d.dept, true)
    )
  )
  with check (
    public.chatbot_is_super_admin(true) or exists (
      select 1 from public.chatbot_graph_nodes n
      join public.chatbot_documents d on d.id = n.doc_id
      where n.id = chatbot_graph_edges.src_id and public.chatbot_can_manage_doc(d.category, d.college, d.dept, true)
    )
  );

-- 4-5. 담당자 지정 답: 활성 답은 읽기 가능, 관리는 본인 권한 범위 내
drop policy if exists curated_select on public.chatbot_curated_answers;
create policy curated_select on public.chatbot_curated_answers
  for select to authenticated, anon
  using (active or public.chatbot_can_manage_doc(category, college, dept, false));

drop policy if exists curated_write on public.chatbot_curated_answers;
create policy curated_write on public.chatbot_curated_answers
  for all to authenticated
  using (public.chatbot_can_manage_doc(category, college, dept, true))
  with check (public.chatbot_can_manage_doc(category, college, dept, true));

-- 4-6. 로그: 생성은 서버(service_role)만, 조회·해결 처리는 자기 권한 범위(단과대/학과) 로그만 허용
drop policy if exists logs_admin_select on public.chatbot_logs;
create policy logs_admin_select on public.chatbot_logs
  for select to authenticated
  using (
    public.chatbot_is_super_admin(true)
    or exists (
      select 1 from public.chatbot_current_role(true) r
      where (r.role = 'dept_admin' and chatbot_logs.dept_hint = r.dept)
         or (r.role = 'college_admin' and chatbot_logs.college_hint = r.college)
    )
  );

drop policy if exists logs_admin_update on public.chatbot_logs;
create policy logs_admin_update on public.chatbot_logs
  for update to authenticated
  using (
    public.chatbot_is_super_admin(true)
    or exists (
      select 1 from public.chatbot_current_role(true) r
      where (r.role = 'dept_admin' and chatbot_logs.dept_hint = r.dept)
         or (r.role = 'college_admin' and chatbot_logs.college_hint = r.college)
    )
  )
  with check (
    public.chatbot_is_super_admin(true)
    or exists (
      select 1 from public.chatbot_current_role(true) r
      where (r.role = 'dept_admin' and chatbot_logs.dept_hint = r.dept)
         or (r.role = 'college_admin' and chatbot_logs.college_hint = r.college)
    )
  );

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
  select id, doc_key, title, category, college, dept, years_label into v_doc
  from public.chatbot_documents
  where id = p_doc_id;
  if not found then
    raise exception '문서를 찾을 수 없거나 권한이 없습니다.';
  end if;
  if not public.chatbot_can_manage_doc(v_doc.category, v_doc.college, v_doc.dept, true) then
    raise exception '이 문서를 공개할 권한이 없습니다.' using errcode = '42501';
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
  set status = 'published', updated_at = now()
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

-- 권한 정리: Auth Hook은 supabase_auth_admin만, 검색 RPC는 service_role만(서버 경유), 겹침 확인은 authenticated(RLS 적용)
grant usage on schema public to supabase_auth_admin;
grant execute on function public.custom_access_token_hook(jsonb) to supabase_auth_admin;
grant select on table public.chatbot_admin_roles to supabase_auth_admin;
revoke execute on function public.custom_access_token_hook(jsonb) from public, anon, authenticated;

revoke execute on function public.match_chatbot_curated(vector, text, real) from public, anon, authenticated;
grant execute on function public.match_chatbot_curated(vector, text, real) to service_role;

revoke execute on function public.match_chatbot_chunks(vector, text[], text[], int, text, bigint, int, int, real) from public, anon, authenticated;
grant execute on function public.match_chatbot_chunks(vector, text[], text[], int, text, bigint, int, int, real) to service_role;

grant execute on function public.chatbot_find_year_overlaps(text, text, int4range, bigint) to authenticated, service_role;
grant execute on function public.chatbot_current_role(boolean) to authenticated, service_role;
grant execute on function public.publish_chatbot_document(bigint, jsonb, bigint) to authenticated, service_role;
