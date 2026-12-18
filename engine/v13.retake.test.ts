// 재수강 추천(ADR 0045 검증 케이스 1~9). 평점 표시 절사(케이스 10)는 v6.gpa.test.ts
// 예상 최종 평점은 범위(±0.3)에서 숫자 하나로 바뀌었다(ADR 0048). 기대값은 그대로, final[1] → final
// 졸업 계획 결과는 남은 학기·학점 자리만 쓰므로 케이스마다 직접 만든다(9번만 실제 plan). 성적은 모두 가상 데이터
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadUniv, ROOT } from './load.node.ts';
import { plan } from './plan.ts';
import { planRetake } from './retake.ts';
import type { Enrollment, Profile } from './types.ts';

const ctx = loadUniv(path.join(ROOT, 'data', 'smu-cheonan'));
const p: Profile = { univ: 'smu-cheonan', catalogYear: 2023, admission: 'freshman', student: 'domestic', startSemester: 1, programs: [{ id: 'smkorean', role: 'primary' }], now: '2025-1', leaves: [], checks: {} };
// 남은 학기와 학기별 자리(상한 − 졸업 계획이 쓴 학점)
const room = (r: Record<string, number>, sea: string[] = []) => ({ rows: [], fut: Object.keys(r).filter(t => !sea.includes(t)), sea, load: {}, lim: r });
const e = (code: string, term: string, grade: string, credits = 3): Enrollment => ({ code, term, grade, credits });
// 2학기 개설 전공: HBHA1011·HBHA1021·HBHA2192·HBHA3011·HBHA4382(2학점), 1학기 개설 전공: HBHA4373, 교양: HBLA5001
const codes = (r: ReturnType<typeof planRetake>) => r!.rows.map(x => x.code);

test('1. 자리 3학점에 2학점 C와 3학점 C → 3학점 C(이득 6). 탐욕(작은 학점 우선)이면 2학점 C(이득 4)로 틀리는 경우', () => {
  const r = planRetake(p, [e('HBHA4382', '2023-2', 'C0', 2), e('HBHA3011', '2024-2', 'C0')], ctx, room({ '2025-2': 3 }));
  assert.deepEqual(codes(r), ['HBHA3011']);
  assert.equal(r!.gain, 6);
});

test('2. A+·A·P뿐이면 추천 없음', () => {
  const r = planRetake(p, [e('HBHA1011', '2023-2', 'A+'), e('HBHA1021', '2023-2', 'A0'), e('HBHA2192', '2023-2', 'P')], ctx, room({ '2025-2': 19 }));
  assert.deepEqual(r!.rows, []);
  assert.deepEqual(r!.skipped, []);
});

test('3. B+ 3학점, 자리 충분 → 추천, 이득 1.5. 재수강은 평점 분모를 늘리지 않는다', () => {
  const r = planRetake(p, [e('HBHA1011', '2023-2', 'B+'), e('HBHA1021', '2023-2', 'A+')], ctx, room({ '2025-2': 19 }), { expect: 4 });
  assert.deepEqual(codes(r), ['HBHA1011']);
  assert.equal(r!.gain, 1.5);
  assert.equal(r!.final, (3.5 * 3 + 4.5 * 3 + 1.5) / 6); // 앞으로 들을 과목 없음 → 예상 평균과 무관
});

test('4. 1학기 개설 과목, 남은 학기가 2학기뿐(계절 끔) → 개설 학기 없음', () => {
  const r = planRetake(p, [e('HBHA4373', '2023-1', 'C0')], ctx, room({ '2025-2': 19 }));
  assert.deepEqual(r!.rows, []);
  assert.deepEqual(r!.skipped.map(s => [s.code, s.why]), [['HBHA4373', 'noTerm']]);
});

test('5. 교양 재수강, 정규 학기 자리 0, 계절 켬 → 계절학기에 배치', () => {
  const r = planRetake(p, [e('HBLA5001', '2023-1', 'C0')], ctx, room({ '2025-2': 0, '2025-W': 6 }, ['2025-W']));
  assert.deepEqual(r!.rows.map(x => [x.code, x.term]), [['HBLA5001', '2025-W']]);
});

test('6. 최신 교육과정에 학수번호가 없는 과목 → 대체 확인 필요', () => {
  const g: Profile = { ...p, programs: [{ id: 'green', role: 'primary' }] };
  const r = planRetake(g, [e('HBEC0012', '2023-1', 'C0')], ctx, room({ '2025-2': 19, '2026-1': 19 }));
  assert.deepEqual(r!.rows, []);
  assert.deepEqual(r!.skipped.map(s => [s.code, s.why]), [['HBEC0012', 'gone']]);
});

test('6-1. 학수번호가 바뀐 과목(대응표 변경) → 지금 과목으로 추천, 학점이 줄면 분모도 준다', () => {
  // 그린화학공학 2022 미적분학 HBMA1016(3학점) → 지금 HBEC0034(2학점)
  const g: Profile = { ...p, catalogYear: 2022, programs: [{ id: 'green', role: 'primary' }] };
  const r = planRetake(g, [e('HBMA1016', '2022-2', 'D0'), e('HBEC0010', '2023-1', 'A+')], ctx, room({ '2025-2': 19, '2026-1': 19 }), { expect: 4 });
  assert.deepEqual(r!.rows.map(x => [x.code, x.cr, x.dcr]), [['HBEC0034', 2, -1]]);
  assert.equal(r!.gain, 2 * 4 - 3 * 1);
  assert.equal(r!.final, (1 * 3 + 4.5 * 3 + 5) / 5);
  assert.deepEqual(r!.skipped, []);
});

// 7·8: 현재 평점 (4.5 + 2 × 3) ÷ 4 = 2.625(12학점), C 하나 재수강마다 이득 6 → 평점 +0.5
const four = [e('HBHA4373', '2023-1', 'A+'), e('HBHA1011', '2023-2', 'C0'), e('HBHA1021', '2023-2', 'C0'), e('HBHA2192', '2023-2', 'C0')];

test('7. 목표 3.6: 2과목(3.625)으로 넘고 3과목이면 더 높음 → 2과목', () => {
  const r = planRetake(p, four, ctx, room({ '2025-2': 19 }), { target: 3.6 });
  assert.equal(r!.rows.length, 2);
  assert.equal(r!.met, true);
  assert.equal(r!.final, 3.625);
});

test('8. 목표가 최대(4.125)보다 높음 → 최대 조합과 목표 미달', () => {
  const r = planRetake(p, four, ctx, room({ '2025-2': 19 }), { target: 4.4 });
  assert.equal(r!.rows.length, 3);
  assert.equal(r!.met, false);
  assert.equal(r!.final, 4.125);
});

test('9. 재수강 추천을 돌려도 졸업 계획 결과는 그대로', () => {
  const es = [e('HBHA4373', '2023-1', 'C0'), e('HBHA1011', '2023-2', 'B+'), e('HBHA1021', '2024-2', 'D0')];
  const pl = plan(p, es, ctx, { season: true }), snap = JSON.stringify({ rows: pl.rows, load: pl.load, lim: pl.lim, fut: pl.fut, sea: pl.sea });
  const r = planRetake(p, es, ctx, pl);
  assert.ok(r);
  assert.equal(JSON.stringify({ rows: pl.rows, load: pl.load, lim: pl.lim, fut: pl.fut, sea: pl.sea }), snap);
  assert.deepEqual(JSON.stringify(plan(p, es, ctx, { season: true }).rows), JSON.stringify(pl.rows));
});

test('초과 신청은 고른 정규학기마다(ADR 0045 결정 7). true는 바로 다음 학기만', () => {
  const es = [e('HBHA4373', '2023-1', 'A+')];
  assert.deepEqual(plan(p, es, ctx, { overload: ['2026-1'] }).lim, { '2025-2': 19, '2026-1': 22, '2026-2': 19 });
  assert.deepEqual(plan(p, es, ctx, { overload: true }).lim, { '2025-2': 22, '2026-1': 19, '2026-2': 19 });
  // 직전 학기(p.now) 성적이 이미 나와 있으면 17학점 이상·평점 4.00 이상일 때만 바로 다음 학기 초과 허용
  const lowGpa = [1, 2, 3, 4, 5, 6].map(i => ({ code: `T${i}`, name: `과목${i}`, term: '2025-1', grade: 'B0', credits: 3, category: '1전선' }));
  assert.equal(plan(p, lowGpa, ctx, { overload: true }).lim['2025-2'], 19); // 18학점·평점 3.00 → 초과 불가
  const lowCr = [1, 2, 3, 4, 5].map(i => ({ code: `T${i}`, name: `과목${i}`, term: '2025-1', grade: 'A+', credits: 3, category: '1전선' }));
  assert.equal(plan(p, lowCr, ctx, { overload: true }).lim['2025-2'], 19); // 15학점·평점 4.50 → 17학점 미만으로 초과 불가
  const okOver = [1, 2, 3, 4, 5, 6].map(i => ({ code: `T${i}`, name: `과목${i}`, term: '2025-1', grade: 'A0', credits: 3, category: '1전선' }));
  assert.equal(plan(p, okOver, ctx, { overload: true }).lim['2025-2'], 22); // 18학점·평점 4.00 → 초과 허용
});

test('담은 재수강: 성적이 나오기 전에는 예전 성적이 평점에 남고, 추천에서 빠지며, 최종 평점에는 A로 들어간다', () => {
  const es = [...four, { code: 'HBHA1011', term: '2025-2', planned: true }];
  const r = planRetake(p, es, ctx, room({ '2025-2': 19 }));
  assert.deepEqual(r!.held, [{ code: 'HBHA1011', cr: 3 }]);
  assert.ok(!codes(r).includes('HBHA1011'));
  assert.equal(r!.rows.length, 2);
  assert.equal(r!.final, 4.125); // 담은 1과목 + 추천 2과목, 담은 과목 학점은 분모에 넣지 않는다
});
