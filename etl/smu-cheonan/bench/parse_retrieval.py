"""파서 비교의 검색 쪽(ADR 0037 결정 1): 규정 PDF 6개만 현행 vs Docling 글로 바꿔 끼우고 같은 검색(결정 7)으로 잰다.

검색: bge-m3(Cloudflare Workers AI) + 글자 2개 BM25, RRF k=60. 청크는 keyword_bench와 같은 1000자 + 제목 접두.
6개 PDF에서 나온 md(학번별로 나눈 것 포함)는 빼고, PDF 하나를 문서 하나로 넣는다(두 쪽 같은 조건).
정답이 그 md면 PDF 문서로 바꿔 채점한다.

Experiment only. Not used by the app.
  CF_ACCOUNT=... CF_TOKEN=... python parse_retrieval.py   (토큰 없으면 wrangler 로그인 토큰을 읽는다)
"""
import hashlib, json, os, pathlib, re, urllib.request
import numpy as np
from rank_bm25 import BM25Okapi

HERE = pathlib.Path(__file__).parent
ROOT = HERE.parents[2] / 'data/smu-cheonan/rules-docs'
PARSED = HERE / 'parse-out'
CACHE = HERE / 'parse-out/emb-cache.json'  # 청크 글 해시 → 벡터 (git 제외)
SRC = {  # PDF 이름 → 이 PDF에서 나온 md 이름 패턴
    'cheonan-guidebook-1': r'01_학칙규정/cheonan-guidebook-첨부1(-학번\d)?\.md',
    'cheonan-guidebook-2': r'01_학칙규정/cheonan-guidebook-첨부2(-학번\d)?\.md',
    'policyGuide-1': r'01_학칙규정/policyGuide-첨부1(-학번\d)?\.md',
    'credits-1': r'05_졸업/credits-첨부1\.md', 'credits-4': r'05_졸업/credits-첨부4\.md', 'credits-9': r'05_졸업/credits-첨부9\.md',
}
ACC = os.environ.get('CF_ACCOUNT', 'afdce6720b364263bb4ec523f8eed280')


def token():
    if t := os.environ.get('CF_TOKEN'):
        return t
    cfg = pathlib.Path(os.environ['APPDATA']) / 'xdg.config/.wrangler/config/default.toml'
    return re.search(r'oauth_token = "(.+)"', cfg.read_text()).group(1)


def tidy(text):  # 두 쪽 같게: 표 구분선 줄 빼고, 칸 채움 공백 줄임
    lines = [l for l in text.splitlines() if not re.fullmatch(r'\|?[\s|:-]+\|?', l)]
    return re.sub(r'[ \t]{2,}', ' ', '\n'.join(lines)).strip()


def source_of(doc):
    return next((f'SRC/{k}' for k, p in SRC.items() if re.fullmatch(p, doc)), doc)


def corpus(arm):
    chunks = []
    def add(doc, title, body):
        parts = [body] if len(body) <= 1000 else [body[i:i + 1000] for i in range(0, len(body), 1000)]
        chunks.extend((doc, f'{title}\n{p}') for p in parts)
    for f in sorted(ROOT.glob('*/*.md')):
        doc = f'{f.parent.name}/{f.name}'
        if source_of(doc) != doc:
            continue
        t = f.read_text(encoding='utf-8').replace(chr(0), '')
        m = re.match(r'^---\n(.*?)\n---\n', t, re.S)
        title = re.search(r'title: "(.*)"', m.group(1)).group(1) if m else f.stem
        add(doc, title, (t[m.end():] if m else t).strip())
    for k in SRC:
        add(f'SRC/{k}', k, tidy((PARSED / f'{k}.{arm}.md').read_text(encoding='utf-8')))
    return chunks


def embed(texts, cache, tok):
    todo = [t for t in dict.fromkeys(texts) if hashlib.sha1(t.encode()).hexdigest() not in cache]
    for i in range(0, len(todo), 50):
        batch = todo[i:i + 50]
        req = urllib.request.Request(f'https://api.cloudflare.com/client/v4/accounts/{ACC}/ai/run/@cf/baai/bge-m3',
                                     json.dumps({'text': batch}).encode(), {'Authorization': f'Bearer {tok}', 'Content-Type': 'application/json'})
        data = json.load(urllib.request.urlopen(req, timeout=120))['result']['data']
        for t, v in zip(batch, data):
            cache[hashlib.sha1(t.encode()).hexdigest()] = v
        print(f'  embedded {i + len(batch)}/{len(todo)}', flush=True)
    E = np.array([cache[hashlib.sha1(t.encode()).hexdigest()] for t in texts], dtype=np.float32)
    return E / np.linalg.norm(E, axis=1, keepdims=True)


def bigrams(text):  # keyword_bench와 같다
    out = []
    for w in re.findall(r'\w+', text.lower()):
        out += [w] if len(w) <= 2 else [w[i:i + 2] for i in range(len(w) - 1)]
    return out


def rrf(*lists, k=60):
    sc = {}
    for L in lists:
        for r, i in enumerate(L):
            sc[i] = sc.get(i, 0) + 1 / (k + r + 1)
    return sorted(sc, key=sc.get, reverse=True)


def score(ranked_docs, exp):
    return next((i + 1 for i, d in enumerate(ranked_docs) if d in exp), None)


def summ(ranks):
    n = len(ranks)
    s = {f'R@{k}': round(sum(1 for r in ranks if r and r <= k) / n, 3) for k in (5, 20)}
    s['MRR@10'] = round(sum(1 / r for r in ranks if r and r <= 10) / n, 3)
    return s | {'n': n}


def main():
    tok = token()
    cache = json.loads(CACHE.read_text()) if CACHE.exists() else {}
    qs = json.loads((HERE / 'questions.json').read_text(encoding='utf-8'))
    Q = embed([q['q'] for q in qs], cache, tok)
    out = {}
    for arm in ('pypdf', 'docling'):
        chunks = corpus(arm)
        E = embed([c for _, c in chunks], cache, tok)
        CACHE.write_text(json.dumps(cache))
        bm = BM25Okapi([bigrams(c) for _, c in chunks])
        rows = []
        for i, q in enumerate(qs):
            dense = list(np.argsort(-(E @ Q[i]))[:300])
            kw = list(np.argsort(-bm.get_scores(bigrams(q['q'])))[:300])
            seen, docs = set(), []
            for j in rrf(dense, kw):
                if chunks[j][0] not in seen:
                    seen.add(chunks[j][0]); docs.append(chunks[j][0])
            exp = {source_of(d) for d in q['exp']}
            rows.append({'qid': q['qid'], 'touches': any(e.startswith('SRC/') for e in exp), 'rank': score(docs, exp)})
        out[arm] = {'chunks': len(chunks), 'all': summ([r['rank'] for r in rows]),
                    'touches_6pdf': summ([r['rank'] for r in rows if r['touches']]), 'per_query': rows}
        print(arm, out[arm]['chunks'], 'chunks', out[arm]['all'], '6pdf', out[arm]['touches_6pdf'])
    (HERE / 'parse-retrieval-result.json').write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')


if __name__ == '__main__':
    main()
