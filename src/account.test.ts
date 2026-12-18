import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/account.ts';

test('계정 저장 원자적 CAS(H6): 단일 RPC 왕복으로 시각 일치 시 저장, 불일치 시 409와 최신 기록 반환, force 시 덮어씀', async () => {
  let savedData: unknown = { v: 1 };
  let savedAt = '2026-10-01T10:00:00Z';
  let casCalls = 0;

  const realFetch = globalThis.fetch;
  const oldEnv = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'svc' });

  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/auth/v1/user')) {
      return Response.json({ id: 'u1', app_metadata: { provider: 'google' } });
    }
    if (url.endsWith('/rest/v1/rpc/account_put_cas')) {
      casCalls++;
      const body = JSON.parse(String(init.body)) as { p_data: unknown; p_expected_at: string | null; p_force: boolean };
      if (!body.p_force && body.p_expected_at != null && savedAt !== body.p_expected_at) {
        return Response.json({ ok: false, data: savedData, at: savedAt });
      }
      savedData = body.p_data;
      savedAt = `2026-10-01T10:0${casCalls}:00Z`;
      return Response.json({ ok: true, at: savedAt });
    }
    return new Response('unexpected rpc: ' + url, { status: 404 });
  }) as typeof fetch;

  const post = (body: object) => new Request('https://app.test/api/account', {
    method: 'POST',
    headers: { origin: 'https://app.test', authorization: 'Bearer tok', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  try {
    // 1. expectedAt이 현재 서버 시각과 일치하면 단일 CAS 호출로 저장 성공 + 새 at 반환
    const r1 = await handler.fetch(post({ op: 'save', data: { v: 2 }, expectedAt: '2026-10-01T10:00:00Z' }));
    assert.equal(r1.status, 200);
    assert.equal((await r1.json()).at, '2026-10-01T10:01:00Z');
    assert.equal(casCalls, 1);

    // 2. 오래된 expectedAt으로 저장하면 덮어쓰지 않고 409 + 최신 서버 데이터·시각 반환
    const r2 = await handler.fetch(post({ op: 'save', data: { v: 99 }, expectedAt: '2026-10-01T10:00:00Z' }));
    assert.equal(r2.status, 409);
    const j2 = await r2.json();
    assert.equal(j2.conflict, true);
    assert.deepEqual(j2.data, { v: 2 });
    assert.equal(j2.at, '2026-10-01T10:01:00Z');
    assert.deepEqual(savedData, { v: 2 });
    assert.equal(casCalls, 2);

    // 3. 사용자가 "이 기기 내용으로 저장"을 누르면(force: true) 덮어쓴다
    const r3 = await handler.fetch(post({ op: 'save', data: { v: 99 }, force: true }));
    assert.equal(r3.status, 200);
    assert.equal((await r3.json()).at, '2026-10-01T10:03:00Z');
    assert.deepEqual(savedData, { v: 99 });
    assert.equal(casCalls, 3);
  } finally {
    globalThis.fetch = realFetch;
    process.env = oldEnv;
  }
});
