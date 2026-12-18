// 조기졸업·학석사연계과정: 목표 학기(6·7학기) 학점 추천 제한 및 자격 진단. 성적은 모두 가상 데이터
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadUniv, ROOT } from './load.node.ts';
import { audit } from './audit.ts';
import { plan, regTerms } from './plan.ts';
import { evaluateEarly, majorGpaOf } from './early.ts';
import type { Enrollment, Profile } from './types.ts';

const ctx = loadUniv(path.join(ROOT, 'data', 'smu-cheonan'));
const baseProfile: Profile = {
  univ: 'smu-cheonan',
  catalogYear: 2023,
  admission: 'freshman',
  student: 'domestic',
  startSemester: 1,
  programs: [{ id: 'software', role: 'primary' }],
  now: '2025-1', // 5학기
  leaves: [],
  checks: {},
};

const mk = (name: string, category: string, grade: string, credits = 3, term = '2024-1'): Enrollment => ({
  name, category, grade, credits, term,
});

test('regTerms: 목표 학기(6·7학기)로 상한을 줄이고 휴학은 건너뛴다', () => {
  const withLeave: Profile = { ...baseProfile, leaves: ['2024-1'] };
  assert.equal(regTerms(withLeave).length, 8);
  assert.equal(regTerms(withLeave, 7).length, 7);
  assert.equal(regTerms(withLeave, 6).length, 6);
  assert.equal(regTerms(withLeave, 6).at(-1)?.ord, 6);
});

test('plan: targetSem=7이면 7학기까지만 남은 정규·계절학기를 잡는다', () => {
  const es: Enrollment[] = [mk('전공기초', '전선', 'A0', 3, '2023-1')];
  const p8 = plan(baseProfile, es, ctx, { season: true });
  const p7 = plan(baseProfile, es, ctx, { season: true, targetSem: 7 });
  const p6 = plan(baseProfile, es, ctx, { season: true, targetSem: 6 });

  // now=2025-1 (5학기) → 8학기: 2025-2, 2026-1, 2026-2 (3개)
  assert.deepEqual(p8.fut, ['2025-2', '2026-1', '2026-2']);
  // 7학기: 2025-2, 2026-1 (2개), 계절학기는 5학기 뒤(2025-S), 6학기 뒤(2025-W)만 (7학기 뒤 2026-S 제외)
  assert.deepEqual(p7.fut, ['2025-2', '2026-1']);
  assert.deepEqual(p7.sea, ['2025-S', '2025-W']);
  // 6학기: 2025-2 (1개), 계절학기는 5학기 뒤(2025-S)만
  assert.deepEqual(p6.fut, ['2025-2']);
  assert.deepEqual(p6.sea, ['2025-S']);
});

test('학·석사연계과정: 평점 3.6(>=3.5) + 남은 학기 여력 충분 → ready', () => {
  const es: Enrollment[] = [
    mk('전공1', '전선', 'A0', 60, '2024-1'),
    mk('교양1', '교선', 'B0', 40, '2024-2'), // (4.0*60 + 3.0*40)/100 = 3.60
  ];
  const a = audit(baseProfile, es, ctx);
  const ev = evaluateEarly(baseProfile, es, a, ctx.univ.policy, { kind: 'bsms', targetSem: 7 }, {
    lb: 30, capacity: 38, unmet: [], fut: ['2025-2', '2026-1'], sea: [],
  })!;
  assert.equal(ev.status, 'ready');
  assert.equal(ev.needGpa, 3.5);
  assert.equal(ev.needMajorGpa, undefined);
  assert.equal(ev.checks.find(c => c.id === 'gpa')?.status, 'ok');
  assert.equal(ev.checks.find(c => c.id === 'credits')?.status, 'ok');
});

test('학·석사연계과정: 평점 3.2(신청 3.0 충족, 조기졸업 3.5 미달) → 필요 예상 평점 역산', () => {
  const es: Enrollment[] = [
    mk('전공1', '전선', 'B+', 40, '2024-1'),
    mk('교양1', '교선', 'B0', 60, '2024-2'), // (3.5*40 + 3.0*60)/100 = 3.20
  ];
  const a = audit(baseProfile, es, ctx);
  const ev = evaluateEarly(baseProfile, es, a, ctx.univ.policy, { kind: 'bsms', targetSem: 7 }, {
    lb: 30, capacity: 38, unmet: [], fut: ['2025-2', '2026-1'], sea: [],
  })!;
  // (3.5 * 130 - 3.2 * 100) / 30 = (455 - 320) / 30 = 4.50
  assert.ok(ev.reqAvgGpa != null && Math.abs(ev.reqAvgGpa - 4.5) < 1e-6);
  assert.equal(ev.status, 'possible');
  assert.equal(ev.checks.find(c => c.id === 'gpa')?.status, 'warn');
});

test('학·석사연계과정: 이미 7학기를 지난 8학기 재학생이 7학기 선택 → blocked', () => {
  const p8: Profile = { ...baseProfile, now: '2026-2' }; // 8학기
  const es: Enrollment[] = [mk('전공1', '전선', 'A0', 110, '2025-2')];
  const a = audit(p8, es, ctx);
  const ev = evaluateEarly(p8, es, a, ctx.univ.policy, { kind: 'bsms', targetSem: 7 })!;
  assert.equal(ev.status, 'blocked');
  assert.equal(ev.checks.find(c => c.id === 'sem')?.status, 'bad');
});

test('일반 조기졸업: 2021학번 이후는 전공 평점 4.0도 함께 검사, 2020학번은 총 평점만', () => {
  // 총 평점: (3.5*50 + 4.5*60)/110 = 445/110 = 4.045 (>=4.0), 전공 평점: 3.5 (<4.0)
  const es: Enrollment[] = [
    mk('전공1', '전선', 'B+', 50, '2024-1'),
    mk('교양1', '교선', 'A+', 60, '2024-2'),
  ];
  const a23 = audit(baseProfile, es, ctx);
  const maj = majorGpaOf(a23.items, es, ctx.univ.policy.gpa!.scale)!;
  assert.equal(maj.gpa, 3.5);

  const ev23 = evaluateEarly(baseProfile, es, a23, ctx.univ.policy, { kind: 'general', targetSem: 7 })!;
  assert.equal(ev23.needMajorGpa, 4);
  assert.equal(ev23.checks.find(c => c.id === 'gpa')?.status, 'ok');
  assert.equal(ev23.checks.find(c => c.id === 'majorGpa')?.status, 'warn');
  assert.equal(ev23.checks.find(c => c.id === 'applyCr')?.status, 'ok'); // 110 >= 108

  const p20: Profile = { ...baseProfile, catalogYear: 2020, now: '2022-1' };
  const a20 = audit(p20, es, ctx);
  const ev20 = evaluateEarly(p20, es, a20, ctx.univ.policy, { kind: 'general', targetSem: 7 })!;
  assert.equal(ev20.needMajorGpa, undefined);
  assert.equal(ev20.checks.find(c => c.id === 'majorGpa'), undefined);
});

test('일반 조기졸업: 편입학자는 불가(blocked)', () => {
  const tr: Profile = { ...baseProfile, admission: 'transfer', startSemester: 5, now: '2023-2' };
  const es: Enrollment[] = [mk('전공1', '전선', 'A+', 110, '2023-1')];
  const a = audit(tr, es, ctx);
  const ev = evaluateEarly(tr, es, a, ctx.univ.policy, { kind: 'general', targetSem: 7 })!;
  assert.equal(ev.status, 'blocked');
  assert.equal(ev.checks.find(c => c.id === 'admission')?.status, 'bad');
});

test('일반 조기졸업: 3학기 저학년은 신청 시기·이수학점이 무작정 부족(warn)이 아니라 안내(info)로 뜬다', () => {
  const p3: Profile = { ...baseProfile, now: '2024-1' }; // 3학기
  const es: Enrollment[] = [mk('전공1', '전선', 'A+', 55, '2023-2')]; // 남은 3학기 × 19 = 57 → 55+57=112 >= 108
  const a = audit(p3, es, ctx);
  const ev = evaluateEarly(p3, es, a, ctx.univ.policy, { kind: 'general', targetSem: 7 })!;
  assert.equal(ev.checks.find(c => c.id === 'sem')?.status, 'info');
  assert.equal(ev.checks.find(c => c.id === 'applyCr')?.status, 'info');
});
