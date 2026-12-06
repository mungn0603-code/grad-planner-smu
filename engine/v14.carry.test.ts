// 학점 이월(학사에 관한 규정 제27조 ⑤, 천안 수강신청 안내: 2027-1부터 최대 2학점, 직전 학기 12학점(7학기부터 9학점) 이상, 정규학기가 이어질 때만)
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadUniv, ROOT } from './load.node.ts';
import { plan } from './plan.ts';
import type { Enrollment, Profile } from './types.ts';

const ctx = loadUniv(path.join(ROOT, 'data', 'smu-cheonan'));
// 24학번, 지금 2026-2(6학기), 남은 학기 2027-1·2027-2
const p: Profile = { univ: 'smu-cheonan', catalogYear: 2024, admission: 'freshman', student: 'domestic', startSemester: 1, programs: [{ id: 'smkorean', role: 'primary' }], now: '2026-2', leaves: [], checks: {} };
const now = (codes: string[]): Enrollment[] => codes.map(code => ({ code, term: '2026-2', credits: 3 })); // 이번 학기 수강 중(성적 없음)
const five = ['HBHA4373', 'HBHA4387', 'HBHA1011', 'HBHA1021', 'HBHA2192'];

test('이번 학기 15학점 → 2027-1 상한 19 + 2', () => {
  const r = plan(p, now(five), ctx);
  assert.equal(r.lim['2027-1'], 21);
  assert.deepEqual(r.carry[0], { from: '2026-2', to: '2027-1', n: 2 });
});

test('이번 학기 12학점 미만이면 이월 없음', () => {
  assert.equal(plan(p, now(five.slice(0, 3)), ctx).lim['2027-1'], 19);
});

test('휴학으로 정규학기가 이어지지 않으면 이월 없음', () => {
  const r = plan({ ...p, leaves: ['2027-1'] }, now(five), ctx);
  assert.equal(r.fut[0], '2027-2'); // 휴학으로 마지막 학기가 2028-1로 밀린다
  assert.ok(!r.carry.some(c => c.to === '2027-2'));
  assert.equal(r.lim['2027-2'], 19);
});

test('2027-1 전에는 이월 없음', () => {
  const r = plan({ ...p, catalogYear: 2023, now: '2025-2' }, now(five).map(e => ({ ...e, term: '2025-2' })), ctx);
  assert.ok(r.carry.every(c => c.n === 0) && Object.values(r.lim).every(v => v === 19));
});

test('남은 학기끼리: 뒤 학기 상한 = 19 + 앞 학기에 남긴 학점(최대 2), 뒤 학기 신청은 그 안', () => {
  for (const exact of [true, false]) {
    const r = plan(p, now(five), ctx, { exact }), a = r.load['2027-1'], b = r.lim['2027-2'];
    assert.equal(b, 19 + (a >= 12 ? Math.min(2, Math.max(0, 19 - a)) : 0));
    assert.ok(r.load['2027-2'] <= b);
  }
});
