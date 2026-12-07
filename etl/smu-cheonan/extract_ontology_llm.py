"""C안 오프라인 인덱싱 추출기: 고정 온톨로지 프레임(JSON) 안에서 Gemini 하위 모델이 문서의 개념·규정 관계를 자동 추출한다.

설계 원리 (ADR 0046 C안):
  - 사람은 '틀(스키마: concepts, related_regulations, years_hint, summary)'만 고정한다.
  - 그 안의 의미 분류·개념 추출·관계 연결은 Gemini 하위 모델(gemini-3.5-flash-lite)이 수행한다.
  - 문서 본문 SHA-256 해시로 로컬 캐시(.harness/ontology-llm-cache.json)에 저장하므로,
    최초 1회(또는 내용이 바뀐 문서만) 호출하고 실시간 질문 시 추가 비용·지연은 0원·0ms다.

실행:
  set GEMINI_API_KEY=...
  python etl/smu-cheonan/extract_ontology_llm.py [--limit 50] [--model gemini-3.5-flash-lite]
"""
import argparse, hashlib, json, os, pathlib, re, time, urllib.request

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[1]
DOCS_ROOT = REPO / 'data/smu-cheonan/rules-docs'
CACHE_PATH = REPO / '.harness/ontology-llm-cache.json'

FRAME_SYSTEM_PROMPT = """당신은 대학 학사 문서 온톨로지 정리기입니다.
주어진 문서를 읽고 반드시 아래 JSON 틀만 반환하세요(다른 설명 금지):
{
  "concepts": ["핵심 학사 주제 1~5개 (짧은 한국어 명사, 예: 재수강, 휴학, 다전공, 졸업인증, 장학금, 현장실습, 교환학생)"],
  "related_regulations": ["본문에서 언급·참조하는 다른 규정·안내 이름 (없으면 빈 배열)"],
  "years_hint": "전체 또는 적용 학번 범위 (예: 2023~, 2026, ~2022)",
  "summary": "문서 핵심 내용 1문장 요약 (60자 이내)"
}"""


def call_gemini(api_key: str, model: str, title: str, category: str, body: str) -> dict:
    url = f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}'
    snippet = body[:3500]
    payload = {
        'system_instruction': {'parts': [{'text': FRAME_SYSTEM_PROMPT}]},
        'contents': [{'role': 'user', 'parts': [{'text': f'분류: {category}\n제목: {title}\n본문:\n{snippet}'}]}],
        'generationConfig': {
            'temperature': 0.1,
            'maxOutputTokens': 300,
            'responseMimeType': 'application/json',
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode('utf-8'),
        headers={'Content-Type': 'application/json'},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.load(resp)
    text = data['candidates'][0]['content']['parts'][0]['text'].strip()
    parsed = json.loads(text)
    return {
        'concepts': [str(c).strip()[:24] for c in parsed.get('concepts', []) if str(c).strip()][:5],
        'related_regulations': [str(r).strip()[:40] for r in parsed.get('related_regulations', []) if str(r).strip()][:5],
        'years_hint': str(parsed.get('years_hint', '전체')).strip()[:20] or '전체',
        'summary': str(parsed.get('summary', '')).strip()[:100],
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--model', default=os.environ.get('GEMINI_INDEX_MODEL', 'gemini-3.5-flash-lite'))
    ap.add_argument('--limit', type=int, default=0, help='테스트용 최대 호출 문서 수 (0=전체 변경분)')
    ap.add_argument('--delay', type=float, default=0.35, help='무료/저가 티어 분당 호출 한도 완화 대기(초)')
    args = ap.parse_args()

    api_key = os.environ.get('GEMINI_API_KEY')
    if not api_key:
        raise RuntimeError('GEMINI_API_KEY 환경변수가 필요합니다.')

    cache = json.loads(CACHE_PATH.read_text(encoding='utf-8')) if CACHE_PATH.exists() else {}
    done, skipped, failed = 0, 0, 0
    t0 = time.perf_counter()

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
        category = f.parent.name
        body = (raw[m.end():] if m else raw).strip()
        h = hashlib.sha256((title + '\n' + body).encode('utf-8')).hexdigest()

        if h in cache:
            skipped += 1
            continue
        if args.limit and done >= args.limit:
            break

        try:
            cache[h] = call_gemini(api_key, args.model, title, category, body)
            done += 1
            if done % 20 == 0:
                CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
                CACHE_PATH.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding='utf-8')
                print(f'  extracted {done} (skipped={skipped}, failed={failed}, {time.perf_counter() - t0:.1f}s)', flush=True)
            time.sleep(args.delay)
        except Exception as exc:
            failed += 1
            print(f'  [warn] {category}/{f.name}: {exc}', flush=True)
            time.sleep(1.0)

    CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    CACHE_PATH.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'[done] extracted={done}, skipped={skipped}, failed={failed}, total_cache={len(cache)} in {time.perf_counter() - t0:.1f}s', flush=True)


if __name__ == '__main__':
    main()
