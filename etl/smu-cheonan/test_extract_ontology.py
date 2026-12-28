import io
import json
import sys
import urllib.error

import pytest

import extract_ontology_llm as ex


def http_error(code, body=b'{}'):
    return urllib.error.HTTPError('u', code, 'x', {}, io.BytesIO(body))


def test_retry_waits_and_shows_which_limit(capsys):
    body = b'{"quotaId": "PerMinute-FreeTier", "quotaValue": "20"}'
    results, waits = [http_error(429, body), http_error(503), 'ok'], []

    def call():
        r = results.pop(0)
        if isinstance(r, Exception):
            raise r
        return r

    assert ex.with_retry(call, waits.append) == 'ok'
    assert waits == [5, 15]
    assert 'PerMinute-FreeTier' in capsys.readouterr().out


def test_retry_gives_up():
    def call():
        raise http_error(429)

    with pytest.raises(urllib.error.HTTPError):
        ex.with_retry(call, lambda _: None)


@pytest.fixture
def run(tmp_path, monkeypatch):
    docs = tmp_path / 'docs' / 'a'
    docs.mkdir(parents=True)
    for i in range(5):
        (docs / f'{i}.md').write_text(f'---\ntitle: "문서{i}"\n---\n\n본문{i}\n', encoding='utf-8')
    monkeypatch.setattr(ex, 'DOCS_ROOT', tmp_path / 'docs')
    monkeypatch.setattr(ex, 'CACHE_PATH', tmp_path / 'none.json')
    monkeypatch.setattr(ex.time, 'sleep', lambda _: None)
    monkeypatch.setattr(ex, 'with_retry', lambda call: call())
    monkeypatch.setattr(sys, 'argv', ['x'])
    monkeypatch.setenv('GEMINI_API_KEY', 'test')
    monkeypatch.setenv('DATABASE_URL', 'test')

    def go(saved, gemini):
        calls = []
        monkeypatch.setattr(ex, 'load_saved', lambda _: saved)
        monkeypatch.setattr(ex, 'call_gemini', lambda k, m, title, c, b: calls.append(title) or gemini())
        ex.main()
        return calls, json.loads(ex.CACHE_PATH.read_text(encoding='utf-8'))

    return go


def test_saved_documents_are_not_asked_again(run):
    calls, cache = run({}, lambda: ex.clean({'concepts': ['재수강']}))
    assert len(calls) == len(cache) == 5
    ex.CACHE_PATH.unlink()  # 자동 수집은 매번 새 컴퓨터에서 돈다
    saved = {f'doc:a/{i}.md': {'hash': h, 'info': info} for i, (h, info) in enumerate(cache.items())}
    del saved['doc:a/4.md']
    calls, again = run(saved, lambda: ex.clean({'concepts': ['재수강']}))
    assert calls == ['문서4'] and again == cache


def test_ingest_finds_the_same_key(tmp_path, monkeypatch):
    """적재가 찾는 열쇠(doc_key:source_hash)와 추출이 저장하는 열쇠가 실제 문서 전부에서 같아야 결과가 이어진다."""
    ingest = pytest.importorskip('ingest_chatbot')
    monkeypatch.setattr(ex, 'CACHE_PATH', tmp_path / 'none.json')
    monkeypatch.setattr(ex.time, 'sleep', lambda _: None)
    monkeypatch.setattr(sys, 'argv', ['x', '--limit', '9999'])
    monkeypatch.setenv('GEMINI_API_KEY', 'test')
    monkeypatch.delenv('DATABASE_URL', raising=False)
    monkeypatch.setattr(ex, 'call_gemini', lambda *_: ex.clean({}))
    ex.main()
    rows = ingest.prepare_payload('baseline')[0]
    assert {f"{r['doc_key']}:{r['source_hash']}" for r in rows} == set(json.loads(ex.CACHE_PATH.read_text(encoding='utf-8')))


def test_saved_result_is_used_only_by_its_own_document():
    row = {'hash': 'h', 'info': {'concepts': ['휴학']}}
    assert ex.saved_info({'doc:a': row}, 'a', 'h')['concepts'] == ['휴학']
    assert ex.saved_info({'doc:a': row}, 'b', 'h') is None
    assert ex.saved_info({'doc:a': row}, 'a', '바뀐 문서') is None
    for bad in (None, [], 'x', {'hash': 'h'}, {'hash': 'h', 'info': []}, {'hash': 'h', 'info': {'concepts': None}}):
        assert ex.saved_info({'doc:a': bad}, 'a', 'h') is None


def test_stops_after_three_failures(run):
    def fail():
        raise http_error(429)

    assert len(run({}, fail)[0]) == 3


def test_daily_limit_stops_without_waiting():
    waits = []

    def call():
        raise http_error(429, b'{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}')

    with pytest.raises(ex.DailyLimit):
        ex.with_retry(call, waits.append)
    assert waits == []


def test_run_limit_keeps_saved_results_after_it(run, monkeypatch):
    _, cache = run({}, lambda: ex.clean({'concepts': ['휴학']}))
    ex.CACHE_PATH.unlink()
    key, info = list(cache.items())[4]
    monkeypatch.setattr(sys, 'argv', ['x', '--limit', '2'])
    calls, again = run({'doc:a/4.md': {'hash': key, 'info': info}}, lambda: ex.clean({}))
    assert calls == ['문서0', '문서1'] and key in again and len(again) == 3


def test_daily_limit_ends_the_run(run):
    def fail():
        raise ex.DailyLimit

    assert len(run({}, fail)[0]) == 1
