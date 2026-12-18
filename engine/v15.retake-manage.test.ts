// 재수강 관리(ADR 0048): 과목별 목표 성적, 묶음 비교, 학점포기. 성적은 모두 가상 데이터
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadUniv, ROOT } from './load.node.ts';
import { planRetake, gpaBaseline } from './retake.ts';
import { applyRetakeSwaps } from '../src/run.ts';
import type { Enrollment, Profile } from './types.ts';
import { audit, type Ctx } from './audit.ts';

const ctx = loadUniv(path.join(ROOT, 'data', 'smu-cheonan'));
const p: Profile = { univ: 'smu-cheonan', catalogYear: 2023, admission: 'freshman', student: 'domestic', startSemester: 1, programs: [{ id: 'smkorean', role: 'primary' }], now: '2025-1', leaves: [], checks: {} };
const green: Profile = { ...p, catalogYear: 2022, programs: [{ id: 'green', role: 'primary' }] };
const room = (r: Record<string, number>) => ({ rows: [], fut: Object.keys(r), sea: [], load: {}, lim: r });
const e = (code: string, term: string, grade: string, credits = 3): Enrollment => ({ code, term, grade, credits });
// 현재 평점 (4.5 × 3 + 2 × 3) ÷ 6 = 3.25. HBHA1011은 2학기 개설 전공
const two = [e('HBHA4373', '2023-1', 'A+'), e('HBHA1011', '2023-2', 'C0')];

test('과목별 목표 성적: B+면 이득 = 3 × (3.5 − 2), 이 과목만 재수강했을 때 오르는 폭도 함께', () => {
  const r = planRetake(p, two, ctx, room({ '2025-2': 19 }), { grades: { HBHA1011: 'B+' } })!;
  const c = r.cands.find(x => x.code === 'HBHA1011')!;
  assert.equal(c.gain, 4.5);
  assert.equal(c.want, 'B+');
  assert.equal(c.set, 'now');
  assert.equal(r.final, (3.25 * 6 + 4.5) / 6);
  assert.equal(c.up, r.final - r.sets.base);
});

test('일괄 성적은 과목별 성적이 없을 때만, 최고 성적보다 높게 넣어도 최고 성적으로 계산', () => {
  const r = planRetake(p, two, ctx, room({ '2025-2': 19 }), { grade: 'A+' })!;
  assert.equal(r.cands[0].gain, 3 * (4 - 2));
  const r2 = planRetake(p, two, ctx, room({ '2025-2': 19 }), { grade: 'B0', grades: { HBHA1011: 'C+' } })!;
  assert.equal(r2.cands[0].gain, 3 * (2.5 - 2));
});

test('목표 성적이 이전 성적보다 높지 않으면 추천하지 않는다', () => {
  const r = planRetake(p, two, ctx, room({ '2025-2': 19 }), { grades: { HBHA1011: 'C0' } })!;
  assert.deepEqual(r.rows, []);
  assert.equal(r.cands[0].gain, 0);
  assert.equal(r.final, r.sets.base);
});

test('최고 성적은 데이터에서 읽는다(엔진에 학교 숫자 없음)', () => {
  const c2: Ctx = { ...ctx, univ: { ...ctx.univ, policy: { ...ctx.univ.policy, retake: { ...ctx.univ.policy.retake, maxGrade: 'B+' } } } };
  const r = planRetake(p, two, c2, room({ '2025-2': 19 }))!;
  assert.equal(r.cands[0].gain, 3 * (3.5 - 2));
  assert.equal(r.cands[0].want, 'B+');
});

test('묶음 비교: 대응표 과목·학과 공지 대체 과목·대체 모름은 대체 묶음, 학점이 줄면 분모도 준다', () => {
  // 현재 평점 (1 × 3 + 2 × 3 + 2 × 3 + 4.5 × 3) ÷ 12 = 2.375
  // HBMA1016 D0 → HBEC0034(2학점, 대응표): 이득 2 × 4 − 3 × 1 = 5, 학점 −1
  // HBMA1003 C0 → HBEC0029(3학점, policy.retake.alt): 이득 3 × 4 − 3 × 2 = 6
  // HBEC0012 C0: 대체 과목 모름, 예전 학점으로 이득 3 × (4 − 2) = 6
  const es = [e('HBMA1016', '2022-2', 'D0'), e('HBMA1003', '2022-2', 'C0'), e('HBEC0012', '2023-1', 'C0'), e('HBEC0010', '2023-1', 'A+')];
  const r = planRetake(green, es, ctx, room({ '2025-2': 19, '2026-1': 19 }))!;
  const by = Object.fromEntries(r.cands.map(c => [c.code, c]));
  assert.deepEqual([by.HBMA1016.set, by.HBMA1016.to, by.HBMA1016.dcr, by.HBMA1016.gain], ['alt', 'HBEC0034', -1, 5]);
  assert.deepEqual([by.HBMA1003.set, by.HBMA1003.to, by.HBMA1003.gain], ['alt', 'HBEC0029', 6]);
  assert.deepEqual([by.HBEC0012.set, by.HBEC0012.to, by.HBEC0012.gain], ['ask', undefined, 6]);
  assert.equal(r.sets.base, 28.5 / 12);
  assert.equal(r.sets.now, r.sets.base); // 바로 재수강할 과목 없음
  assert.equal(r.sets.both, (28.5 + 5 + 6 + 6) / 11);
  assert.equal(r.sets.altCr, 2 + 3 + 3);
  assert.deepEqual(r.skipped.map(s => [s.code, s.why]), [['HBEC0012', 'gone']]);
});

test('학점포기: 정규학기 수를 채우면 고른 과목을 평점에서 빼고, 한도 학점까지만 반영', () => {
  // 현재 평점 (4.5 × 3 + 2 × 3 + 2 × 3 + 2 × 3) ÷ 12 = 2.625. 폐지 교양 3과목(각 3학점)은 재수강 후보가 아니다
  const es = [
    e('HBHA4373', '2023-1', 'A+'),
    { ...e('HBLA0321', '2023-1', 'C0'), credits: 3 },
    { ...e('HBLA5005', '2023-1', 'C0'), credits: 3 },
    { ...e('HBLA5015', '2023-1', 'C0'), credits: 3 },
  ];
  const { minSem, maxCr } = ctx.univ.policy.abandon!;
  const r = planRetake(p, es, ctx, room({ '2025-2': 0 }), { sem: minSem, abandon: ['HBLA0321', 'HBLA5005', 'HBLA5015'] })!;
  assert.ok(!r.cands.some(c => c.code.startsWith('HBLA')));
  assert.equal(r.abandon!.list.length, 3);
  assert.equal(r.abandon!.lost, Math.floor(maxCr / 3) * 3);
  assert.equal(r.abandon!.ok, true);
  const n = r.abandon!.on.length;
  assert.equal(r.abandon!.gpa, (31.5 - 2 * 3 * n) / (12 - 3 * n));
});

test('학점포기: 정규학기 수가 모자라면 반영하지 않는다', () => {
  const es = [e('HBHA4373', '2023-1', 'A+'), { ...e('HBLA5044', '2023-1', 'C0'), credits: 2 }];
  const { minSem } = ctx.univ.policy.abandon!;
  const r = planRetake(p, es, ctx, room({ '2025-2': 0 }), { sem: minSem - 1, abandon: ['HBLA5044'] })!;
  assert.equal(r.abandon!.ok, false);
  assert.deepEqual(r.abandon!.on, []);
  assert.equal(r.abandon!.gpa, r.final);
});

test('목표 평점이 없으면 자리가 넉넉해도 기본 최대 3과목까지만 추천한다', () => {
  // 2학기 개설 과목 4개(모두 C0, 3학점), 자리는 19학점으로 넉넉함
  const es = [
    e('HBHA3011', '2023-2', 'D0'),
    e('HBHA1011', '2023-2', 'C0'),
    e('HBHA1021', '2023-2', 'C0'),
    e('HBHA4373', '2023-1', 'C0'),
  ];
  const r3 = planRetake(p, es, ctx, room({ '2025-2': 19, '2026-1': 19 }), { expect: 4 })!;
  assert.equal(r3.rows.length, 3);
  const rAll = planRetake(p, es, ctx, room({ '2025-2': 19, '2026-1': 19 }), { expect: 4, maxCount: 0 })!;
  assert.equal(rAll.rows.length, 4);
});

test('재수강 바꾸기 후보(alts)와 바꾸기 뒤 예상 평점 재계산(applyRetakeSwaps)', () => {
  // 자리 3학점에 2학기 개설 전공 2개: HBHA3011(3학점 D0, 이득 9)과 HBHA1011(3학점 C0, 이득 6), 그리고 1학기 개설 HBHA4373(C0)
  // 정수계획은 이득이 큰 HBHA3011을 고르고, 같은 2학기 자리에 들어가는 HBHA1011만 바꾸기 후보로 준다(1학기 과목 HBHA4373은 제외)
  const es = [e('HBHA3011', '2023-2', 'D0'), e('HBHA1011', '2023-2', 'C0'), e('HBHA4373', '2023-1', 'C0'), e('HBHA1021', '2023-2', 'A+')];
  const r = planRetake(p, es, ctx, room({ '2025-2': 3 }), { expect: 4 })!;
  assert.deepEqual(r.rows.map(x => x.code), ['HBHA3011']);
  const k = '2025-2|HBHA3011';
  assert.deepEqual(r.alts[k].map(x => x.code), ['HBHA1011']);
  // HBHA3011 대신 HBHA1011로 바꾸면 이득이 9 → 6으로 줄고 예상 평점도 즉시 다시 계산된다
  const sw = applyRetakeSwaps(r, { [k]: 'HBHA1011' });
  assert.equal(sw.rows[0].code, 'HBHA1011');
  assert.equal(sw.rows[0].swapped, true);
  assert.equal(sw.gain, 6);
  const expectedFinal = (1 * 3 + 2 * 3 + 2 * 3 + 4.5 * 3 + 6) / 12;
  assert.ok(Math.abs(sw.final - expectedFinal) < 1e-9);
});

test('두 예전 과목이 같은 대체 과목으로 가면 이득이 큰 하나만 추천한다(중복 신청 금지)', () => {
  // policy.retake.alt: HBLA5013·HBLA5014 → HBLA5210
  const es = [e('HBLA5013', '2023-1', 'C0'), e('HBLA5014', '2023-2', 'D0')];
  const r = planRetake(p, es, ctx, room({ '2025-2': 19, '2026-1': 19 }))!;
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].code, 'HBLA5210');
  assert.equal(r.rows[0].grade, 'D0');
});

test('재수강 담기: 추천 행과 바꾸기 후보가 예전 기록의 이수구분(cat)을 들고 가고, 바꾸기 뒤에는 바뀐 과목의 것을 쓴다', () => {
  const es = [{ ...e('HBHA3011', '2023-2', 'D0'), category: '2전선' }, { ...e('HBHA1011', '2023-2', 'C0'), category: '1전선' }, e('HBHA4373', '2023-1', 'C0'), e('HBHA1021', '2023-2', 'A+')];
  const r = planRetake(p, es, ctx, room({ '2025-2': 3 }), { expect: 4 })!;
  assert.deepEqual(r.rows.map(x => [x.code, x.cat]), [['HBHA3011', '2전선']]);
  const k = '2025-2|HBHA3011';
  assert.equal(r.alts[k].find(x => x.code === 'HBHA1011')?.cat, '1전선');
  const sw = applyRetakeSwaps(r, { [k]: 'HBHA1011' });
  assert.equal(sw.rows[0].cat, '1전선');
  assert.equal(sw.rows[0].orig.cat, '2전선');
});

test('최대 모드는 평점을 내리는 재수강을 고르지 않는다(학점이 늘어 이득이 있어도 평점은 내려가는 과목)', () => {
  // 현재 평점 (4.5 × 3 + 1 × 3 + 2 × 1) ÷ 7 = 18.5 / 7 ≈ 2.64
  // HBHA3011 D0 → A0(최고): 이득 3 × (4 − 1) = 9, 학점 그대로 → 평점 27.5 / 7 ≈ 3.93
  // HBHA1011 C0(1학점) → 지금 3학점, 목표 C0: 이득 3 × 2 − 1 × 2 = 4 > 0이지만 학점 +2 → 22.5 / 9 = 2.5(현재보다 낮다)
  // 이득 합 최대(예전 방식)는 두 과목을 다 골랐다
  const es = [e('HBHA4373', '2023-1', 'A+'), e('HBHA3011', '2023-2', 'D0'), e('HBHA1011', '2023-2', 'C0', 1)];
  const r = planRetake(p, es, ctx, room({ '2025-2': 19 }), { grades: { HBHA1011: 'C0' } })!;
  const c = r.cands.find(x => x.code === 'HBHA1011')!;
  assert.deepEqual([c.gain, c.dcr], [4, 2]);
  assert.ok(c.up < 0);
  assert.deepEqual(r.rows.map(x => x.code), ['HBHA3011']);
  assert.ok(Math.abs(r.final - 27.5 / 7) < 1e-9);
  assert.ok(r.final >= r.sets.base);
  // 바꾸기 후보도 평점을 실제로 올리는 과목만
  const alts = Object.values(r.alts).flat();
  assert.ok(!alts.some(x => x.code === 'HBHA1011'));
  assert.ok(alts.every(x => x.up > 0));
});

test('재수강을 껐을 때의 예상 평점(gpaBaseline)은 재수강 계산의 기준(sets.base)과 같다: 담은 재수강의 새 시도는 분모에서 빼고 목표 성적 이득을 더한다', () => {
  // 현재 평점 (4.5 × 3 + 2 × 9) ÷ 12 = 2.625. HBHA1011을 이미 담았다(새 시도 3학점은 분모에 넣지 않고 이득 3 × (4 − 2) = 6)
  const es: Enrollment[] = [e('HBHA4373', '2023-1', 'A+'), e('HBHA1011', '2023-2', 'C0'), e('HBHA1021', '2023-2', 'C0'), e('HBHA2192', '2023-2', 'C0'),
    { code: 'HBHA1011', term: '2025-2', planned: true }];
  const B = gpaBaseline(audit(p, es, ctx), es, ctx.univ.policy, [])!;
  assert.equal(B.fut, 0);
  assert.equal(B.heldGain, 6);
  assert.equal(B.base, (2.625 * 12 + 6) / 12);
  assert.equal(B.base, planRetake(p, es, ctx, room({ '2025-2': 19 }))!.sets.base);
  // 목표 성적을 바꾸면 화면 기준도 같이 바뀐다
  const B2 = gpaBaseline(audit(p, es, ctx), es, ctx.univ.policy, [], { grades: { HBHA1011: 'B0' } })!;
  assert.equal(B2.base, planRetake(p, es, ctx, room({ '2025-2': 19 }), { grades: { HBHA1011: 'B0' } })!.sets.base);
});

test('학점교류·편입 인정 과목은 재수강·학점포기 대상에서 빠지고, 현재 재수강 중인 과목도 학점포기 대상에서 빠진다', () => {
  const { minSem } = ctx.univ.policy.abandon!;
  const es: Enrollment[] = [
    e('HBHA4373', '2023-1', 'A+'),
    { ...e('HBHA1011', '2023-2', 'C0'), src: 'exchange' },
    { ...e('HBHA1021', '2023-2', 'D0'), src: 'transfer' },
    { ...e('HBLA0321', '2023-1', 'C0'), credits: 3, src: 'exchange' },
    { ...e('HBLA5005', '2023-1', 'C0'), credits: 3 },
    { code: 'HBLA5005', term: '2025-2', credits: 3, planned: true },
  ];
  const r = planRetake(p, es, ctx, room({ '2025-2': 19 }), { sem: minSem })!;
  assert.deepEqual(r.rows, []);
  assert.deepEqual(r.cands, []);
  assert.deepEqual(r.abandon!.list, []);
});
