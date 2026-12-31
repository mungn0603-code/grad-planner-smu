"""M1 실험 2 & 3: 온톨로지·시간축 그래프 자동 구축 + 검색 결합 비교 + 3단계 임계값(T_refuse/T_answer) 실측 (ADR 0046).

1. 629개 문서 + rules.json에서 결정론적 규칙만으로 온톨로지·시간축 그래프 구축:
   - 노드 5종: college, dept, year_band, concept(학사제도 23종), document(629개)
   - 엣지 4종: belongs_to(학과→단과대), applies_to(문서→학과/학번), supersedes(구판→신판 시간축), references(「규정명」 교차참조 + 문서→학사제도)
2. 검색 방식 4종 비교 (108문항 + 관계/연도/부서 10문항):
   - dense_only (bge-m3)
   - bm25_only (2글자 BM25)
   - hybrid_rrf (bge-m3 + 2글자 BM25, RRF k=60)
   - ontology_hybrid_rrf (온톨로지 1~2홉 후보 + 학번/학과 선필터 + bge-m3 + BM25 → RRF)
3. 3단계 응답 게이트 임계값(T_refuse, T_answer) 실측:
   - 정상 108문항 vs 범위 밖(OOD) 30문항 vs 모호 10문항의 top_cos · bm25_top · score_gap 분포 분석

실행:
  python etl/smu-cheonan/bench/graph_bench.py
"""
import hashlib, json, os, pathlib, re, sys, time, urllib.request
from collections import defaultdict
import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from ontology_entities import chat_body  # noqa: E402
from rank_bm25 import BM25Okapi

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[2]
DOCS_ROOT = REPO / 'data/smu-cheonan/rules-docs'
RULES_JSON = REPO / 'data/smu-cheonan/rules.json'
QUESTIONS_PATH = HERE / 'questions.json'
EXTRA_PATH = HERE / 'questions_eval_extra.json'
D2Q_PATH = HERE / 'd2q-questions.json'
CACHE_PATH = REPO / '.harness/bge-m3-cache.json'
OUT_PATH = HERE / 'graph-threshold-result.json'
GRAPH_DUMP = HERE / 'ontology-graph-stats.json'

CF_ACCOUNT = os.environ.get('CF_ACCOUNT', 'afdce6720b364263bb4ec523f8eed280')

# 학사제도 온톨로지 개념어 사전 (23종) — 문서와 질문을 개념 노드로 연결
CONCEPTS = {
    '재수강': ['재수강', '성적 취소', '재이수'],
    '휴학': ['휴학', '군휴학', '질병휴학', '일반휴학', '창업휴학'],
    '복학': ['복학', '복학원학년'],
    '자퇴·제적': ['자퇴', '제적', '그만두', '미등록', '미복학'],
    '학사경고': ['학사경고', '경고'],
    '학점포기': ['학점포기', '학점 포기'],
    '계절학기': ['계절학기', '계절수업', '하계', '동계'],
    '다전공': ['다전공', '복수전공', '제2전공', '연계전공', '융합전공', '자기설계'],
    '부전공': ['부전공'],
    '마이크로전공': ['마이크로전공', '마이크로'],
    '심화전공': ['심화전공', '단일전공'],
    '전과': ['전과', '소속변경', '캠퍼스 간'],
    '조기졸업': ['조기졸업'],
    '졸업이수학점': ['졸업이수학점', '졸업요건', '졸업학점', '졸업 소요'],
    '졸업인증': ['졸업인증', '포트폴리오', '졸업논문', '졸업작품'],
    '장학금': ['장학금', '장학', '국가장학', '성적장학'],
    '현장실습': ['현장실습', '인턴', '표준현장실습'],
    '학점등록·초과학기': ['초과학기', '학점등록', '수업연한 초과', '등록금'],
    '출결·공결': ['공결', '결석', '출석인정', '출결', '지각', '예비군'],
    '편입학': ['편입', '편입생', '학사편입', '인정학점'],
    '교양': ['교양', '균형교양', '기초교양', '상명핵심역량'],
    'SM-CDR': ['sm-cdr', 'cdr', '경력개발'],
    '수강신청·이월': ['수강신청', '학점 이월', '이월', '잔여 학점', '수강취소'],
}

RE_BRACKET_REF = re.compile(r'「\s*([^」]{2,40})\s*」')
RE_YEAR_Q = re.compile(r'(20[12]\d)\s*학번|([12]\d)\s*학번')


def get_cf_token() -> str:
    if t := os.environ.get('CF_TOKEN') or os.environ.get('CF_API_TOKEN'):
        return t
    cfg = pathlib.Path(os.environ['APPDATA']) / 'xdg.config/.wrangler/config/default.toml'
    m = re.search(r'oauth_token = "(.+)"', cfg.read_text(encoding='utf-8'))
    if not m:
        raise RuntimeError('Cloudflare token not found')
    return m.group(1)


def parse_year_range(years_str: str) -> tuple[int | None, int | None]:
    s = (years_str or '전체').strip()
    if s in ('', '전체'):
        return (None, None)
    if re.fullmatch(r'\d{4}', s):
        y = int(s)
        return (y, y)
    if m := re.fullmatch(r'(\d{4})~', s):
        return (int(m.group(1)), None)
    if m := re.fullmatch(r'~(\d{4})', s):
        return (None, int(m.group(1)))
    if m := re.fullmatch(r'(\d{4})~(\d{4})', s):
        return (int(m.group(1)), int(m.group(2)))
    return (None, None)


def year_matches(yr: tuple[int | None, int | None], y: int | None) -> bool:
    if y is None:
        return True
    lo, hi = yr
    if lo is not None and y < lo:
        return False
    if hi is not None and y > hi:
        return False
    return True


def load_docs():
    docs = []
    for f in sorted(DOCS_ROOT.glob('*/*.md')):
        raw = f.read_text(encoding='utf-8').replace('\x00', '')
        m = re.match(r'^---\n(.*?)\n---\n', raw, re.S)
        meta = {}
        if m:
            for line in m.group(1).splitlines():
                km = re.match(r'^(\w+):\s*"(.*)"$', line.strip())
                if km:
                    meta[km.group(1)] = km.group(2)
        doc_key = f'{f.parent.name}/{f.name}'
        body = chat_body(doc_key, (raw[m.end():] if m else raw).strip())
        docs.append({
            'doc': doc_key,
            'folder': f.parent.name,
            'title': meta.get('title', f.stem),
            'dept': meta.get('dept', '전체'),
            'years': meta.get('years', '전체'),
            'year_range': parse_year_range(meta.get('years', '전체')),
            'revised': meta.get('revised', ''),
            'posted': meta.get('posted', ''),
            'url': meta.get('url', ''),
            'body': body,
        })
    return docs


def build_ontology_graph(docs):
    """결정론적 규칙으로 노드 5종·엣지 4종 온톨로지 그래프를 구축한다."""
    t0 = time.perf_counter()
    rules = json.loads(RULES_JSON.read_text(encoding='utf-8'))
    nodes = {}  # node_id -> {type, label, meta}
    edges = []  # {src, rel, dst, meta}

    def add_node(nid, ntype, label, meta=None):
        if nid not in nodes:
            nodes[nid] = {'type': ntype, 'label': label, 'meta': meta or {}}

    # 1. 단과대·학과 계층 (rules.json 정본)
    dept_to_college = {}
    all_dept_names = set()
    for pid, pinfo in rules.get('programs', {}).items():
        dname = pinfo['name']
        col = pinfo.get('college')
        all_dept_names.add(dname)
        add_node(f'dept:{dname}', 'dept', dname, {'program_id': pid})
        if col:
            dept_to_college[dname] = col
            add_node(f'college:{col}', 'college', col)
            edges.append({'src': f'dept:{dname}', 'rel': 'belongs_to', 'dst': f'college:{col}', 'meta': {}})

    # 2. 학사제도 개념 노드
    for cname in CONCEPTS:
        add_node(f'concept:{cname}', 'concept', cname)

    # 3. 문서 노드 + 적용(학과/학번) + 개념 연결
    title_to_docs = defaultdict(list)
    by_cat_dept = defaultdict(list)
    for d in docs:
        did = f"doc:{d['doc']}"
        add_node(did, 'document', d['title'], {
            'folder': d['folder'], 'dept': d['dept'], 'years': d['years'], 'revised': d['revised']
        })
        norm_title = re.sub(r'\s+', '', d['title'])
        title_to_docs[norm_title].append(d['doc'])
        by_cat_dept[(d['folder'], d['dept'])].append(d)

        if d['dept'] and d['dept'] != '전체':
            all_dept_names.add(d['dept'])
            add_node(f"dept:{d['dept']}", 'dept', d['dept'])
            edges.append({'src': did, 'rel': 'applies_to', 'dst': f"dept:{d['dept']}", 'meta': {}})

        yb = d['years'] or '전체'
        add_node(f'year:{yb}', 'year_band', yb, {'range': d['year_range']})
        edges.append({'src': did, 'rel': 'applies_to', 'dst': f'year:{yb}', 'meta': {}})

        low_title = d['title'].lower()
        low_head = (d['title'] + '\n' + d['body'][:2000]).lower()
        for cname, kws in CONCEPTS.items():
            in_title = any(kw in low_title for kw in kws)
            hits = sum(low_head.count(kw) for kw in kws)
            if in_title or hits >= 2:
                edges.append({
                    'src': did, 'rel': 'covers', 'dst': f'concept:{cname}',
                    'meta': {'weight': 2.0 if in_title else min(1.5, 0.5 + hits * 0.2)}
                })

    # 4. 시간축 개정·대체(supersedes) 엣지: 같은 (카테고리, 학과) 내 연도별 단일판 시계열 연결
    for (cat, dept), group in by_cat_dept.items():
        dated = [d for d in group if d['year_range'][0] is not None and d['year_range'][0] == d['year_range'][1]]
        dated.sort(key=lambda x: x['year_range'][0])
        for a, b in zip(dated, dated[1:]):
            edges.append({
                'src': f"doc:{b['doc']}", 'rel': 'supersedes', 'dst': f"doc:{a['doc']}",
                'meta': {'from_year': a['year_range'][0], 'to_year': b['year_range'][0]}
            })

    # 5. 규정 간 교차 참조(references) 엣지: 본문 「규정명」 꺾쇠 인용 정규식 추출
    seen_ref = set()
    for d in docs:
        did = f"doc:{d['doc']}"
        for ref_raw in RE_BRACKET_REF.findall(d['body']):
            ref_norm = re.sub(r'\s+', '', ref_raw)
            if len(ref_norm) < 2:
                continue
            targets = title_to_docs.get(ref_norm, [])
            if not targets:
                # 부분 매칭 (예: '학칙' -> '상명대학교 학칙')
                targets = [dk for nt, dks in title_to_docs.items() if ref_norm == nt or (len(ref_norm) >= 4 and ref_norm in nt) for dk in dks]
            for tdoc in targets[:3]:
                if tdoc != d['doc'] and (d['doc'], tdoc) not in seen_ref:
                    seen_ref.add((d['doc'], tdoc))
                    edges.append({'src': did, 'rel': 'references', 'dst': f'doc:{tdoc}', 'meta': {'mention': ref_raw}})

    # 인접 리스트 구축
    adj_out = defaultdict(list)
    adj_in = defaultdict(list)
    for e in edges:
        adj_out[e['src']].append(e)
        adj_in[e['dst']].append(e)

    build_ms = round((time.perf_counter() - t0) * 1000, 1)
    by_ntype = defaultdict(int)
    for n in nodes.values():
        by_ntype[n['type']] += 1
    by_rel = defaultdict(int)
    for e in edges:
        by_rel[e['rel']] += 1

    stats = {
        'build_ms': build_ms,
        'nodes_total': len(nodes),
        'edges_total': len(edges),
        'nodes_by_type': dict(by_ntype),
        'edges_by_rel': dict(by_rel),
    }
    return {'nodes': nodes, 'edges': edges, 'adj_out': adj_out, 'adj_in': adj_in, 'depts': sorted(all_dept_names, key=len, reverse=True), 'colleges': sorted(set(dept_to_college.values()), key=len, reverse=True), 'stats': stats}


def extract_query_entities(q: str, graph) -> dict:
    low = q.lower()
    years = []
    for m in RE_YEAR_Q.finditer(q):
        y = int(m.group(1)) if m.group(1) else 2000 + int(m.group(2))
        if 2015 <= y <= 2030:
            years.append(y)
    depts = [d for d in graph['depts'] if d in q]
    colleges = [c for c in graph['colleges'] if c in q]
    concepts = [c for c, kws in CONCEPTS.items() if any(kw in low for kw in kws)]
    return {'years': years, 'depts': depts, 'colleges': colleges, 'concepts': concepts}


def graph_candidate_docs(q: str, graph, docs_by_key: dict, student_year: int | None = None, student_dept: str | None = None) -> tuple[list[str], dict]:
    """온톨로지 1~2홉 탐색으로 질문과 구조적으로 연결된 문서 순위를 계산한다."""
    ent = extract_query_entities(q, graph)
    target_years = ent['years'] or ([student_year] if student_year else [])
    target_depts = ent['depts'] or ([student_dept] if student_dept else [])

    scores = defaultdict(float)

    # 1홉: 개념 노드 -> covers 엣지 역탐색 -> 관련 문서
    for c in ent['concepts']:
        for e in graph['adj_in'].get(f'concept:{c}', []):
            if e['rel'] == 'covers':
                dk = e['src'].removeprefix('doc:')
                scores[dk] += e['meta'].get('weight', 1.0)

    # 1홉: 학과 노드 -> applies_to 엣지 역탐색
    for dname in target_depts:
        for e in graph['adj_in'].get(f'dept:{dname}', []):
            if e['rel'] == 'applies_to':
                dk = e['src'].removeprefix('doc:')
                scores[dk] += 2.0

    # 2홉: 단과대 -> 소속 학과 -> 문서
    for col in ent['colleges']:
        for e1 in graph['adj_in'].get(f'college:{col}', []):
            if e1['rel'] == 'belongs_to':
                for e2 in graph['adj_in'].get(e1['src'], []):
                    if e2['rel'] == 'applies_to':
                        dk = e2['src'].removeprefix('doc:')
                        scores[dk] += 1.0

    # 2홉: 개념/학과로 찾은 상위 문서에서 references / supersedes 엣지 확장
    seed_docs = [dk for dk, _ in sorted(scores.items(), key=lambda x: -x[1])[:8]]
    for dk in seed_docs:
        for e in graph['adj_out'].get(f'doc:{dk}', []):
            if e['rel'] == 'references':
                tdk = e['dst'].removeprefix('doc:')
                scores[tdk] += 0.6
            elif e['rel'] == 'supersedes' and len(target_years) >= 2:
                tdk = e['dst'].removeprefix('doc:')
                scores[tdk] += 0.5

    # 연도 정합 가점 (명시된 연도와 일치하는 문서 부스트)
    if target_years:
        for dk, d in docs_by_key.items():
            lo, hi = d['year_range']
            if lo is not None or hi is not None:
                if any(year_matches(d['year_range'], y) for y in target_years):
                    if dk in scores or (lo == hi and lo in target_years):
                        scores[dk] += 1.5

    ranked = [dk for dk, _ in sorted(scores.items(), key=lambda x: -x[1])[:50]]
    return ranked, ent


def bigrams(text: str) -> list[str]:
    out = []
    for w in re.findall(r'\w+', text.lower()):
        out += [w] if len(w) <= 2 else [w[i:i + 2] for i in range(len(w) - 1)]
    return out


def rrf_docs(doc_lists: list[list[str]], weights: list[float] | None = None, k: int = 60) -> list[str]:
    ws = weights or [1.0] * len(doc_lists)
    sc = defaultdict(float)
    for L, w in zip(doc_lists, ws):
        for r, dk in enumerate(L):
            sc[dk] += w / (k + r + 1)
    return [dk for dk, _ in sorted(sc.items(), key=lambda x: -x[1])]


def embed_texts(texts: list[str], cache: dict, tok: str, label: str) -> np.ndarray:
    hashes = [hashlib.sha1(t.encode('utf-8')).hexdigest() for t in texts]
    todo = {h: t for h, t in zip(hashes, texts) if h not in cache}
    if todo:
        items = list(todo.items())
        print(f'[{label}] embedding {len(items)} texts...', flush=True)
        for i in range(0, len(items), 50):
            batch = items[i:i + 50]
            req = urllib.request.Request(
                f'https://api.cloudflare.com/client/v4/accounts/{CF_ACCOUNT}/ai/run/@cf/baai/bge-m3',
                data=json.dumps({'text': [t for _, t in batch]}).encode('utf-8'),
                headers={'Authorization': f'Bearer {tok}', 'Content-Type': 'application/json'},
            )
            with urllib.request.urlopen(req, timeout=120) as resp:
                vecs = json.load(resp)['result']['data']
            for (h, _), v in zip(batch, vecs):
                cache[h] = v
        CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        CACHE_PATH.write_text(json.dumps(cache), encoding='utf-8')
    E = np.array([cache[h] for h in hashes], dtype=np.float32)
    norms = np.linalg.norm(E, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    return E / norms


def main():
    tok = get_cf_token()
    cache = json.loads(CACHE_PATH.read_text(encoding='utf-8')) if CACHE_PATH.exists() else {}
    docs = load_docs()
    docs_by_key = {d['doc']: d for d in docs}
    graph = build_ontology_graph(docs)
    print('Ontology graph built:', graph['stats'], flush=True)
    GRAPH_DUMP.write_text(json.dumps(graph['stats'], ensure_ascii=False, indent=2), encoding='utf-8')

    # 청킹(baseline 1000 + d2q — 청킹 실험 결과에서 더 나은 방식이 있으면 추후 반영 가능)
    d2q = json.loads(D2Q_PATH.read_text(encoding='utf-8'))
    chunks, keys = [], []
    for d in docs:
        body = d['body']
        parts = [body] if len(body) <= 1000 else [body[i:i + 1000] for i in range(0, len(body), 1000)]
        for idx, p in enumerate(parts):
            chunks.append((d['doc'], f"{d['title']}\n{p}"))
            keys.append(f"{d['doc']}#{idx}")

    E = embed_texts([c for _, c in chunks], cache, tok, 'chunks')
    bm_texts = [c + '\n' + '\n'.join(d2q.get(k, [])) for (_, c), k in zip(chunks, keys)]
    bm = BM25Okapi([bigrams(t) for t in bm_texts])

    qs = json.loads(QUESTIONS_PATH.read_text(encoding='utf-8'))
    extra = json.loads(EXTRA_PATH.read_text(encoding='utf-8'))
    ood_qs = extra['ood_questions']
    amb_qs = extra['ambiguous_questions']
    rel_qs = extra['relation_questions']

    Q_main = embed_texts([q['q'] for q in qs], cache, tok, 'qs_main')
    Q_ood = embed_texts([q['q'] for q in ood_qs], cache, tok, 'qs_ood')
    Q_amb = embed_texts([q['q'] for q in amb_qs], cache, tok, 'qs_amb')
    Q_rel = embed_texts([q['q'] for q in rel_qs], cache, tok, 'qs_rel')

    def top_docs_from_scores(score_arr, top_k=50):
        order = np.argsort(-score_arr)[:top_k * 3]
        seen, out = set(), []
        for idx in order:
            dk = chunks[idx][0]
            if dk not in seen:
                seen.add(dk)
                out.append(dk)
                if len(out) >= top_k:
                    break
        return out

    def eval_set(q_list, Q_mat, exp_field='exp', with_profile=False):
        modes = ['dense_only', 'bm25_only', 'hybrid_rrf', 'ontology_hybrid_rrf']
        ranks = {m: [] for m in modes}
        t_graph = []
        cos_stats = []
        for i, q in enumerate(q_list):
            sims = E @ Q_mat[i]
            bm_sc = bm.get_scores(bigrams(q['q']))
            dense_docs = top_docs_from_scores(sims, 50)
            bm_docs = top_docs_from_scores(bm_sc, 50)
            hyb_docs = rrf_docs([dense_docs, bm_docs], [1.0, 1.0])

            t0 = time.perf_counter()
            g_docs, ent = graph_candidate_docs(
                q['q'], graph, docs_by_key,
                student_year=q.get('student_year') if with_profile else None,
                student_dept=q.get('student_dept') if with_profile else None,
            )
            t_graph.append((time.perf_counter() - t0) * 1000.0)
            # 온톨로지 그래프 후보를 가중치 0.5로 RRF 결합 + 단일 연도 명시 시 불일치 연도 문서 후순위
            onto_docs = rrf_docs([dense_docs, bm_docs, g_docs], [1.0, 1.0, 0.5]) if g_docs else hyb_docs
            if len(ent['years']) == 1:
                y0 = ent['years'][0]
                matched = [dk for dk in onto_docs if year_matches(docs_by_key[dk]['year_range'], y0)]
                others = [dk for dk in onto_docs if not year_matches(docs_by_key[dk]['year_range'], y0)]
                onto_docs = matched + others

            exp = set(q[exp_field])
            for m, dlist in zip(modes, [dense_docs, bm_docs, hyb_docs, onto_docs]):
                rk = next((pos + 1 for pos, d in enumerate(dlist) if d in exp), None)
                ranks[m].append(rk)

            top2_cos = sorted(sims, reverse=True)[:2]
            cos_stats.append({
                'qid': q['qid'],
                'top_cos': round(float(top2_cos[0]), 4),
                'gap_cos': round(float(top2_cos[0] - top2_cos[1]), 4),
                'top_bm25': round(float(np.max(bm_sc)), 2),
            })

        summary = {}
        for m in modes:
            rks = ranks[m]
            n = len(rks)
            summary[m] = {
                'n': n,
                'R@1': round(sum(1 for r in rks if r and r <= 1) / n, 4),
                'R@5': round(sum(1 for r in rks if r and r <= 5) / n, 4),
                'R@20': round(sum(1 for r in rks if r and r <= 20) / n, 4),
                'MRR@10': round(sum(1.0 / r for r in rks if r and r <= 10) / n, 4),
            }
        return summary, round(float(np.mean(t_graph)), 3), cos_stats

    main_sum, main_gms, main_cos = eval_set(qs, Q_main, 'exp', False)
    rel_sum, rel_gms, rel_cos = eval_set(rel_qs, Q_rel, 'exp_any', True)

    # OOD / Ambiguous 분포 계산 (임계값 T_refuse / T_answer 도출)
    def score_dist(q_list, Q_mat):
        rows = []
        for i, q in enumerate(q_list):
            sims = E @ Q_mat[i]
            bm_sc = bm.get_scores(bigrams(q['q']))
            # 문서 단위 상위 2개 코사인 유사도
            doc_max = {}
            for idx, s in enumerate(sims):
                dk = chunks[idx][0]
                if dk not in doc_max or s > doc_max[dk]:
                    doc_max[dk] = float(s)
            top2 = sorted(doc_max.values(), reverse=True)[:2]
            rows.append({
                'qid': q['qid'], 'q': q['q'],
                'top_cos': round(top2[0], 4),
                'gap_cos': round(top2[0] - top2[1], 4),
                'top_bm25': round(float(np.max(bm_sc)), 2),
            })
        return rows

    ood_rows = score_dist(ood_qs, Q_ood)
    amb_rows = score_dist(amb_qs, Q_amb)

    # 임계값 스윕: T_refuse 후보 0.40 ~ 0.65 (0.02 단위)
    in_cos = [r['top_cos'] for r in main_cos]
    ood_cos = [r['top_cos'] for r in ood_rows]
    amb_cos = [r['top_cos'] for r in amb_rows]
    sweep = []
    for th in [round(0.40 + 0.02 * i, 2) for i in range(14)]:
        in_pass = sum(1 for c in in_cos if c >= th) / len(in_cos)
        ood_block = sum(1 for c in ood_cos if c < th) / len(ood_cos)
        sweep.append({
            'threshold': th,
            'in_domain_keep_rate': round(in_pass, 4),
            'ood_refuse_rate': round(ood_block, 4),
            'false_refuse_count': sum(1 for c in in_cos if c < th),
            'ood_leak_count': sum(1 for c in ood_cos if c >= th),
        })

    out = {
        'graph_stats': graph['stats'],
        'main_108': {'summary': main_sum, 'graph_query_ms': main_gms},
        'relation_10': {'summary': rel_sum, 'graph_query_ms': rel_gms},
        'cos_distributions': {
            'in_domain_108': {
                'min': round(min(in_cos), 4), 'p05': round(float(np.percentile(in_cos, 5)), 4),
                'p25': round(float(np.percentile(in_cos, 25)), 4), 'p50': round(float(np.percentile(in_cos, 50)), 4),
                'max': round(max(in_cos), 4),
            },
            'ood_30': {
                'min': round(min(ood_cos), 4), 'p50': round(float(np.percentile(ood_cos, 50)), 4),
                'p90': round(float(np.percentile(ood_cos, 90)), 4), 'p95': round(float(np.percentile(ood_cos, 95)), 4),
                'max': round(max(ood_cos), 4),
            },
            'ambiguous_10': {
                'min': round(min(amb_cos), 4), 'p50': round(float(np.percentile(amb_cos, 50)), 4),
                'max': round(max(amb_cos), 4),
            },
        },
        'threshold_sweep': sweep,
        'ood_top5_highest': sorted(ood_rows, key=lambda x: -x['top_cos'])[:5],
        'in_domain_top5_lowest': sorted(main_cos, key=lambda x: x['top_cos'])[:5],
        'ambiguous_rows': amb_rows,
    }
    OUT_PATH.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding='utf-8')
    print('\n=== MAIN 108 ===')
    for m, s in main_sum.items():
        print(f'  {m:22s}: R@1={s["R@1"]:.3f} R@5={s["R@5"]:.3f} R@20={s["R@20"]:.3f} MRR={s["MRR@10"]:.3f}')
    print('=== RELATION 10 ===')
    for m, s in rel_sum.items():
        print(f'  {m:22s}: R@1={s["R@1"]:.3f} R@5={s["R@5"]:.3f} R@20={s["R@20"]:.3f} MRR={s["MRR@10"]:.3f}')
    print('=== COS DISTRIBUTIONS ===')
    print(json.dumps(out['cos_distributions'], indent=2))
    print('=== THRESHOLD SWEEP ===')
    for row in sweep:
        print(f"  th={row['threshold']:.2f} | keep={row['in_domain_keep_rate']:.3f} (miss {row['false_refuse_count']}) | ood_block={row['ood_refuse_rate']:.3f} (leak {row['ood_leak_count']})")


if __name__ == '__main__':
    main()
