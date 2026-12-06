"""M1 통합 검증: 실제 Postgres 17 + pgvector에서 마이그레이션 · 3단계 RLS · 629문서 적재 · 단일 RPC 정확도/지연시간/DB용량 실측.

실행 전:
  docker run -d --name p12pg -e POSTGRES_PASSWORD=bench -p 55433:5432 pgvector/pgvector:pg17
실행:
  set DATABASE_URL=postgresql://postgres:bench@localhost:55433/postgres
  python etl/smu-cheonan/bench/pg_rpc_bench.py
"""
import json, os, pathlib, sys, time
import numpy as np
import psycopg

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[2]
MIGRATION = REPO / 'supabase/migrations/20261207120000_chatbot_core.sql'
RLS_TEST = REPO / 'supabase/tests/chatbot_rls_and_rpc.sql'
QUESTIONS_PATH = HERE / 'questions.json'
EXTRA_PATH = HERE / 'questions_eval_extra.json'
CACHE_PATH = REPO / '.harness/bge-m3-cache.json'
OUT_PATH = HERE / 'pg-rpc-result.json'

sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
import ingest_chatbot as ing  # noqa: E402
from chunk_bench import bigrams  # noqa: E402
from graph_bench import CONCEPTS, extract_query_entities, build_ontology_graph, load_docs  # noqa: E402

# 로컬 순수 Postgres에 Supabase auth 스키마/롤 최소 모의 객체 생성 (마이그레이션 원문 무수정 검증용)
SUPABASE_MOCK_SQL = """
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
do $$ begin create role supabase_auth_admin nologin; exception when duplicate_object then null; end $$;

create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key,
  email text
);

create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
$$;

create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid;
$$;

grant usage on schema public, auth to anon, authenticated, service_role, supabase_auth_admin;
grant all on all tables in schema public to authenticated, service_role;
grant all on all sequences in schema public to authenticated, service_role;
grant select on all tables in schema public to anon;
"""


def main():
    dsn = os.environ.get('DATABASE_URL', 'postgresql://postgres:bench@localhost:55433/postgres')

    # 1. Mock + 마이그레이션 원문 적용 + 권한 재부여 + RLS 5주체 통합 테스트
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.cursor()
        cur.execute(SUPABASE_MOCK_SQL)
        cur.execute(MIGRATION.read_text(encoding='utf-8'))
        # 마이그레이션 생성 테이블에 대해 anon/authenticated 기본 테이블 권한 부여 (RLS가 행 단위 제어)
        cur.execute("""
            grant select on public.chatbot_documents, public.chatbot_chunks, public.chatbot_chunk_terms,
              public.chatbot_graph_nodes, public.chatbot_graph_edges,
              public.chatbot_curated_answers to anon, authenticated;
            grant insert, update, delete on public.chatbot_documents, public.chatbot_chunks, public.chatbot_chunk_terms,
              public.chatbot_graph_nodes, public.chatbot_graph_edges,
              public.chatbot_curated_answers, public.chatbot_admin_roles to authenticated;
            grant select, update on public.chatbot_logs to authenticated;
            grant usage, select on all sequences in schema public to authenticated;
        """)
        print('[1/4] Migration applied cleanly.', flush=True)

        # RLS 7개 단언 테스트 실행 (notices 캡처)
        notices = []
        con.add_notice_handler(lambda diag: notices.append(diag.message_primary))
        cur.execute(RLS_TEST.read_text(encoding='utf-8'))
        print('[2/4] RLS + Overlap + RPC test notices:', notices, flush=True)

    # 2. 실제 629문서 + 2,108청크 + 온톨로지 882노드/2,248엣지 전량 적재
    t_ing0 = time.perf_counter()
    doc_rows, chunks_by_doc, graph = ing.prepare_payload('baseline')
    ing.ingest_to_postgres(dsn, doc_rows, chunks_by_doc, graph, force=True)
    ingest_sec = round(time.perf_counter() - t_ing0, 2)
    print(f'[3/4] Full ingest done in {ingest_sec}s', flush=True)

    # 3. DB 실사용량 + match_chatbot_chunks 단일 RPC 108문항 + 관계 10문항 실측
    cache = json.loads(CACHE_PATH.read_text(encoding='utf-8'))
    qs = json.loads(QUESTIONS_PATH.read_text(encoding='utf-8'))
    rel_qs = json.loads(EXTRA_PATH.read_text(encoding='utf-8'))['relation_questions']
    docs = load_docs()
    graph_obj = build_ontology_graph(docs)

    import hashlib
    def vec_lit(text: str) -> str:
        h = hashlib.sha1(text.encode('utf-8')).hexdigest()
        v = cache[h]
        norm = sum(x * x for x in v) ** 0.5 or 1.0
        return '[' + ','.join(f'{x / norm:.6f}' for x in v) + ']'

    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.cursor()
        cur.execute("""
            select relname,
                   pg_total_relation_size(relid) as total_bytes,
                   pg_relation_size(relid) as table_bytes,
                   pg_indexes_size(relid) as index_bytes
            from pg_stat_user_tables
            where relname like 'chatbot_%'
            order by total_bytes desc
        """)
        sizes = [
            {
                'table': r[0],
                'total_mb': round(r[1] / (1024 * 1024), 2),
                'table_mb': round(r[2] / (1024 * 1024), 2),
                'index_mb': round(r[3] / (1024 * 1024), 2),
            }
            for r in cur.fetchall()
        ]
        total_db_mb = round(sum(s['total_mb'] for s in sizes), 2)

        def run_rpc_eval(q_list, exp_field='exp', with_profile=False):
            ranks_hybrid, ranks_onto = [], []
            lats_hybrid, lats_onto = [], []
            for q in q_list:
                vl = vec_lit(q['q'])
                terms = list(dict.fromkeys(bigrams(q['q'])))
                ent = extract_query_entities(q['q'], graph_obj)
                cids = [f'concept:{c}' for c in ent['concepts']]
                p_year = ent['years'][0] if len(ent['years']) == 1 else (q.get('student_year') if with_profile else None)
                p_dept = ent['depts'][0] if ent['depts'] else (q.get('student_dept') if with_profile else None)

                # (a) 온톨로지 가중치 0 (순수 하이브리드 RPC)
                t0 = time.perf_counter()
                cur.execute(
                    "select doc_key from public.match_chatbot_chunks(%s::vector, %s::text[], '{}'::text[], null, null, null, 25, 60, 0.0)",
                    (vl, terms),
                )
                rows_h = cur.fetchall()
                lats_hybrid.append((time.perf_counter() - t0) * 1000.0)

                # (b) 모델 주도 온톨로지 (p_concept_ids='{}' 키워드 0개! DB 개념 노드 벡터 자동 매칭 + related_to + 소프트 가점)
                t0 = time.perf_counter()
                cur.execute(
                    "select doc_key from public.match_chatbot_chunks(%s::vector, %s::text[], '{}'::text[], %s, %s, null, 25, 60, 0.5)",
                    (vl, terms, p_year, p_dept),
                )
                rows_o = cur.fetchall()
                lats_onto.append((time.perf_counter() - t0) * 1000.0)

                exp = set(q[exp_field])
                for rks, rows in ((ranks_hybrid, rows_h), (ranks_onto, rows_o)):
                    seen, dlist = set(), []
                    for (dk,) in rows:
                        if dk not in seen:
                            seen.add(dk)
                            dlist.append(dk)
                    rks.append(next((pos + 1 for pos, d in enumerate(dlist) if d in exp), None))

            def summ(rks, lats):
                n = len(rks)
                ls = sorted(lats)
                return {
                    'n': n,
                    'R@1': round(sum(1 for r in rks if r and r <= 1) / n, 4),
                    'R@5': round(sum(1 for r in rks if r and r <= 5) / n, 4),
                    'R@20': round(sum(1 for r in rks if r and r <= 20) / n, 4),
                    'MRR@10': round(sum(1.0 / r for r in rks if r and r <= 10) / n, 4),
                    'latency_ms': {
                        'mean': round(float(np.mean(ls)), 1),
                        'p50': round(float(np.percentile(ls, 50)), 1),
                        'p95': round(float(np.percentile(ls, 95)), 1),
                        'max': round(max(ls), 1),
                    },
                }

            return {'hybrid_rpc': summ(ranks_hybrid, lats_hybrid), 'ontology_rpc': summ(ranks_onto, lats_onto)}

        # warm-up 3 queries & 1회 지연시간 즉시 출력
        for idx_w, q in enumerate(qs[:3]):
            tw = time.perf_counter()
            cur.execute(
                "select doc_key from public.match_chatbot_chunks(%s::vector, %s::text[], '{}'::text[], null, null, null, 8, 60, 0.5)",
                (vec_lit(q['q']), list(dict.fromkeys(bigrams(q['q'])))),
            )
            cur.fetchall()
            print(f'  [warmup {idx_w + 1}] {(time.perf_counter() - tw) * 1000:.1f}ms', flush=True)

        main_res = run_rpc_eval(qs, 'exp', False)
        rel_res = run_rpc_eval(rel_qs, 'exp_any', True)

    out = {
        'rls_test_notices': notices,
        'ingest_sec': ingest_sec,
        'total_db_mb': total_db_mb,
        'table_sizes': sizes,
        'main_108': main_res,
        'relation_10': rel_res,
    }
    OUT_PATH.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'[4/4] DB total size = {total_db_mb} MB (500MB free tier = {round(total_db_mb/5, 1)}%)', flush=True)
    print('  MAIN 108:', json.dumps(main_res, indent=2), flush=True)
    print('  REL  10 :', json.dumps(rel_res, indent=2), flush=True)


if __name__ == '__main__':
    main()
