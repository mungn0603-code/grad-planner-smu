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

test('직전 학기 성적이 학사경고 기준(1.6 미만)이면 이월 없음', () => {
  const warnEs = five.map(code => ({ code, term: '2026-2', credits: 3, grade: 'D0' }));
  const r = plan(p, warnEs, ctx);
  assert.equal(r.lim['2027-1'], 19);
  assert.ok(!r.carry.some(c => c.from === '2026-2'));
});

test('학사경고 수강신청 학점 제한: 1회 −1학점, 연속 2회 −3학점, 휴학 시 재산정, 4학년 예외', () => {
  const p2: Profile = { ...p, catalogYear: 2025, now: '2026-2' }; // 4학기 끝 → 다음은 5학기(3학년 1학기)
  const w4 = five.slice(0, 4).map(code => ({ code, term: '2026-2', credits: 3, grade: 'D0' }));
  const w3 = ['HBHA1031', 'HBHA1041', 'HBHA2011', 'HBHA2021'].map(code => ({ code, term: '2026-1', credits: 3, grade: 'D0' }));
  // 1회 학사경고 → 19 − 1 = 18
  assert.equal(plan(p2, w4, ctx).lim['2027-1'], 18);
  // 연속 2회 학사경고 → 19 − 3 = 16
  assert.equal(plan(p2, [...w3, ...w4], ctx).lim['2027-1'], 16);
  // 휴학으로 끊기면 연속 횟수 재산정(1회만) → 18
  const pLeave: Profile = { ...p, catalogYear: 2024, now: '2026-2', leaves: ['2026-1'] };
  const wPrev = ['HBHA1031', 'HBHA1041', 'HBHA2011', 'HBHA2021'].map(code => ({ code, term: '2025-2', credits: 3, grade: 'D0' }));
  assert.equal(plan(pLeave, [...wPrev, ...w4], ctx).lim['2027-1'], 18);
  // 4학년(7학기 진입)은 예외 → 19 그대로
  assert.equal(plan(p, w4, ctx).lim['2027-1'], 19);
});

test('원격수업(e-러닝) 제한: 1~2학년 정규학기에는 교양 e-러닝을 추천·바꾸기 후보에 넣지 않고, 3학년은 학기당 6학점 이내', () => {
  const eSet = new Set(ctx.univ.policy.elearning!.codes);
  assert.equal(eSet.size, 13);
  const p1: Profile = { ...p, catalogYear: 2025, now: '2025-1' }; // 남은 학기 2025-2(2학기), 2026-1(3학기), 2026-2(4학기), 2027-1(5학기)...
  const r = plan(p1, [], ctx);
  const lowTerms = new Set(['2025-2', '2026-1', '2026-2']);
  // 1~2학년 학기에는 e-러닝 과목이 추천되지 않아야 한다
  assert.ok(r.rows.filter(x => lowTerms.has(x.term)).every(x => !eSet.has(x.code)), '1~2학년에 교양 e-러닝이 추천됐다');
  // 1~2학년 학기의 바꾸기 후보에도 e-러닝 과목이 없어야 한다
  for (const [k, xs] of Object.entries(r.alts)) {
    const t = k.split('|')[0];
    if (lowTerms.has(t)) assert.ok(xs.every(a => !eSet.has(a.code)), `${k} 바꾸기 후보에 e-러닝이 들어갔다`);
  }
  // 3학년(2027-1, 2027-2) 학기당 e-러닝 합 ≤ 6학점
  for (const t of ['2027-1', '2027-2']) {
    const sumE = r.rows.filter(x => x.term === t && eSet.has(x.code)).reduce((s, x) => s + x.cr, 0);
    assert.ok(sumE <= 6, `${t} e-러닝 ${sumE}학점 > 6`);
  }
});

test('교양 개설 학기: 1학기 전용 교양은 2학기에, 2학기 전용 교양은 1학기에 추천되지 않는다', () => {
  const geRows = ctx.catalogs.ge?.editions['2026'] ?? [];
  const semOf = new Map(geRows.filter(r => r.s).map(r => [r.c, r.s!]));
  assert.ok(semOf.size >= 100, `개설 학기 지정 교양이 너무 적다: ${semOf.size}`);
  const p1: Profile = { ...p, catalogYear: 2025, now: '2025-1' };
  const r = plan(p1, [], ctx);
  for (const row of r.rows) {
    const s = semOf.get(row.code);
    if (!s || /-[SW]$/.test(row.term)) continue;
    const half = +row.term.split('-')[1];
    assert.equal(half, s, `교양 ${row.code}(${row.name})은 ${s}학기 전용인데 ${row.term}에 추천됐다`);
  }
});
