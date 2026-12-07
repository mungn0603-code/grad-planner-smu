"""M1 실험 1: 청킹 후보 4안 비교 + Cloudflare Workers AI bge-m3 지연시간·d2q 효과 실측 (ADR 0037 결정 2, ADR 0046 M1).

비교 대상 4안 (동일 문서 629개, 동일 질문 108개, 동일 검색 Workers AI bge-m3 + 2글자 BM25 + RRF k=60):
  1. baseline_1000    : 현행 1000자 고정 분할 + 제목 접두
  2. article_boundary : 규정 제n조·문단 경계 우선 분할 (1000자 이내 묶기) + 제목 접두
  3. table_header     : 2 + 표(마크다운/졸업이수학점/교육과정 헤더) 분할 시 헤더 반복
  4. hierarchy_prefix : 3 + 접두를 '문서 제목 > 장/소제목 > 조 제목' 계층 경로로 보강

추가 측정:
  - baseline_1000 + d2q(기존 204청크 예상 질문) 적용 시 Workers AI bge-m3 R@5 확인
  - Workers AI bge-m3 단건 질문 임베딩 지연시간(p50, p95, mean ms)

실행 (저장소 루트 또는 bench 폴더에서):
  python etl/smu-cheonan/bench/chunk_bench.py
"""
import hashlib, json, os, pathlib, re, time, urllib.request
import numpy as np
from rank_bm25 import BM25Okapi

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[2]
DOCS_ROOT = REPO / 'data/smu-cheonan/rules-docs'
QUESTIONS_PATH = HERE / 'questions.json'
D2Q_PATH = HERE / 'd2q-questions.json'
CACHE_DIR = REPO / '.harness'
CACHE_PATH = CACHE_DIR / 'bge-m3-cache.json'
OUT_PATH = HERE / 'chunk-bench-result.json'

CF_ACCOUNT = os.environ.get('CF_ACCOUNT', 'afdce6720b364263bb4ec523f8eed280')
MAX_CHARS = 1000


def get_cf_token() -> str:
    if t := os.environ.get('CF_TOKEN') or os.environ.get('CF_API_TOKEN'):
        return t
    cfg = pathlib.Path(os.environ['APPDATA']) / 'xdg.config/.wrangler/config/default.toml'
    m = re.search(r'oauth_token = "(.+)"', cfg.read_text(encoding='utf-8'))
    if not m:
        raise RuntimeError('Cloudflare token not found in env or wrangler config')
    return m.group(1)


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
        title = meta.get('title', f.stem)
        body = (raw[m.end():] if m else raw).strip()
        # 본문 첫 줄에 중복된 `# 제목`이 있으면 유지하되 파싱 기준은 body
        doc_key = f'{f.parent.name}/{f.name}'
        docs.append({
            'doc': doc_key,
            'folder': f.parent.name,
            'title': title,
            'body': body,
            'meta': meta,
        })
    return docs


def split_fixed(text: str, limit: int = MAX_CHARS) -> list[str]:
    if len(text) <= limit:
        return [text]
    return [text[i:i + limit] for i in range(0, len(text), limit)]


def chunk_baseline(docs):
    chunks, keys = [], []
    for d in docs:
        parts = split_fixed(d['body'], MAX_CHARS)
        for idx, p in enumerate(parts):
            chunks.append((d['doc'], f"{d['title']}\n{p}"))
            keys.append(f"{d['doc']}#{idx}")
    return chunks, keys


RE_CHAPTER = re.compile(r'^(제\d+장[^\n]*)')
RE_ARTICLE = re.compile(r'^(제\d+조(?:의\d+)?\s*(?:\([^)]+\))?)')
RE_MD_HEAD = re.compile(r'^(#{2,3})\s+(.+)')
RE_TABLE_LINE = re.compile(r'^\|.*\|$')


def parse_units(body: str):
    """문서를 조문/소제목/표/문단 단위로 분해하면서 현재 계층(장, 조/소제목)과 표 헤더를 추적한다."""
    lines = body.splitlines()
    has_articles = sum(1 for l in lines if RE_ARTICLE.match(l.strip())) >= 3
    units = []  # list of dict: {text, chapter, section, table_header}
    chapter = ''
    section = ''
    buf = []
    buf_section = ''
    buf_chapter = ''
    in_table = False
    table_header = ''

    def flush():
        nonlocal buf
        txt = '\n'.join(buf).strip()
        if txt:
            units.append({
                'text': txt,
                'chapter': buf_chapter,
                'section': buf_section,
                'table_header': table_header if in_table else '',
            })
        buf = []

    i = 0
    while i < len(lines):
        line = lines[i]
        s = line.strip()

        # 마크다운 표 감지
        if RE_TABLE_LINE.match(s):
            if not in_table:
                flush()
                in_table = True
                buf_chapter, buf_section = chapter, section
                # 헤더 + 구분선 2줄 캡처
                if i + 1 < len(lines) and re.match(r'^\|[\s:|-]+\|$', lines[i + 1].strip()):
                    table_header = f"{s}\n{lines[i + 1].strip()}"
                    buf.append(s)
                    buf.append(lines[i + 1].strip())
                    i += 2
                    continue
                else:
                    table_header = s
            buf.append(line)
            i += 1
            continue
        elif in_table:
            flush()
            in_table = False
            table_header = ''

        # 장/조/소제목 경계
        cm = RE_CHAPTER.match(s)
        am = RE_ARTICLE.match(s) if has_articles else None
        hm = RE_MD_HEAD.match(s)

        if cm:
            flush()
            chapter = cm.group(1).strip()
            section = ''
            buf_chapter, buf_section = chapter, section
            buf.append(line)
        elif am:
            flush()
            section = am.group(1).strip()
            buf_chapter, buf_section = chapter, section
            buf.append(line)
        elif hm:
            flush()
            if len(hm.group(1)) == 2:
                chapter = hm.group(2).strip()
                section = ''
            else:
                section = hm.group(2).strip()
            buf_chapter, buf_section = chapter, section
            buf.append(line)
        elif not s and not has_articles:
            # 비규정 문서는 빈 줄(문단 경계)에서 끊어 묶기 단위로 활용
            flush()
            buf_chapter, buf_section = chapter, section
        else:
            if not buf:
                buf_chapter, buf_section = chapter, section
            buf.append(line)
        i += 1

    flush()
    return units


def split_table_with_header(text: str, header: str, limit: int = MAX_CHARS) -> list[str]:
    if len(text) <= limit or not header:
        return split_fixed(text, limit)
    lines = text.splitlines()
    hdr_lines = header.splitlines()
    body_lines = lines[len(hdr_lines):] if lines[:len(hdr_lines)] == hdr_lines else lines
    out, cur = [], list(hdr_lines)
    cur_len = sum(len(x) + 1 for x in cur)
    for ln in body_lines:
        if cur_len + len(ln) + 1 > limit and len(cur) > len(hdr_lines):
            out.append('\n'.join(cur))
            cur = list(hdr_lines)
            cur_len = sum(len(x) + 1 for x in cur)
        cur.append(ln)
        cur_len += len(ln) + 1
    if len(cur) > len(hdr_lines) or not out:
        out.append('\n'.join(cur))
    return out


def chunk_structured(docs, repeat_table_header: bool, use_hierarchy_prefix: bool):
    chunks, keys = [], []
    for d in docs:
        if len(d['body']) <= MAX_CHARS:
            chunks.append((d['doc'], f"{d['title']}\n{d['body']}"))
            keys.append(f"{d['doc']}#0")
            continue

        units = parse_units(d['body'])
        if not units:
            for idx, p in enumerate(split_fixed(d['body'], MAX_CHARS)):
                chunks.append((d['doc'], f"{d['title']}\n{p}"))
                keys.append(f"{d['doc']}#{idx}")
            continue

        # 인접 unit을 MAX_CHARS 이내로 패킹하되, 표와 큰 경계는 보존
        packed = []  # list of (prefix, text)
        cur_texts, cur_len = [], 0
        cur_ch, cur_sec = '', ''

        def make_prefix(ch: str, sec: str) -> str:
            if not use_hierarchy_prefix:
                return d['title']
            parts = [d['title']]
            if ch and ch not in d['title']:
                parts.append(ch)
            if sec and sec not in parts[-1]:
                parts.append(sec)
            return ' > '.join(parts)

        def flush_pack():
            nonlocal cur_texts, cur_len
            if cur_texts:
                packed.append((make_prefix(cur_ch, cur_sec), '\n'.join(cur_texts)))
                cur_texts, cur_len = [], 0

        for u in units:
            utxt = u['text']
            # 표 unit은 가능하면 독립 청크, 넘치면 행 단위 + 헤더 반복
            if u['table_header']:
                flush_pack()
                sub = split_table_with_header(utxt, u['table_header'], MAX_CHARS) if repeat_table_header else split_fixed(utxt, MAX_CHARS)
                pref = make_prefix(u['chapter'], u['section'])
                for s in sub:
                    packed.append((pref, s))
                continue

            # 단일 unit이 MAX_CHARS 초과 시 줄/고정 분할
            if len(utxt) > MAX_CHARS:
                flush_pack()
                pref = make_prefix(u['chapter'], u['section'])
                for s in split_fixed(utxt, MAX_CHARS):
                    packed.append((pref, s))
                continue

            # 장이 바뀌면 계층 접두가 깨끗하게 유지되도록 플러시
            chapter_changed = use_hierarchy_prefix and cur_texts and u['chapter'] != cur_ch
            if chapter_changed or (cur_texts and cur_len + len(utxt) + 1 > MAX_CHARS):
                flush_pack()

            if not cur_texts:
                cur_ch, cur_sec = u['chapter'], u['section']
            cur_texts.append(utxt)
            cur_len += len(utxt) + 1

        flush_pack()

        for idx, (pref, txt) in enumerate(packed):
            chunks.append((d['doc'], f"{pref}\n{txt}"))
            keys.append(f"{d['doc']}#{idx}")
    return chunks, keys


def bigrams(text: str) -> list[str]:
    out = []
    for w in re.findall(r'\w+', text.lower()):
        out += [w] if len(w) <= 2 else [w[i:i + 2] for i in range(len(w) - 1)]
    return out


def rrf(*lists, k: int = 60) -> list[int]:
    sc = {}
    for L in lists:
        for r, idx in enumerate(L):
            sc[idx] = sc.get(idx, 0.0) + 1.0 / (k + r + 1)
    return sorted(sc, key=sc.get, reverse=True)


def cf_embed_batch(batch: list[str], tok: str) -> list[list[float]]:
    req = urllib.request.Request(
        f'https://api.cloudflare.com/client/v4/accounts/{CF_ACCOUNT}/ai/run/@cf/baai/bge-m3',
        data=json.dumps({'text': batch}).encode('utf-8'),
        headers={'Authorization': f'Bearer {tok}', 'Content-Type': 'application/json'},
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        return json.load(resp)['result']['data']


def embed_texts(texts: list[str], cache: dict, tok: str, label: str) -> np.ndarray:
    hashes = [hashlib.sha1(t.encode('utf-8')).hexdigest() for t in texts]
    todo_map = {}
    for h, t in zip(hashes, texts):
        if h not in cache and h not in todo_map:
            todo_map[h] = t
    todo_items = list(todo_map.items())
    if todo_items:
        t0 = time.perf_counter()
        print(f'[{label}] embedding {len(todo_items)} unique texts via Cloudflare Workers AI...', flush=True)
        for i in range(0, len(todo_items), 50):
            batch_items = todo_items[i:i + 50]
            vecs = cf_embed_batch([t for _, t in batch_items], tok)
            for (h, _), v in zip(batch_items, vecs):
                cache[h] = v
            if (i + len(batch_items)) % 250 == 0 or i + len(batch_items) == len(todo_items):
                print(f'  {i + len(batch_items)}/{len(todo_items)} ({time.perf_counter() - t0:.1f}s)', flush=True)
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        CACHE_PATH.write_text(json.dumps(cache), encoding='utf-8')
    E = np.array([cache[h] for h in hashes], dtype=np.float32)
    norms = np.linalg.norm(E, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    return E / norms


def measure_single_query_latency(qs: list[dict], tok: str, sample_n: int = 15) -> dict:
    lats = []
    for q in qs[:sample_n]:
        t0 = time.perf_counter()
        cf_embed_batch([q['q']], tok)
        lats.append((time.perf_counter() - t0) * 1000.0)
    lats_sorted = sorted(lats)
    return {
        'n': sample_n,
        'mean_ms': round(float(np.mean(lats)), 1),
        'p50_ms': round(float(np.percentile(lats_sorted, 50)), 1),
        'p95_ms': round(float(np.percentile(lats_sorted, 95)), 1),
        'min_ms': round(min(lats_sorted), 1),
        'max_ms': round(max(lats_sorted), 1),
    }


def eval_arm(name: str, chunks, keys, qs, Q, cache, tok, d2q_map=None):
    t0 = time.perf_counter()
    texts = [c for _, c in chunks]
    E = embed_texts(texts, cache, tok, name)
    if d2q_map:
        bm_texts = [c + '\n' + '\n'.join(d2q_map.get(k, [])) for (_, c), k in zip(chunks, keys)]
    else:
        bm_texts = texts
    bm = BM25Okapi([bigrams(t) for t in bm_texts])
    t_prep = time.perf_counter() - t0

    ranks_all, ranks_noleak, ranks_reg, ranks_table = [], [], [], []
    per_q = []
    t_q0 = time.perf_counter()
    for i, q in enumerate(qs):
        sims = E @ Q[i]
        dense = list(np.argsort(-sims)[:50])
        bm_scores = bm.get_scores(bigrams(q['q']))
        kw = list(np.argsort(-bm_scores)[:50])
        fused = rrf(dense, kw, k=60)
        seen, ranked_docs = set(), []
        for idx in fused:
            d = chunks[idx][0]
            if d not in seen:
                seen.add(d)
                ranked_docs.append(d)
        exp = set(q['exp'])
        rk = next((pos + 1 for pos, d in enumerate(ranked_docs) if d in exp), None)
        top_cos = float(sims[dense[0]])
        per_q.append({'qid': q['qid'], 'folder': q['folder'], 'leak': q['leak'], 'rank': rk, 'top_cos': round(top_cos, 4)})
        ranks_all.append(rk)
        if not q['leak']:
            ranks_noleak.append(rk)
        if q['folder'].startswith(('01_', '02_', '03_', '04_', '05_', '06_', '07_')):
            ranks_reg.append(rk)
        if any('credits-' in e or '11_교육과정' in e or '08_학사일정' in e for e in exp):
            ranks_table.append(rk)
    q_ms = (time.perf_counter() - t_q0) * 1000.0 / len(qs)

    def summarize(rks):
        n = len(rks)
        return {
            'n': n,
            'R@1': round(sum(1 for r in rks if r and r <= 1) / n, 4),
            'R@5': round(sum(1 for r in rks if r and r <= 5) / n, 4),
            'R@20': round(sum(1 for r in rks if r and r <= 20) / n, 4),
            'MRR@10': round(sum(1.0 / r for r in rks if r and r <= 10) / n, 4),
        }

    lengths = [len(t) for t in texts]
    res = {
        'chunks': len(chunks),
        'avg_len': round(float(np.mean(lengths)), 1),
        'max_len': int(max(lengths)),
        'prep_sec': round(t_prep, 1),
        'query_search_ms': round(q_ms, 2),
        'all': summarize(ranks_all),
        'no_leak': summarize(ranks_noleak),
        'regulations': summarize(ranks_reg),
        'table_heavy': summarize(ranks_table),
        'missed_top5': [p['qid'] for p in per_q if not p['rank'] or p['rank'] > 5],
        'per_query': per_q,
    }
    print(f"==> {name:24s} chunks={res['chunks']:4d} | all R@1={res['all']['R@1']:.3f} R@5={res['all']['R@5']:.3f} R@20={res['all']['R@20']:.3f} MRR={res['all']['MRR@10']:.3f} | no_leak R@5={res['no_leak']['R@5']:.3f} | reg R@5={res['regulations']['R@5']:.3f} | tbl R@5={res['table_heavy']['R@5']:.3f}", flush=True)
    return res


def main():
    tok = get_cf_token()
    cache = json.loads(CACHE_PATH.read_text(encoding='utf-8')) if CACHE_PATH.exists() else {}
    docs = load_docs()
    qs = json.loads(QUESTIONS_PATH.read_text(encoding='utf-8'))
    d2q = json.loads(D2Q_PATH.read_text(encoding='utf-8'))
    print(f'Loaded {len(docs)} docs, {len(qs)} questions, {len(d2q)} d2q entries, cache={len(cache)}', flush=True)

    lat = measure_single_query_latency(qs, tok, sample_n=15)
    print('Workers AI bge-m3 single-query latency:', lat, flush=True)

    Q = embed_texts([q['q'] for q in qs], cache, tok, 'questions')

    arms = [
        ('baseline_1000', chunk_baseline(docs), None),
        ('baseline_1000_d2q', chunk_baseline(docs), d2q),
        ('article_boundary', chunk_structured(docs, repeat_table_header=False, use_hierarchy_prefix=False), None),
        ('table_header', chunk_structured(docs, repeat_table_header=True, use_hierarchy_prefix=False), None),
        ('hierarchy_prefix', chunk_structured(docs, repeat_table_header=True, use_hierarchy_prefix=True), None),
    ]

    results = {'workers_ai_latency': lat, 'arms': {}}
    for name, (chunks, keys), d2q_map in arms:
        results['arms'][name] = eval_arm(name, chunks, keys, qs, Q, cache, tok, d2q_map)

    OUT_PATH.write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'Saved results to {OUT_PATH}', flush=True)


if __name__ == '__main__':
    main()
