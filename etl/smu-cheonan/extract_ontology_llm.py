"""C안 오프라인 인덱싱 추출기: 고정 온톨로지 프레임(JSON) 안에서 Gemini 하위 모델이 문서의 개념·규정 관계를 자동 추출한다.

설계 원리 (ADR 0046 C안):
  - 사람은 '틀(스키마: concepts, related_regulations, years_hint, summary)'만 고정한다.
  - 그 안의 의미 분류·개념 추출·관계 연결은 Gemini 하위 모델(gemini-3.5-flash-lite)이 수행한다.
  - 결과는 문서 본문 SHA-256 해시로 저장한다. 로컬은 .harness/ontology-llm-cache.json, 매번 새 컴퓨터에서 도는
    자동 수집은 DB의 문서 노드(ingest_chatbot.py가 meta.llm에 저장)에서 먼저 읽어 온다.
    최초 1회(또는 내용이 바뀐 문서만) 호출하고 실시간 질문 시 추가 비용·지연은 0원·0ms다.

실행:
  set GEMINI_API_KEY=...
  set DATABASE_URL=...   (있으면 전에 뽑은 결과를 이어 쓴다)
  python etl/smu-cheonan/extract_ontology_llm.py [--limit 300] [--model gemini-3.5-flash-lite]
"""
import argparse
import hashlib
import json
import os
import pathlib
import re
import time
import urllib.error
import urllib.request

from ontology_entities import chat_body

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


def clean(parsed: dict) -> dict:
    return {
        'concepts': [str(c).strip()[:24] for c in parsed.get('concepts', []) if str(c).strip()][:5],
        'related_regulations': [str(r).strip()[:40] for r in parsed.get('related_regulations', []) if str(r).strip()][:5],
        'years_hint': str(parsed.get('years_hint', '전체')).strip()[:20] or '전체',
        'summary': str(parsed.get('summary', '')).strip()[:100],
    }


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
    return clean(json.loads(text))


RETRY_WAITS = (5, 15, 30, 60)  # 분당 한도는 1분이면 풀린다


def quota_hint(exc: Exception) -> str:
    """429가 어떤 한도(분당·하루) 때문인지 Google 응답에서 읽는다. 응답에 없으면 빈 문자열."""
    if not isinstance(exc, urllib.error.HTTPError):
        return ''
    return ' '.join(re.findall(r'"(?:quotaId|quotaValue|retryDelay)":\s*"[^"]*"', exc.read().decode('utf-8', 'replace')))


class DailyLimit(Exception):
    pass


def with_retry(call, sleep=time.sleep):
    for wait in (*RETRY_WAITS, None):
        try:
            return call()
        except Exception as exc:
            hint = quota_hint(exc)
            print(f'  [retry] {exc} {hint}', flush=True)
            if 'PerDay' in hint:  # 하루 한도는 태평양 시간 자정에 풀린다. 기다려도 소용없다
                raise DailyLimit from exc
            if wait is None:
                raise
            sleep(wait)


def load_saved(dsn: str) -> dict:
    import psycopg
    with psycopg.connect(dsn) as con:
        return dict(con.execute("""
            select n.id, n.meta->'llm' from public.chatbot_graph_nodes n join public.chatbot_documents d on d.id = n.doc_id
            where n.id = 'doc:' || d.doc_key and n.meta ? 'llm'""").fetchall())


def saved_info(saved: dict, doc_key: str, h: str):
    """그 문서 자신이 저장한 결과만 쓴다. 학과 담당자도 자기 문서의 칸은 고칠 수 있어, 형식이 틀리면 버리고 새로 뽑는다."""
    row = saved.get(f'doc:{doc_key}')
    if not isinstance(row, dict) or row.get('hash') != h or not isinstance(row.get('info'), dict):
        return None
    lists = [row['info'].get(k, []) for k in ('concepts', 'related_regulations')]
    return clean(row['info']) if all(isinstance(x, list) for x in lists) else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--model', default=os.environ.get('GEMINI_INDEX_MODEL', 'gemini-3.5-flash-lite'))
    ap.add_argument('--limit', type=int, default=300, help='한 번에 새로 묻는 문서 수. 무료 한도 하루 500건(2026-12-28 응답으로 확인)을 학생용 챗봇과 나눠 쓴다')
    ap.add_argument('--delay', type=float, default=4.0, help='호출 사이 대기(초). 실측 한도 분당 약 20건을 챗봇 답변과 나눠 쓴다(같은 키)')
    args = ap.parse_args()

    api_key = os.environ.get('GEMINI_API_KEY')
    if not api_key:
        raise RuntimeError('GEMINI_API_KEY 환경변수가 필요합니다.')

    cache = json.loads(CACHE_PATH.read_text(encoding='utf-8')) if CACHE_PATH.exists() else {}
    saved = load_saved(os.environ['DATABASE_URL']) if os.environ.get('DATABASE_URL') else {}
    done, skipped, failed, streak, left, stop = 0, 0, 0, 0, 0, False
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
        body = chat_body(f'{category}/{f.name}', (raw[m.end():] if m else raw).strip())
        # 내용이 같은 다른 문서와 결과를 나눠 쓰지 않게 문서 이름을 함께 넣는다(ingest_chatbot.py와 같은 형식)
        h = f"{category}/{f.name}:{hashlib.sha256((title + chr(10) + body).encode('utf-8')).hexdigest()}"

        if h not in cache and (info := saved_info(saved, f'{category}/{f.name}', h)):
            cache[h] = info
        if h in cache:
            skipped += 1
            continue
        if stop or done + failed >= args.limit:  # 저장된 결과는 끝까지 읽어야 하므로 반복은 멈추지 않는다
            left += 1
            continue

        try:
            cache[h] = with_retry(lambda: call_gemini(api_key, args.model, title, category, body))
            done, streak = done + 1, 0
            if done % 20 == 0:
                CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
                CACHE_PATH.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding='utf-8')
                print(f'  extracted {done} (skipped={skipped}, failed={failed}, {time.perf_counter() - t0:.1f}s)', flush=True)
            time.sleep(args.delay)
        except DailyLimit:
            left, stop = left + 1, True
        except Exception as exc:
            failed, streak = failed + 1, streak + 1
            print(f'  [warn] {category}/{f.name}: {exc}', flush=True)
            stop = streak == 3  # 키 문제나 긴 장애

    CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    CACHE_PATH.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding='utf-8')
    if failed + left:
        print(f'::warning::AI 주제 추출이 {failed + left}개 남았다. 다음 실행에서 이어서 한다', flush=True)
    print(f'[done] extracted={done}, skipped={skipped}, failed={failed}, left={left}, total_cache={len(cache)} in {time.perf_counter() - t0:.1f}s', flush=True)


if __name__ == '__main__':
    main()
