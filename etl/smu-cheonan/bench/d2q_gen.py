"""doc2query: generate student-style questions per chunk (folders 02-10) via OpenRouter.

usage: python d2q_gen.py <rules-docs> <env-file-with-OPENROUTER_API_KEY> <out.json> [model] [n]
Chunking matches keyword_bench.py (1000 chars, short docs whole). Key is read from the env file, never printed.

d2q-questions.json (2026-12-01) was NOT made with this script: the OpenRouter account had no credit (402),
so Claude agents wrote the questions with the same prompt. This script is kept for the upload pipeline.
"""
import json, re, sys, pathlib, urllib.request, concurrent.futures as cf

ROOT, ENV, OUT = pathlib.Path(sys.argv[1]), sys.argv[2], pathlib.Path(sys.argv[3])
MODEL = sys.argv[4] if len(sys.argv) > 4 else 'anthropic/claude-haiku-5.5'
N = int(sys.argv[5]) if len(sys.argv) > 5 else 10
FOLDERS = ('02', '03', '04', '05', '06', '07', '08', '09', '10')

key = next(m.group(1) for l in open(ENV, encoding='utf-8')
           if (m := re.match(r'\s*OPENROUTER_API_KEY\s*=\s*["\']?([^"\'\s#]+)', l)))

PROMPT = """다음은 상명대학교 천안캠퍼스 학사 자료의 일부입니다.
제목: {title}

{body}

이 내용으로 답할 수 있는 질문을 학생이 챗봇에 칠 법한 말투로 {n}개 쓰세요.
- 문서에 쓰인 용어 대신 학생이 평소 쓰는 말(예: 자퇴→학교 그만두기, 무선인터넷→와이파이)도 섞으세요.
- 반말·존댓말, 짧은 질문과 상황 설명형을 섞으세요.
- 한 줄에 질문 하나, 번호나 다른 말 없이 질문만 쓰세요."""

chunks = []
for f in sorted(ROOT.glob('*/*.md')):
    if f.parent.name[:2] not in FOLDERS:
        continue
    t = f.read_text(encoding='utf-8').replace(chr(0), '')
    m = re.match(r'^---\n(.*?)\n---\n', t, re.S)
    title = re.search(r'title: "(.*)"', m.group(1)).group(1) if m else f.stem
    body = (t[m.end():] if m else t).strip()
    parts = [body] if len(body) <= 1000 else [body[i:i + 1000] for i in range(0, len(body), 1000)]
    chunks += [(f'{f.parent.name}/{f.name}#{i}', title, p) for i, p in enumerate(parts)]

done = json.loads(OUT.read_text(encoding='utf-8')) if OUT.exists() else {}
todo = [c for c in chunks if c[0] not in done]
print(len(chunks), 'chunks,', len(todo), 'to generate with', MODEL, flush=True)

def gen(c):
    req = urllib.request.Request('https://openrouter.ai/api/v1/chat/completions', method='POST',
        headers={'Authorization': f'Bearer {key}', 'Content-Type': 'application/json'},
        data=json.dumps({'model': MODEL, 'temperature': 0.7, 'max_tokens': 800, 'usage': {'include': True},
                         'messages': [{'role': 'user', 'content': PROMPT.format(title=c[1], body=c[2], n=N)}]}).encode())
    r = json.load(urllib.request.urlopen(req, timeout=120))
    qs = [re.sub(r'^\s*(\d+[.)]|[-*•])\s*', '', l).strip() for l in r['choices'][0]['message']['content'].splitlines()]
    return c[0], [q for q in qs if q][:N], (r.get('usage') or {}).get('cost', 0)

cost = 0.0
with cf.ThreadPoolExecutor(6) as ex:
    for i, fut in enumerate(cf.as_completed([ex.submit(gen, c) for c in todo]), 1):
        try:
            k, qs, c = fut.result()
            done[k] = qs; cost += c or 0
        except Exception as e:  # keep going; rerun fills gaps
            print('fail:', type(e).__name__, str(e)[:120], flush=True)
        if i % 25 == 0:
            OUT.write_text(json.dumps(done, ensure_ascii=False, indent=1), encoding='utf-8')
            print(i, 'done, cost so far $%.4f' % cost, flush=True)
OUT.write_text(json.dumps(done, ensure_ascii=False, indent=1), encoding='utf-8')
print('total', len(done), 'chunks, this run cost $%.4f' % cost)
