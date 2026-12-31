"""문서 1개당 학생 질문 1개 만들기 (문서를 잘 찾는지 재는 용도, doc_search_eval.py가 쓴다).

문서 여러 개를 한 번에 묶어 물어 호출 수를 줄인다. 이미 만든 질문은 건너뛰므로 끊겨도 이어서 돌리면 된다.
사용 토큰을 응답에서 읽어 누적하고, --max-calls를 넘으면 멈춘다.

실행: python etl/smu-cheonan/bench/doc_questions_gen.py [--max-calls 60]
"""
import argparse
import json
import os
import pathlib
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
from extract_ontology_llm import with_retry  # noqa: E402
from graph_bench import load_docs  # noqa: E402

OUT = HERE / 'doc-questions.json'
BODY_CHARS = 1800

PROMPT = """상명대 천안캠퍼스 학생이 학사 챗봇에 실제로 칠 법한 질문을 문서마다 정확히 1개씩 만드세요.

규칙:
- 짧은 단발 질문. 8~25자 정도, 길어도 35자. 인사·배경 설명 금지.
- 학생 말투로. 예: "휴학 몇 학기까지 돼?", "재수강하면 최고 학점 뭐야", "간호 25학번 1학년 전공 뭐 들어?", "소프트웨어 졸업시험 언제 신청해?"
- 말투를 섞으세요(반말, ~요, 물음표 없는 말). 문서 제목을 그대로 베끼지 마세요.
- 답이 그 문서 본문에 실제로 있어야 합니다.
- 특정 학과·학번·학기 문서면 질문만 보고 그 문서를 고를 수 있게 학과·학번·학기를 짧게 넣으세요. 학과명은 학생처럼 '학과/전공'을 떼도 됩니다.
- 학생이 실제로 필요한 것(되는지, 몇 학점, 언제까지, 뭘 내야, 어디에 신청, 뭐 들어야)을 물으세요. 영어 명칭·용어 정의·규정 목적·조항 번호처럼 시험 문제 같은 질문은 금지.
- 교육과정 문서(학년·학기별 과목표)는 "소프트웨어 24학번 2학년 1학기 전공 뭐 있어?"처럼 물으세요.
- 과목 설명 문서는 "운영체제 무슨 수업이야?"처럼 과목 하나를 골라 물으세요.
- 타 학과 전공인정 교과목 문서는 "소프트웨어 타과 과목 중에 전공 인정되는 거 뭐야?"처럼 물으세요.
- 학수번호·문서번호·파일명은 쓰지 마세요.
- 학생이 물을 만한 내용이 없는 문서면 q를 빈 문자열로 두세요.

아래 형식의 JSON 배열만 출력하세요:
[{"n": 문서번호, "q": "질문", "evidence": "답이 되는 본문 구절(60자 이내)"}]"""


def ask(key: str, model: str, batch: list[dict]) -> tuple[list[dict], dict]:
    docs = '\n\n'.join(
        f'<doc n="{i}" dept="{d["dept"]}" years="{d["years"]}">\n제목: {d["title"]}\n{d["body"][:BODY_CHARS]}\n</doc>'
        for i, d in enumerate(batch, 1))
    req = urllib.request.Request(
        f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',
        data=json.dumps({
            'system_instruction': {'parts': [{'text': PROMPT}]},
            'contents': [{'role': 'user', 'parts': [{'text': docs}]}],
            'generationConfig': {'temperature': 0.8, 'maxOutputTokens': 16000, 'responseMimeType': 'application/json'},
        }).encode(),
        headers={'Content-Type': 'application/json', 'x-goog-api-key': key})
    with urllib.request.urlopen(req, timeout=180) as r:
        j = json.load(r)
    return json.loads(j['candidates'][0]['content']['parts'][-1]['text']), j.get('usageMetadata', {})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--model', default='gemini-3.5-flash-lite')
    ap.add_argument('--batch', type=int, default=20)
    ap.add_argument('--max-calls', type=int, default=60)
    args = ap.parse_args()
    key = os.environ['GEMINI_API_KEY']

    done = {x['doc']: x for x in json.loads(OUT.read_text(encoding='utf-8'))} if OUT.exists() else {}
    todo = [d for d in load_docs() if d['doc'] not in done]
    tok_in = tok_out = 0
    batches = [todo[i:i + args.batch] for i in range(0, len(todo), args.batch)][:args.max_calls]
    with ThreadPoolExecutor(6) as ex:
        futs = {ex.submit(with_retry, lambda b=b: ask(key, args.model, b)): b for b in batches}
        for fut in as_completed(futs):
            batch = futs[fut]
            try:
                items, u = fut.result()
            except Exception as exc:  # 이 묶음은 다음 실행에서 다시 한다
                print(f'  실패: {batch[0]["doc"]} {type(exc).__name__}', flush=True)
                continue
            tok_in += u.get('promptTokenCount', 0)
            tok_out += u.get('candidatesTokenCount', 0) + u.get('thoughtsTokenCount', 0)
            for it in items:
                n = it.get('n')
                if isinstance(n, int) and 1 <= n <= len(batch):
                    d = batch[n - 1]
                    done[d['doc']] = {'doc': d['doc'], 'q': str(it.get('q', '')).strip(), 'evidence': str(it.get('evidence', '')).strip()}
            OUT.write_text(json.dumps([done[k] for k in sorted(done)], ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'{len(done)}개 · 입력 {tok_in:,} · 출력 {tok_out:,} 토큰', flush=True)


if __name__ == '__main__':
    main()
