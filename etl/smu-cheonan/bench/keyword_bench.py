"""Korean keyword-retrieval benchmark: 629 docs, 1000-char chunks (title prefixed), doc-level recall@k / MRR@10.

Experiment only (ADR 0036). Not used by the app.
  docker run -d --name p12bench -e POSTGRES_PASSWORD=bench -p 55432:5432 groonga/pgroonga:latest-debian-17
  pip install kiwipiepy rank_bm25 "psycopg[binary]"
  python keyword_bench.py ../../../data/smu-cheonan/rules-docs questions.json result-full.json [d2q-questions.json]
"""
import json, re, sys, pathlib, time
import psycopg
from kiwipiepy import Kiwi
from rank_bm25 import BM25Okapi

ROOT = pathlib.Path(sys.argv[1]); QFILE = sys.argv[2]; OUT = sys.argv[3]
D2Q = json.loads(pathlib.Path(sys.argv[4]).read_text(encoding='utf-8')) if len(sys.argv) > 4 else {}  # doc2query {doc#part: [questions]}
KS = (1, 5, 20, 50)
kiwi = Kiwi()
KEEP = ('NN', 'NP', 'NR', 'VV', 'VA', 'XR', 'SL', 'SN', 'SH', 'MM')

def kw(text):  # content morphemes only (drop particles, endings, suffixes, punctuation)
    return [t.form for t in kiwi.tokenize(text) if t.tag.startswith(KEEP)]

# --- corpus
chunks = []  # (doc, text)
keys = []
for f in sorted(ROOT.glob('*/*.md')):
    t = f.read_text(encoding='utf-8').replace(chr(0), '')  # some converted docs contain NUL
    m = re.match(r'^---\n(.*?)\n---\n', t, re.S)
    title = re.search(r'title: "(.*)"', m.group(1)).group(1) if m else f.stem
    body = (t[m.end():] if m else t).strip()
    doc = f'{f.parent.name}/{f.name}'
    parts = [body] if len(body) <= 1000 else [body[i:i + 1000] for i in range(0, len(body), 1000)]
    chunks += [(doc, f'{title}\n{p}') for p in parts]
    keys += [f'{doc}#{i}' for i in range(len(parts))]  # matches d2q keys
qs =json.loads(pathlib.Path(QFILE).read_text(encoding='utf-8'))
print(len({d for d, _ in chunks}), 'docs', len(chunks), 'chunks', len(qs), 'questions')

toks = [kw(c) for _, c in chunks]

# --- postgres
con = psycopg.connect('host=localhost port=55432 user=postgres password=bench dbname=postgres', autocommit=True)
cur = con.cursor()
cur.execute('create extension if not exists pgroonga; create extension if not exists pg_trgm;'
            'drop table if exists c; create table c(id int primary key, doc text, content text, kt text, kv tsvector)')
with cur.copy('copy c(id, doc, content, kt) from stdin') as cp:
    for i, ((d, c), tk) in enumerate(zip(chunks, toks)):
        cp.write_row((i, d, c, ' '.join(tk)))
cur.execute("update c set kv = to_tsvector('simple', kt);"
            "create index c_pgr on c using pgroonga (content);"
            "create index c_pgr_kt on c using pgroonga (kt);"
            "create index c_kv on c using gin (kv);"
            "create index c_trgm on c using gist (content gist_trgm_ops);")

def sql_rank(sql, params):
    cur.execute(sql, params)
    return [r[0] for r in cur.fetchall()]

def docs_from_chunks(ids):
    seen, out = set(), []
    for i in ids:
        d = chunks[i][0]
        if d not in seen:
            seen.add(d); out.append(d)
    return out

N = 300  # chunk candidates fetched per query (enough for doc top-50)
def orq(words): return ' OR '.join(w.replace('"', '') for w in words) or '""'

bm25 = BM25Okapi(toks)
methods = {
    'trgm_word_similarity': lambda q: sql_rank('select id from c order by word_similarity(%s, content) desc limit %s', (q, N)),
    'trgm_kiwi_query': lambda q: sql_rank('select id from c order by word_similarity(%s, content) desc limit %s', (' '.join(kw(q)) or q, N)),
    'pgroonga_bigram_AND': lambda q: sql_rank('select id from c where content &@~ %s order by pgroonga_score(tableoid, ctid) desc limit %s', (q, N)),
    'pgroonga_bigram_OR': lambda q: sql_rank('select id from c where content &@~ %s order by pgroonga_score(tableoid, ctid) desc limit %s', (orq(q.split()), N)),
    'pgroonga_kiwi_query_OR': lambda q: sql_rank('select id from c where content &@~ %s order by pgroonga_score(tableoid, ctid) desc limit %s', (orq(kw(q)), N)),
    'pgroonga_on_kiwi_tokens_OR': lambda q: sql_rank('select id from c where kt &@~ %s order by pgroonga_score(tableoid, ctid) desc limit %s', (orq(kw(q)), N)),
    'kiwi_tsvector_ts_rank_cd': lambda q: sql_rank("select id from c where kv @@ to_tsquery('simple', %s) order by ts_rank_cd(kv, to_tsquery('simple', %s)) desc limit %s",
                                                    (' | '.join(re.sub(r"[^\w]", '', w) for w in kw(q) if re.sub(r"[^\w]", '', w)) or 'x', ) * 2 + (N,)),
    'kiwi_bm25': lambda q: sorted(range(len(chunks)), key=bm25.get_scores(kw(q)).__getitem__, reverse=True)[:N],
}

def bigrams(text):  # no analyzer: per-word char bigrams (short words kept whole)
    out = []
    for w in re.findall(r'\w+', text.lower()):
        out += [w] if len(w) <= 2 else [w[i:i + 2] for i in range(len(w) - 1)]
    return out
bm25_bi = BM25Okapi([bigrams(c) for _, c in chunks])
methods['bigram_bm25'] = lambda q: sorted(range(len(chunks)), key=bm25_bi.get_scores(bigrams(q)).__getitem__, reverse=True)[:N]

def rrf(*lists, k=60):
    sc = {}
    for L in lists:
        for r, i in enumerate(L):
            sc[i] = sc.get(i, 0) + 1 / (k + r + 1)
    return sorted(sc, key=sc.get, reverse=True)[:N]

if D2Q:  # doc2query: append expected questions to chunk text for BM25 (Nogueira et al. 2019)
    exp = [c + '\n' + '\n'.join(D2Q.get(k, [])) for (_, c), k in zip(chunks, keys)]
    print('d2q chunks', sum(k in D2Q for k in keys))
    bm25_bi_d = BM25Okapi([bigrams(t) for t in exp]); bm25_ki_d = BM25Okapi([kw(t) for t in exp])
    methods['bigram_bm25_d2q'] = lambda q: sorted(range(len(chunks)), key=bm25_bi_d.get_scores(bigrams(q)).__getitem__, reverse=True)[:N]
    methods['kiwi_bm25_d2q'] = lambda q: sorted(range(len(chunks)), key=bm25_ki_d.get_scores(kw(q)).__getitem__, reverse=True)[:N]
    # separate index of expected questions only, fused with the original by RRF (unexpanded chunks keep their own ranks)
    dq_ids = [i for i, k in enumerate(keys) if k in D2Q]
    bm25_dq = BM25Okapi([bigrams('\n'.join(D2Q[keys[i]])) for i in dq_ids])
    def dq_rank(q):
        s = bm25_dq.get_scores(bigrams(q))
        return [dq_ids[j] for j in sorted(range(len(dq_ids)), key=s.__getitem__, reverse=True)]
    methods['bigram_bm25_rrf_d2q_index'] = lambda q: rrf(methods['bigram_bm25'](q), dq_rank(q))

methods['rrf_kiwi_bm25+trgm'] = lambda q: rrf(methods['kiwi_bm25'](q), methods['trgm_word_similarity'](q))

res = {}; ms = {}
for name, fn in methods.items():
    per = []; t0 = time.perf_counter()
    for qq in qs:
        ranked = docs_from_chunks(fn(qq['q']))
        rk = next((i + 1 for i, d in enumerate(ranked) if d in qq['exp']), None)
        per.append({'qid': qq['qid'], 'style': qq['style'], 'folder': qq['folder'], 'rank': rk})
    res[name] = per; ms[name] = round((time.perf_counter() - t0) * 1000 / len(qs), 1)

def summ(rows):
    n = len(rows)
    s = {f'R@{k}': round(sum(1 for r in rows if r['rank'] and r['rank'] <= k) / n, 3) for k in KS}
    s['MRR@10'] = round(sum(1 / r['rank'] for r in rows if r['rank'] and r['rank'] <= 10) / n, 3)
    return s

report = {}
for name, rows in res.items():
    report[name] = {'all': summ(rows), 'ms_per_query': ms[name],
                    'by_style': {st: summ([r for r in rows if r['style'] == st]) for st in sorted({r['style'] for r in rows})},
                    'missed@50': [r['qid'] for r in rows if not r['rank'] or r['rank'] > 50]}
pathlib.Path(OUT).write_text(json.dumps({'report': report, 'per_query': res}, ensure_ascii=False, indent=1), encoding='utf-8')
for name, r in report.items():
    print(f"{name:28s} {r['all']}  missed@50={len(r['missed@50'])} {r['ms_per_query']}ms")
