-- 학사 챗봇 3등급 권한(관리자/담당자/운영자, ADR 0047) · 감사 기록 · 학번 겹침 · 단일 검색 RPC 통합 검증
-- 등급 × 행위 × (범위 안/밖) 표를 그대로 단언한다. 마지막에 ROLLBACK 하므로 DB를 오염시키지 않는다.

begin;

create function pg_temp.login(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
$$;

-- '목록에 보인다 ⇔ 판정 함수가 허용한다'를 비공개 문서·감사 기록 전체에서 비교한다 (단건 판정과 목록 조회의 일치)
create function pg_temp.assert_list_matches_can(u uuid, label text) returns void language plpgsql as $$
declare
  exp bigint[];
  act bigint[];
begin
  perform pg_temp.login(u);
  select array_agg(id order by id) into exp from public.chatbot_documents
    where doc_key like 'test/%' and status <> 'published' and public.chatbot_can('view', category, dept);
  execute 'set local role authenticated';
  select array_agg(id order by id) into act from public.chatbot_documents
    where doc_key like 'test/%' and status <> 'published';
  execute 'reset role';
  assert exp is not distinct from act, format('FAIL consistency docs %s: can=%s list=%s', label, exp, act);

  select array_agg(id order by id) into exp from public.chatbot_audit_log
    where public.chatbot_can('view', category, dept);
  execute 'set local role authenticated';
  select array_agg(id order by id) into act from public.chatbot_audit_log;
  execute 'reset role';
  assert exp is not distinct from act, format('FAIL consistency audit %s', label);
end;
$$;

do $$
declare
  u_admin   uuid := '11111111-1111-1111-1111-111111111111';
  u_manager uuid := '22222222-2222-2222-2222-222222222222';
  u_op      uuid := '33333333-3333-3333-3333-333333333333';
  u_student uuid := '44444444-4444-4444-4444-444444444444';
  u_target  uuid := '55555555-5555-5555-5555-555555555555';
  u_expired uuid := '66666666-6666-6666-6666-666666666666';
  p_eng     bigint;
  d_pub     bigint;
  d_gc      bigint;
  d_sw      bigint;
  d_ds      bigint;
  d_comm    bigint;
  cnt       int;
  blocked   boolean;
  txt       text;
  sc_2024   real;
  sc_2022   real;
  v1        vector(1024) := array_fill(0.03125::real, array[1024])::vector(1024);
begin
  insert into auth.users (id, email) values
    (u_admin,   'test-admin@example.invalid'),
    (u_manager, 'test-manager@example.invalid'),
    (u_op,      'test-operator@example.invalid'),
    (u_student, 'test-student@example.invalid'),
    (u_target,  'test-target@example.invalid'),
    (u_expired, 'test-expired@example.invalid')
  on conflict (id) do nothing;

  -- 파트 '공과 교학' = 그린화공·소웨 학과 + 학칙규정 종류
  insert into public.chatbot_parts (name) values ('테스트 공과 교학') returning id into p_eng;
  insert into public.chatbot_part_scopes (part_id, dept, category) values
    (p_eng, '그린화학공학과', null), (p_eng, '소프트웨어학과', null), (p_eng, null, '01_학칙규정');

  insert into public.chatbot_admin_roles (user_id, role, part_id, dept, expires_at) values
    (u_admin,   'admin',    null,  null,             null),
    (u_manager, 'manager',  p_eng, null,             null),
    (u_op,      'operator', null,  '그린화학공학과', now() + interval '1 year'),
    (u_expired, 'operator', null,  '소프트웨어학과', now() - interval '1 day');

  -- [1] 등급·범위 조합은 DB 제약이 막는다 (운영자 만료일 필수, 담당자 파트 필수)
  blocked := false;
  begin
    insert into public.chatbot_admin_roles (user_id, role, dept) values (u_target, 'operator', '그린화학공학과');
  exception when check_violation then blocked := true; end;
  assert blocked, 'FAIL 1a: operator without expires_at must be rejected';
  blocked := false;
  begin
    insert into public.chatbot_admin_roles (user_id, role) values (u_target, 'manager');
  exception when check_violation then blocked := true; end;
  assert blocked, 'FAIL 1b: manager without part must be rejected';

  insert into public.chatbot_documents (doc_key, title, category, college, dept, years_label, year_range, status)
  values ('test/pub-common', '테스트 학칙(2023~)', '01_학칙규정', null, '전체', '2023~', '[2023,)'::int4range, 'published')
  returning id into d_pub;
  insert into public.chatbot_documents (doc_key, title, category, college, dept, years_label, year_range, status, storage_path)
  values ('test/prev-gc', '그린화공 미리보기 공지', '15_학과공지', '공과대학', '그린화학공학과', '2024', '[2024,2024]'::int4range, 'preview', 'test/gc.pdf')
  returning id into d_gc;
  insert into public.chatbot_documents (doc_key, title, category, college, dept, years_label, year_range, status)
  values ('test/prev-sw', '소웨 미리보기 공지', '15_학과공지', '공과대학', '소프트웨어학과', '2024', '[2024,2024]'::int4range, 'preview')
  returning id into d_sw;
  insert into public.chatbot_documents (doc_key, title, category, college, dept, years_label, year_range, status, storage_path)
  values ('test/prev-ds', '디자인 미리보기 공지', '15_학과공지', '디자인대학', '커뮤니케이션디자인전공', '2024', '[2024,2024]'::int4range, 'preview', 'test/ds.pdf')
  returning id into d_ds;
  insert into public.chatbot_documents (doc_key, title, category, college, dept, years_label, year_range, status)
  values ('test/prev-common', '공통 미리보기 학칙', '01_학칙규정', null, '전체', '전체', '(,)'::int4range, 'preview')
  returning id into d_comm;

  insert into public.chatbot_chunks (doc_id, chunk_idx, prefix, content, dl, embedding)
  values (d_pub, 0, '테스트 학칙', '재수강은 B+ 이하 과목만 가능합니다.', 3, v1);
  insert into public.chatbot_chunk_terms (term, chunk_id, tf)
  select t, c.id, 1 from public.chatbot_chunks c, unnest(array['재수', '수강', '과목']) as t where c.doc_id = d_pub;
  insert into public.chatbot_graph_nodes (id, node_type, label, doc_id) values
    ('concept:재수강', 'concept', '재수강', null),
    ('doc:test/pub-common', 'document', '테스트 학칙(2023~)', d_pub)
  on conflict (id) do nothing;
  insert into public.chatbot_graph_edges (src_id, rel, dst_id, weight) values
    ('doc:test/pub-common', 'covers', 'concept:재수강', 2.0)
  on conflict do nothing;

  -- [2] 학번 겹침 경고(int4range &&)
  select count(*) into cnt from public.chatbot_find_year_overlaps('01_학칙규정', '전체', '[2025,2025]'::int4range);
  assert cnt >= 1, 'FAIL 2a: 2025 must overlap [2023,)';
  select count(*) into cnt from public.chatbot_find_year_overlaps('01_학칙규정', '전체', '[2022,2022]'::int4range);
  assert cnt = 0, 'FAIL 2b: 2022 must not overlap [2023,)';

  -- [3] 단일 검색 RPC 소프트 학번 가점 + 지정 답 학과 격리
  select rrf_score into sc_2024 from public.match_chatbot_chunks(v1, array['재수', '수강'], array['concept:재수강'], 2024, '그린화학공학과', null, 5, 60, 0.5) where doc_id = d_pub;
  select rrf_score into sc_2022 from public.match_chatbot_chunks(v1, array['재수', '수강'], array['concept:재수강'], 2022, '그린화학공학과', null, 5, 60, 0.5) where doc_id = d_pub;
  assert sc_2024 is not null and sc_2022 is not null and sc_2024 > sc_2022, 'FAIL 3a: soft year boost';
  -- [3-1] 질문에 적힌 과목이 그 과목이 나오는 조각을 올린다 (ADR 0058)
  insert into public.chatbot_graph_nodes (id, node_type, label) values ('course:시험과목', 'course', '시험과목');
  insert into public.chatbot_graph_edges (src_id, rel, dst_id, meta) values ('doc:test/pub-common', 'teaches', 'course:시험과목', '{"chunks": [0]}');
  select rrf_score into sc_2022 from public.match_chatbot_chunks(v1, array['재수', '수강'], array['concept:재수강', 'course:시험과목'], 2024, '그린화학공학과', null, 5, 60, 0.5) where doc_id = d_pub;
  assert sc_2022 > sc_2024, 'FAIL 3a-1: named course boost';
  insert into public.chatbot_curated_answers (dept, question, answer, embedding, active)
  values ('그린화학공학과', '테스트 학과 질문', '그린화공 전용 답', v1, true);
  select count(*) into cnt from public.match_chatbot_curated(v1, null, 0.5);
  assert cnt = 0, 'FAIL 3b: null dept must not receive dept-specific curated answer';
  select count(*) into cnt from public.match_chatbot_curated(v1, '그린화학공학과', 0.5);
  assert cnt = 1, 'FAIL 3c: matching dept must receive its curated answer';

  insert into public.chatbot_logs (question, mode, college_hint, dept_hint) values
    ('테스트 로그 그린화공', 'refuse', '공과대학', '그린화학공학과'),
    ('테스트 로그 디자인', 'refuse', '디자인대학', '커뮤니케이션디자인전공'),
    ('테스트 로그 공통', 'refuse', null, null);

  -- [4] 학생: 비공개 0건, 등록 차단, 감사 기록 0건
  perform pg_temp.login(u_student);
  execute 'set local role authenticated';
  select count(*) into cnt from public.chatbot_documents where doc_key like 'test/prev-%';
  assert cnt = 0, 'FAIL 4a: student must see 0 preview docs';
  blocked := false;
  begin
    insert into public.chatbot_documents (doc_key, title, category, dept) values ('test/illegal', 'x', '15_학과공지', '그린화학공학과');
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 4b: student insert must be blocked';
  select count(*) into cnt from public.chatbot_audit_log;
  assert cnt = 0, 'FAIL 4c: student must see no audit log';
  execute 'reset role';

  -- [5] 운영자(그린화공): 자기 학과만, 공개는 못 하고 요청만
  perform pg_temp.login(u_op);
  execute 'set local role authenticated';
  select count(*) into cnt from public.chatbot_documents where doc_key like 'test/prev-%';
  assert cnt = 1, 'FAIL 5a: operator must see only own dept preview (got ' || cnt || ')';
  update public.chatbot_documents set title = '수정됨' where id = d_gc;
  update public.chatbot_documents set status = 'review' where id = d_gc;
  blocked := false;
  begin
    update public.chatbot_documents set status = 'published' where id = d_gc;
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5b: operator must not publish by status update';
  blocked := false;
  begin
    perform public.publish_chatbot_document(d_gc, '[]'::jsonb, null);
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5c: operator must not publish via RPC';
  blocked := false;
  begin
    update public.chatbot_documents set review_note = '스스로 승인' where id = d_gc;
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5d: operator must not write review note';
  blocked := false;
  begin
    insert into public.chatbot_documents (doc_key, title, category, college, dept) values ('test/illegal-sw', 'x', '15_학과공지', '공과대학', '소프트웨어학과');
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5e: operator must not insert other dept doc';
  blocked := false;
  begin
    insert into public.chatbot_documents (doc_key, title, category, dept) values ('test/illegal-rule', 'x', '01_학칙규정', '그린화학공학과');
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5f: operator must not insert common-kind doc even with own dept name';
  delete from public.chatbot_documents where id = d_gc;
  get diagnostics cnt = row_count;
  assert cnt = 0, 'FAIL 5g: operator must not permanently delete';
  select count(*) into cnt from public.chatbot_logs where question like '테스트 로그%';
  assert cnt = 1, 'FAIL 5h: operator must see only own dept logs (got ' || cnt || ')';
  blocked := false;
  begin
    insert into public.chatbot_curated_answers (dept, question, answer, active) values ('그린화학공학과', 'q', 'a', true);
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5i: operator must not activate curated answer';
  insert into public.chatbot_curated_answers (dept, question, answer, active) values ('그린화학공학과', 'q', 'a', false);
  blocked := false;
  begin
    insert into public.chatbot_admin_roles (user_id, role, dept, expires_at) values (u_target, 'operator', '그린화학공학과', now() + interval '1 year');
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5j: operator must not grant';
  txt := public.chatbot_log_download(d_gc);
  assert txt = 'test/gc.pdf', 'FAIL 5k: operator must download own dept PDF';
  blocked := false;
  begin
    insert into public.chatbot_documents (doc_key, title, category, college, dept, storage_path)
    values ('upload/00000000-0000-0000-0000-000000000001', 'x', '15_학과공지', '공과대학', '그린화학공학과', 'test/ds.pdf');
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5p: operator must not point storage_path at another document PDF';
  blocked := false;
  begin
    update public.chatbot_documents set storage_path = 'test/ds.pdf' where id = d_gc;
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5q: operator must not change storage_path';
  insert into public.chatbot_documents (doc_key, title, category, college, dept, storage_path)
  values ('upload/00000000-0000-0000-0000-000000000002', '내 PDF', '15_학과공지', '공과대학', '그린화학공학과',
          'upload/00000000-0000-0000-0000-000000000002/original.pdf');
  blocked := false;
  begin
    update public.chatbot_documents set status = 'processing' where id = d_gc;
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5s: operator must not set the publish lock';
  update public.chatbot_curated_answers set answer = '바꿔치기' where question = 'q';
  get diagnostics cnt = row_count;
  assert cnt = 0, 'FAIL 5r: operator must not edit a pending curated answer';
  blocked := false;
  begin
    perform public.chatbot_log_download(d_ds);
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5l: operator must not download other dept PDF';
  select count(*) into cnt from public.chatbot_audit_log
    where target_id = d_gc and target_type = 'document' and actor_role = 'operator' and action in ('doc.edit', 'doc.review', 'doc.download');
  assert cnt = 3, 'FAIL 5m: operator edit/review/download must be audited (got ' || cnt || ')';
  select count(*) into cnt from public.chatbot_audit_log where dept is distinct from '그린화학공학과';
  assert cnt = 0, 'FAIL 5n: operator must see only own dept audit';
  blocked := false;
  begin
    delete from public.chatbot_audit_log;
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 5o: audit log must not be deletable';
  execute 'reset role';

  -- [6] 만료된 운영자: 아무것도 못 본다
  perform pg_temp.login(u_expired);
  execute 'set local role authenticated';
  select count(*) into cnt from public.chatbot_documents where doc_key like 'test/prev-%';
  assert cnt = 0, 'FAIL 6: expired operator must see nothing';
  execute 'reset role';

  -- [7] 담당자(파트: 그린화공·소웨·학칙규정): 파트 안 승인·반려·운영자 지정, 밖은 차단
  perform pg_temp.login(u_manager);
  execute 'set local role authenticated';
  select count(*) into cnt from public.chatbot_documents where doc_key like 'test/prev-%';
  assert cnt = 3, 'FAIL 7a: manager must see gc, sw, common previews (got ' || cnt || ')';
  update public.chatbot_documents set status = 'preview', review_note = '학번 표기 확인' where id = d_gc;
  perform public.publish_chatbot_document(d_sw, '[]'::jsonb, null);
  blocked := false;
  begin
    insert into public.chatbot_documents (doc_key, title, category, college, dept) values ('test/illegal-ds', 'x', '15_학과공지', '디자인대학', '커뮤니케이션디자인전공');
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 7b: manager must not insert outside part';
  insert into public.chatbot_admin_roles (user_id, role, dept, expires_at) values (u_target, 'operator', '소프트웨어학과', now() + interval '1 year');
  blocked := false;
  begin
    insert into public.chatbot_admin_roles (user_id, role, dept, expires_at) values (u_target, 'operator', '커뮤니케이션디자인전공', now() + interval '1 year');
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 7c: manager must not grant operator outside part';
  blocked := false;
  begin
    insert into public.chatbot_admin_roles (user_id, role, part_id) values (u_target, 'manager', p_eng);
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 7d: manager must not grant manager';
  select count(*) into cnt from public.chatbot_logs where question like '테스트 로그%';
  assert cnt = 1, 'FAIL 7e: manager must see only part logs (got ' || cnt || ')';
  select count(*) into cnt from public.chatbot_audit_log where target_id = d_gc and actor_role = 'operator';
  assert cnt >= 3, 'FAIL 7f: manager must see operator actions in part';
  select count(*) into cnt from public.chatbot_audit_log where dept = '커뮤니케이션디자인전공';
  assert cnt = 0, 'FAIL 7g: manager must not see audit outside part';
  delete from public.chatbot_documents where id = d_comm;
  get diagnostics cnt = row_count;
  assert cnt = 0, 'FAIL 7h: manager must not permanently delete';
  -- 큰 문서 공개 위임 전 '처리 중' 잠금: 담당자는 잠그고, 그 사이 운영자는 고치지 못한다
  update public.chatbot_documents set status = 'processing' where id = d_gc;
  execute 'reset role';
  perform pg_temp.login(u_op);
  execute 'set local role authenticated';
  blocked := false;
  begin
    update public.chatbot_documents set parsed_text = '바꿔치기' where id = d_gc;
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 7i: operator must not edit a document locked for publishing';
  execute 'reset role';

  -- [8] 관리자: 전체 보기·영구 삭제·마지막 관리자 보호
  perform pg_temp.login(u_admin);
  execute 'set local role authenticated';
  select count(*) into cnt from public.chatbot_documents where doc_key like 'test/prev-%';
  assert cnt = 4, 'FAIL 8a: admin must see all 4 test docs (got ' || cnt || ')';
  select count(*) into cnt from public.chatbot_logs where question like '테스트 로그%';
  assert cnt = 3, 'FAIL 8b: admin must see all logs (got ' || cnt || ')';
  select count(*) into cnt from public.chatbot_audit_log where target_type = 'grant' and action = 'grant.add' and actor_role = 'manager';
  assert cnt = 1, 'FAIL 8c: admin must see manager granting operator';
  delete from public.chatbot_documents where id = d_ds;
  get diagnostics cnt = row_count;
  assert cnt = 1, 'FAIL 8d: admin must be able to permanently delete';
  select count(*) into cnt from public.chatbot_audit_log where action = 'doc.purge' and target_id = d_ds and actor_role = 'admin';
  assert cnt = 1, 'FAIL 8e: purge must be audited';
  blocked := false;
  begin
    delete from public.chatbot_admin_roles where user_id = u_admin;
  exception when insufficient_privilege then blocked := true; end;
  assert blocked, 'FAIL 8f: last admin must not be removed';
  execute 'reset role';

  -- [9] 목록 ⇔ 판정 함수 일치 (모든 주체)
  perform pg_temp.assert_list_matches_can(u_student, 'student');
  perform pg_temp.assert_list_matches_can(u_op, 'operator');
  perform pg_temp.assert_list_matches_can(u_expired, 'expired');
  perform pg_temp.assert_list_matches_can(u_manager, 'manager');
  perform pg_temp.assert_list_matches_can(u_admin, 'admin');

  raise notice 'ALL CHATBOT PERMISSION + AUDIT + RPC ASSERTIONS PASSED';
end $$;

rollback;
