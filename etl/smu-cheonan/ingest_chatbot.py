"""학사 챗봇 문서(629개) + 청크(2글자 BM25 + Workers AI bge-m3) + 온톨로지 그래프 적재 스크립트 (ADR 0046 M1).

특징:
  - 원본 텍스트 SHA-256 해시 비교로 변경된 문서만 재처리(--force로 전체 재적재 가능)
  - 로컬 임베딩 캐시(.harness/bge-m3-cache.json) 재사용으로 중복 API 호출 0회
  - Postgres int4range(학번 구간) + GIN bigram_keys + jsonb bigram_tf + vector(1024) + 온톨로지 2표 일괄 적재

실행 예:
  set DATABASE_URL=postgresql://...
  python etl/smu-cheonan/ingest_chatbot.py [--dry-run] [--force] [--chunking baseline|article|hierarchy]
"""
import argparse, hashlib, json, os, pathlib, re, time, urllib.request
from collections import Counter, defaultdict

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[1]
DOCS_ROOT = REPO / 'data/smu-cheonan/rules-docs'
RULES_JSON = REPO / 'data/smu-cheonan/rules.json'
D2Q_PATH = HERE / 'bench/d2q-questions.json'
CACHE_PATH = REPO / '.harness/bge-m3-cache.json'

CF_ACCOUNT = os.environ.get('CF_ACCOUNT', 'afdce6720b364263bb4ec523f8eed280')

# bench/chunk_bench.py, bench/graph_bench.py의 순수 함수를 재사용
import sys
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE / 'bench'))
from ontology_entities import add_entities  # noqa: E402
from chunk_bench import chunk_baseline, chunk_structured, get_cf_token, cf_embed_batch, bigrams  # noqa: E402
from graph_bench import load_docs as load_graph_docs, build_ontology_graph, parse_year_range  # noqa: E402


def to_pg_int4range(years_str: str) -> str:
    lo, hi = parse_year_range(years_str)
    if lo is None and hi is None:
        return '(,)'
    if lo is not None and hi is not None:
        return f'[{lo},{hi}]'
    if lo is not None:
        return f'[{lo},)'
    return f'(,{hi}]'


def embed_all(texts: list[str], cache: dict, tok: str) -> list[list[float]]:
    hashes = [hashlib.sha1(t.encode('utf-8')).hexdigest() for t in texts]
    todo = {h: t for h, t in zip(hashes, texts) if h not in cache}
    if todo:
        items = list(todo.items())
        print(f'[embed] {len(items)} unique chunks via Cloudflare Workers AI bge-m3...', flush=True)
        for i in range(0, len(items), 50):
            batch = items[i:i + 50]
            vecs = cf_embed_batch([t for _, t in batch], tok)
            for (h, _), v in zip(batch, vecs):
                cache[h] = v
        CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        CACHE_PATH.write_text(json.dumps(cache), encoding='utf-8')
    out = []
    for h in hashes:
        v = cache[h]
        norm = sum(x * x for x in v) ** 0.5 or 1.0
        out.append([x / norm for x in v])
    return out


def prepare_payload(chunking: str):
    docs = load_graph_docs()
    rules = json.loads(RULES_JSON.read_text(encoding='utf-8'))
    dept_to_college = {p['name']: p.get('college') for p in rules.get('programs', {}).values()}
    d2q = json.loads(D2Q_PATH.read_text(encoding='utf-8')) if D2Q_PATH.exists() else {}

    if chunking == 'baseline':
        chunks, keys = chunk_baseline(docs)
    elif chunking == 'article':
        chunks, keys = chunk_structured(docs, repeat_table_header=True, use_hierarchy_prefix=False)
    else:
        chunks, keys = chunk_structured(docs, repeat_table_header=True, use_hierarchy_prefix=True)

    graph = build_ontology_graph(docs)
    add_entities(docs, chunks, keys, graph)

    doc_rows = []
    for d in docs:
        doc_rows.append({
            'doc_key': d['doc'],
            'title': d['title'],
            'category': d['folder'],
            'college': dept_to_college.get(d['dept']),
            'dept': d['dept'],
            'campus': '천안' if d['dept'] != '전체' else '공통',
            'years_label': d['years'],
            'year_range': to_pg_int4range(d['years']),
            'url': d['url'],
            'source_hash': hashlib.sha256((d['title'] + '\n' + d['body']).encode('utf-8')).hexdigest(),
            'parsed_text': d['body'],
            'revised_date': d['revised'] or None,
        })

    chunks_by_doc = defaultdict(list)
    for (doc_key, full_text), key in zip(chunks, keys):
        idx = int(key.rsplit('#', 1)[1])
        first_nl = full_text.find('\n')
        prefix = full_text[:first_nl] if first_nl != -1 else ''
        body = full_text[first_nl + 1:] if first_nl != -1 else full_text
        q_list = d2q.get(key, []) if chunking == 'baseline' else []
        bm_src = full_text + ('\n' + '\n'.join(q_list) if q_list else '')
        toks = bigrams(bm_src)
        tf = Counter(toks)
        chunks_by_doc[doc_key].append({
            'chunk_idx': idx,
            'prefix': prefix,
            'content': body,
            'full_text': full_text,
            'd2q_questions': q_list,
            'bigram_keys': sorted(tf.keys()),
            'bigram_tf': dict(tf),
            'dl': len(toks),
        })

    return doc_rows, chunks_by_doc, graph


def ingest_to_postgres(dsn: str, doc_rows, chunks_by_doc, graph, force: bool):
    import psycopg

    tok = get_cf_token()
    cache = json.loads(CACHE_PATH.read_text(encoding='utf-8')) if CACHE_PATH.exists() else {}

    t0 = time.perf_counter()
    with psycopg.connect(dsn, autocommit=False) as con:
        cur = con.cursor()
        cur.execute('select doc_key, id, source_hash from public.chatbot_documents')
        existing = {r[0]: (r[1], r[2]) for r in cur.fetchall()}

        changed_keys = []
        doc_id_map = {}
        for dr in doc_rows:
            ex = existing.get(dr['doc_key'])
            if ex and ex[1] == dr['source_hash'] and not force:
                doc_id_map[dr['doc_key']] = ex[0]
                continue
            cur.execute(
                """
                insert into public.chatbot_documents
                  (doc_key, title, category, college, dept, campus, years_label, year_range, url, source_hash, parsed_text, revised_date, status)
                values
                  (%s, %s, %s, %s, %s, %s, %s, %s::int4range, %s, %s, %s, %s, 'published')
                on conflict (doc_key) do update set
                  title = excluded.title, category = excluded.category, college = excluded.college,
                  dept = excluded.dept, campus = excluded.campus, years_label = excluded.years_label,
                  year_range = excluded.year_range, url = excluded.url, source_hash = excluded.source_hash,
                  parsed_text = excluded.parsed_text, revised_date = excluded.revised_date,
                  updated_at = now()
                  -- status는 덮지 않는다: 관리자가 내린·보관한·휴지통에 넣은 문서를 자동 수집이 되살리지 않게 (ADR 0047)
                returning id
                """,
                (
                    dr['doc_key'], dr['title'], dr['category'], dr['college'], dr['dept'],
                    dr['campus'], dr['years_label'], dr['year_range'], dr['url'],
                    dr['source_hash'], dr['parsed_text'], dr['revised_date'],
                ),
            )
            doc_id_map[dr['doc_key']] = cur.fetchone()[0]
            changed_keys.append(dr['doc_key'])

        print(f'[docs] total={len(doc_rows)}, upserted={len(changed_keys)}, skipped={len(doc_rows) - len(changed_keys)}', flush=True)

        # 변경된 문서의 청크 및 정규화 역색인(chatbot_chunk_terms) 원자적 교체
        flat_chunks = [(dk, c) for dk in changed_keys for c in chunks_by_doc[dk]]
        if flat_chunks:
            vecs = embed_all([c['full_text'] for _, c in flat_chunks], cache, tok)
            changed_ids = [doc_id_map[dk] for dk in changed_keys]
            cur.execute('delete from public.chatbot_chunks where doc_id = any(%s)', (changed_ids,))
            cur.executemany(
                """
                insert into public.chatbot_chunks
                  (doc_id, chunk_idx, prefix, content, d2q_questions, dl, embedding)
                values (%s, %s, %s, %s, %s, %s, %s::vector)
                """,
                [
                    (
                        doc_id_map[dk], c['chunk_idx'], c['prefix'], c['content'],
                        c['d2q_questions'], c['dl'], '[' + ','.join(f'{x:.6f}' for x in v) + ']',
                    )
                    for (dk, c), v in zip(flat_chunks, vecs)
                ],
            )
            cur.execute('select doc_id, chunk_idx, id from public.chatbot_chunks where doc_id = any(%s)', (changed_ids,))
            cid_map = {(r[0], r[1]): r[2] for r in cur.fetchall()}

            term_rows = 0
            with cur.copy('copy public.chatbot_chunk_terms (term, chunk_id, tf) from stdin') as cp:
                for dk, c in flat_chunks:
                    cid = cid_map[(doc_id_map[dk], c['chunk_idx'])]
                    for term, tf_val in c['bigram_tf'].items():
                        cp.write_row((term, cid, min(int(tf_val), 32767)))
                        term_rows += 1
            print(f'[chunks] inserted={len(flat_chunks)}, terms={term_rows}', flush=True)

        # 온톨로지 그래프 노드·엣지 일괄 동기화:
        # 1) Gemini 오프라인 추출 캐시(.harness/ontology-llm-cache.json)가 있으면 개념·관계 엣지를 우선 합류
        # 2) 개념(concept) 노드에도 bge-m3 임베딩을 부여해 실시간 검색에서 키워드 하드코딩 없이 자동 매칭
        # 3) 문서 평균 벡터 간 코사인 >= 0.78 상위 3건을 related_to 엣지로 자동 연결
        import numpy as np

        llm_cache_path = REPO / '.harness/ontology-llm-cache.json'
        llm_cache = json.loads(llm_cache_path.read_text(encoding='utf-8')) if llm_cache_path.exists() else {}
        llm_edges = []
        if llm_cache:
            for dr in doc_rows:
                llm_key = f"{dr['doc_key']}:{dr['source_hash']}"
                info = llm_cache.get(llm_key)
                if not info:
                    continue
                did = f"doc:{dr['doc_key']}"
                graph['nodes'][did]['meta']['llm'] = {'hash': llm_key, 'info': info}  # 다음 실행이 이어 쓴다
                for cname in info.get('concepts', []):
                    nid = f'concept:{cname}'
                    if nid not in graph['nodes']:
                        graph['nodes'][nid] = {'type': 'concept', 'label': cname, 'meta': {'source': 'gemini'}}
                    llm_edges.append({'src': did, 'rel': 'covers', 'dst': nid, 'meta': {'weight': 1.8}})
            print(f'[graph] merged gemini ontology cache: {len(llm_edges)} concept edges', flush=True)

        # 개념 노드 텍스트 임베딩 (예: '학사제도 개념: 재수강') — 실시간 질문 벡터와 직접 비교용
        concept_nids = [nid for nid, n in graph['nodes'].items() if n['type'] == 'concept']
        concept_texts = [f"상명대학교 학사 규정 주제: {graph['nodes'][nid]['label']}" for nid in concept_nids]
        concept_vecs = embed_all(concept_texts, cache, tok) if concept_nids else []
        concept_vec_map = {nid: '[' + ','.join(f'{x:.6f}' for x in v) + ']' for nid, v in zip(concept_nids, concept_vecs)}

        doc_keys_ordered = [dr['doc_key'] for dr in doc_rows]
        doc_vecs = []
        for dk in doc_keys_ordered:
            c_list = chunks_by_doc[dk]
            h_list = [hashlib.sha1(c['full_text'].encode('utf-8')).hexdigest() for c in c_list]
            vecs_d = [cache[h] for h in h_list if h in cache]
            if vecs_d:
                mean_v = np.mean(np.array(vecs_d, dtype=np.float32), axis=0)
                nrm = float(np.linalg.norm(mean_v)) or 1.0
                doc_vecs.append(mean_v / nrm)
            else:
                doc_vecs.append(np.zeros(1024, dtype=np.float32))

        M = np.stack(doc_vecs, axis=0)
        sim_mat = M @ M.T
        np.fill_diagonal(sim_mat, -1.0)
        related_edges = []
        for i, dk in enumerate(doc_keys_ordered):
            top3 = np.argsort(-sim_mat[i])[:3]
            for j in top3:
                sc = float(sim_mat[i, j])
                if sc >= 0.78:
                    related_edges.append({
                        'src': f'doc:{dk}',
                        'rel': 'related_to',
                        'dst': f'doc:{doc_keys_ordered[j]}',
                        'meta': {'weight': round(sc, 4)},
                    })
        all_edges = graph['edges'] + llm_edges + related_edges
        print(f'[graph] concept_nodes_embedded={len(concept_nids)}, rule_edges={len(graph["edges"])}, auto_related_edges={len(related_edges)}', flush=True)

        cur.executemany(
            """
            insert into public.chatbot_graph_nodes (id, node_type, label, doc_id, embedding, meta)
            values (%s, %s, %s, %s, %s::vector, %s::jsonb)
            on conflict (id) do update set
              label = excluded.label, doc_id = excluded.doc_id,
              embedding = excluded.embedding,
              -- 저장해 둔 주제(meta.llm)는 남기되, 다른 문서가 만들어 둔 노드였으면 버린다
              meta = case when chatbot_graph_nodes.doc_id is distinct from excluded.doc_id then '{}'::jsonb else chatbot_graph_nodes.meta end || excluded.meta
            """,
            [
                (
                    nid, n['type'], n['label'],
                    doc_id_map.get(nid.removeprefix('doc:')) if n['type'] == 'document' else None,
                    concept_vec_map.get(nid),
                    json.dumps(n['meta'], ensure_ascii=False),
                )
                for nid, n in graph['nodes'].items()
            ],
        )

        # 과목·학기·공지 순서는 문서에서 매번 새로 만들므로 옛 관계를 지우고 넣는다(조각 번호나 바로 앞 공지가 바뀔 수 있다)
        cur.execute("delete from public.chatbot_graph_edges where rel in ('teaches', 'held_in', 'newer_than')")
        cur.executemany(
            """
            insert into public.chatbot_graph_edges (src_id, rel, dst_id, weight, meta)
            values (%s, %s, %s, %s, %s::jsonb)
            on conflict (src_id, rel, dst_id) do update set weight = excluded.weight, meta = excluded.meta
            """,
            [
                (
                    e['src'], e['rel'], e['dst'],
                    float(e['meta'].get('weight', 1.0)),
                    json.dumps(e['meta'], ensure_ascii=False),
                )
                for e in all_edges
            ],
        )

        con.commit()
    with psycopg.connect(dsn, autocommit=True) as con:
        con.execute('analyze public.chatbot_documents; analyze public.chatbot_chunks; analyze public.chatbot_chunk_terms; analyze public.chatbot_graph_nodes; analyze public.chatbot_graph_edges;')
    print(f'[done] ingested in {time.perf_counter() - t0:.1f}s (graph: {graph["stats"]})', flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--chunking', choices=['baseline', 'article', 'hierarchy'], default='baseline')
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    doc_rows, chunks_by_doc, graph = prepare_payload(args.chunking)
    total_chunks = sum(len(v) for v in chunks_by_doc.values())
    print(f'[prepare] chunking={args.chunking} docs={len(doc_rows)} chunks={total_chunks} graph={graph["stats"]}', flush=True)
    if args.dry_run:
        return

    dsn = os.environ.get('DATABASE_URL')
    if not dsn:
        raise RuntimeError('DATABASE_URL environment variable is required (or pass --dry-run)')
    ingest_to_postgres(dsn, doc_rows, chunks_by_doc, graph, args.force)


if __name__ == '__main__':
    main()
