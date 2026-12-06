-- 학사 챗봇 3단계 RLS(5개 주체) · 학번 겹침(int4range) · 단일 검색 RPC 통합 검증 스크립트
-- ADR 0036("역할별 시험 필요") · ADR 0046 M1 완료 기준 검증용.
-- 트랜잭션 안에서 실행 후 마지막에 ROLLBACK 하므로 DB 데이터를 오염시키지 않는다.

begin;

-- 0. 테스트용 가상 계정 5개 생성 (auth.users에 최소 행 삽입 — 테스트 종료 시 rollback)
do $$
declare
  u_super   uuid := '11111111-1111-1111-1111-111111111111';
  u_college uuid := '22222222-2222-2222-2222-222222222222';
  u_dept    uuid := '33333333-3333-3333-3333-333333333333';
  u_student uuid := '44444444-4444-4444-4444-444444444444';
  u_target  uuid := '55555555-5555-5555-5555-555555555555';
  d_pub     bigint;
  d_prev_gc bigint;
  d_prev_sw bigint;
  d_prev_ds bigint;
  d_comm    bigint;
  cnt       int;
  blocked   boolean;
  sc_2024   real;
  sc_2022   real;
  v1        vector(1024) := array_fill(0.03125::real, array[1024])::vector(1024);
begin
  insert into auth.users (id, email) values
    (u_super,   'test-super@example.invalid'),
    (u_college, 'test-college@example.invalid'),
    (u_dept,    'test-dept@example.invalid'),
    (u_student, 'test-student@example.invalid'),
    (u_target,  'test-target@example.invalid')
  on conflict (id) do nothing;

  insert into public.chatbot_admin_roles (user_id, role, college, dept) values
    (u_super,   'super_admin',   null,        null),
    (u_college, 'college_admin', '공과대학',   null),
    (u_dept,    'dept_admin',    '공과대학',   '그린화학공학과')
  on conflict (user_id) do update set role = excluded.role, college = excluded.college, dept = excluded.dept;

  -- 테스트용 문서 5건 (공개 공통 1, 미리보기 그린화공 1, 미리보기 소웨 1, 미리보기 디자인 1, 미리보기 공통 1)
  insert into public.chatbot_documents (doc_key, title, category, college, dept, years_label, year_range, status)
  values ('test/pub-common', '테스트 학칙(2023~)', '01_학칙규정', null, '전체', '2023~', '[2023,)'::int4range, 'published')
  returning id into d_pub;

  insert into public.chatbot_documents (doc_key, title, category, college, dept, years_label, year_range, status)
  values ('test/prev-gc', '그린화공 미리보기 공지', '15_학과공지', '공과대학', '그린화학공학과', '2024', '[2024,2024]'::int4range, 'preview')
  returning id into d_prev_gc;

  insert into public.chatbot_documents (doc_key, title, category, college, dept, years_label, year_range, status)
  values ('test/prev-sw', '소웨 미리보기 공지', '15_학과공지', '공과대학', '소프트웨어학과', '2024', '[2024,2024]'::int4range, 'preview')
  returning id into d_prev_sw;

  insert into public.chatbot_documents (doc_key, title, category, college, dept, years_label, year_range, status)
  values ('test/prev-ds', '디자인 미리보기 공지', '15_학과공지', '디자인대학', '커뮤니케이션디자인전공', '2024', '[2024,2024]'::int4range, 'preview')
  returning id into d_prev_ds;

  insert into public.chatbot_documents (doc_key, title, category, college, dept, years_label, year_range, status)
  values ('test/prev-common', '공통 미리보기 학칙', '01_학칙규정', null, '전체', '전체', '(,)'::int4range, 'preview')
  returning id into d_comm;

  -- 청크 및 역색인·온톨로지 노드/엣지 1건씩 적재
  insert into public.chatbot_chunks (doc_id, chunk_idx, prefix, content, dl, embedding)
  values (d_pub, 0, '테스트 학칙', '재수강은 B+ 이하 과목만 가능합니다.', 3, v1);

  insert into public.chatbot_chunk_terms (term, chunk_id, tf)
  select t, c.id, 1 from public.chatbot_chunks c, unnest(array['재수', '수강', '과목']) as t
  where c.doc_id = d_pub;

  insert into public.chatbot_graph_nodes (id, node_type, label, doc_id) values
    ('concept:재수강', 'concept', '재수강', null),
    ('doc:test/pub-common', 'document', '테스트 학칙(2023~)', d_pub)
  on conflict (id) do nothing;

  insert into public.chatbot_graph_edges (src_id, rel, dst_id, weight) values
    ('doc:test/pub-common', 'covers', 'concept:재수강', 2.0)
  on conflict do nothing;

  -- [검증 1] 학번 겹침 경고(int4range &&)
  select count(*) into cnt from public.chatbot_find_year_overlaps('01_학칙규정', '전체', '[2025,2025]'::int4range);
  assert cnt >= 1, 'FAIL 1a: 2025 must overlap [2023,)';
  select count(*) into cnt from public.chatbot_find_year_overlaps('01_학칙규정', '전체', '[2022,2022]'::int4range);
  assert cnt = 0, 'FAIL 1b: 2022 must not overlap [2023,)';

  -- [검증 2] 단일 검색 RPC: 소프트 학번 가점 (2024학번이 2022학번보다 높은 rrf_score를 받으면서도 누락되지 않음)
  select rrf_score into sc_2024 from public.match_chatbot_chunks(v1, array['재수', '수강'], array['concept:재수강'], 2024, '그린화학공학과', null, 5, 60, 0.5) where doc_id = d_pub;
  select rrf_score into sc_2022 from public.match_chatbot_chunks(v1, array['재수', '수강'], array['concept:재수강'], 2022, '그린화학공학과', null, 5, 60, 0.5) where doc_id = d_pub;
  assert sc_2024 is not null and sc_2022 is not null and sc_2024 > sc_2022,
    'FAIL 2: soft year boost must rank year 2024 above 2022 without dropping';

  -- [검증 2b] 지정 답 학과 격리: 학과 미지정(p_dept=null)일 때 타 학과 지정 답이 나오면 안 됨
  insert into public.chatbot_curated_answers (dept, question, answer, embedding, active)
  values ('그린화학공학과', '테스트 학과 질문', '그린화공 전용 답', v1, true);
  select count(*) into cnt from public.match_chatbot_curated(v1, null, 0.5);
  assert cnt = 0, 'FAIL 2b: null dept must not receive dept-specific curated answer';
  select count(*) into cnt from public.match_chatbot_curated(v1, '그린화학공학과', 0.5);
  assert cnt = 1, 'FAIL 2c: matching dept must receive its curated answer';

  -- 로그 RLS 격리 테스트용 로그 2건 (공과대학 그린화공 1건, 디자인대학 1건)
  insert into public.chatbot_logs (question, mode, college_hint, dept_hint) values
    ('테스트 로그 그린화공', 'refuse', '공과대학', '그린화학공학과'),
    ('테스트 로그 디자인', 'refuse', '디자인대학', '커뮤니케이션디자인전공');

  -- [검증 3] Custom Access Token Hook 클레임 주입 확인
  assert (public.custom_access_token_hook(jsonb_build_object('user_id', u_dept, 'claims', '{}'::jsonb)) #>> '{claims,admin_role}') = 'dept_admin',
    'FAIL 3: hook must inject dept_admin';

  -- ── RLS 주체별 검증 (SET LOCAL ROLE + request.jwt.claims) ──

  -- [검증 4] 일반 학생: preview 문서 0건, INSERT 차단
  perform set_config('request.jwt.claims', jsonb_build_object('sub', u_student, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into cnt from public.chatbot_documents where doc_key like 'test/prev-%';
  assert cnt = 0, 'FAIL 4a: student must see 0 preview docs';
  blocked := false;
  begin
    insert into public.chatbot_documents (doc_key, title, category, dept) values ('test/illegal', 'x', '15_학과공지', '그린화학공학과');
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 4b: student insert must be blocked';
  execute 'reset role';

  -- [검증 5] 학과 담당자(그린화공): 자기 과 preview만 보임, 타 과/공통 쓰기 차단, 영구 삭제 차단
  perform set_config('request.jwt.claims', jsonb_build_object('sub', u_dept, 'role', 'authenticated', 'admin_role', 'dept_admin', 'admin_college', '공과대학', 'admin_dept', '그린화학공학과')::text, true);
  execute 'set local role authenticated';
  select count(*) into cnt from public.chatbot_documents where doc_key like 'test/prev-%';
  assert cnt = 1, 'FAIL 5a: dept_admin must see only own dept preview (got ' || cnt || ')';
  update public.chatbot_documents set title = '수정됨' where id = d_prev_gc;
  blocked := false;
  begin
    insert into public.chatbot_documents (doc_key, title, category, college, dept) values ('test/illegal-sw', 'x', '15_학과공지', '공과대학', '소프트웨어학과');
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5b: dept_admin must not insert other dept doc';
  blocked := false;
  begin
    insert into public.chatbot_documents (doc_key, title, category, dept) values ('test/illegal-common', 'x', '01_학칙규정', '전체');
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5c: dept_admin must not insert common doc';
  delete from public.chatbot_documents where id = d_prev_gc;
  get diagnostics cnt = row_count;
  assert cnt = 0, 'FAIL 5d: dept_admin must not permanently delete even own doc';
  -- [검증 5e] 학과 담당자 로그 격리: 자기 학과 로그만 보이고 타 단과대 로그는 안 보임
  select count(*) into cnt from public.chatbot_logs where question like '테스트 로그%';
  assert cnt = 1, 'FAIL 5e: dept_admin must see only own dept logs (got ' || cnt || ')';
  execute 'reset role';

  -- [검증 6] 단과대 운영자(공과대학): 공과대 2개 과 preview 보임, 디자인대 차단, 소속 dept_admin 지정 가능, 공과대 로그만 보임
  perform set_config('request.jwt.claims', jsonb_build_object('sub', u_college, 'role', 'authenticated', 'admin_role', 'college_admin', 'admin_college', '공과대학')::text, true);
  execute 'set local role authenticated';
  select count(*) into cnt from public.chatbot_documents where doc_key like 'test/prev-%';
  assert cnt = 2, 'FAIL 6a: college_admin must see 2 engineering previews (got ' || cnt || ')';
  select count(*) into cnt from public.chatbot_logs where question like '테스트 로그%';
  assert cnt = 1, 'FAIL 6c: college_admin must see only own college logs (got ' || cnt || ')';
  insert into public.chatbot_admin_roles (user_id, role, college, dept) values (u_target, 'dept_admin', '공과대학', '소프트웨어학과');
  blocked := false;
  begin
    insert into public.chatbot_documents (doc_key, title, category, college, dept) values ('test/illegal-ds', 'x', '15_학과공지', '디자인대학', '커뮤니케이션디자인전공');
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 6b: college_admin must not insert other college doc';
  execute 'reset role';

  -- [검증 7] 전체 관리자(super_admin): 모든 preview 4건 보임 + 영구 삭제 가능 + 모든 로그 보임 + 본인 역할 함수 확인
  perform set_config('request.jwt.claims', jsonb_build_object('sub', u_super, 'role', 'authenticated', 'admin_role', 'super_admin')::text, true);
  execute 'set local role authenticated';
  select count(*) into cnt from public.chatbot_documents where doc_key like 'test/prev-%';
  assert cnt = 4, 'FAIL 7a: super_admin must see all 4 previews (got ' || cnt || ')';
  select count(*) into cnt from public.chatbot_logs where question like '테스트 로그%';
  assert cnt = 2, 'FAIL 7c: super_admin must see all logs (got ' || cnt || ')';
  assert (select role from public.chatbot_current_role(true) limit 1) = 'super_admin', 'FAIL 7d: chatbot_current_role must return self role';
  delete from public.chatbot_documents where id = d_prev_gc;
  get diagnostics cnt = row_count;
  assert cnt = 1, 'FAIL 7b: super_admin must be able to permanently delete';
  execute 'reset role';

  raise notice 'ALL 10 RLS + CURATED + LOG_SCOPE + SOFT_BOOST + RPC ASSERTIONS PASSED';
end $$;

rollback;
