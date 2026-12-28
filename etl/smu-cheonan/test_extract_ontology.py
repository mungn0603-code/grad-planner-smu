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
    calls, saved = run({}, lambda: {'concepts': ['재수강']})
    assert len(calls) == len(saved) == 5
    ex.CACHE_PATH.unlink()  # 자동 수집은 매번 새 컴퓨터에서 돈다
    first = dict(list(saved.items())[:4])
    calls, again = run(first, lambda: {'concepts': ['재수강']})
    assert calls == ['문서4'] and again == saved


def test_stops_after_three_failures(run):
    def fail():
        raise http_error(429)

    assert len(run({}, fail)[0]) == 3
