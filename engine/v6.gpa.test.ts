// 평점평균 자동 계산: 4.5 만점 학점 가중 평균, P는 빼고, 재수강한 F는 빼고, 계산값이 평점 요건에 들어간다
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadUniv, ROOT } from './load.node.ts';
import { audit, find, gpaText } from './audit.ts';
import type { Profile } from './types.ts';

const ctx = loadUniv(path.join(ROOT, 'data', 'smu-cheonan'));
const p: Profile = { univ: 'smu-cheonan', catalogYear: 2023, admission: 'freshman', student: 'domestic', startSemester: 1, programs: [{ id: 'smkorean', role: 'primary' }], now: '2025-1', leaves: [], checks: { gpa: 4.5 } };

test('성적으로 평점평균과 학기 평점을 계산하고 평점 요건에 넣는다', () => {
  const a = audit(p, [
    { code: 'HBHA4373', term: '2023-1', grade: 'A+', credits: 3 },
    { code: 'HBHA4387', term: '2023-1', grade: 'F', credits: 3 },
    { code: 'HBLG9001', term: '2023-1', grade: 'P', credits: 1 },
    { code: 'HBHA4387', term: '2023-2', grade: 'B0', credits: 3 }, // F 재수강
    { code: 'HBHA1011', term: '2023-2', grade: 'C+', credits: 3 },
    { code: 'HBHA2192', term: '2025-1', credits: 3, planned: true },
  ], ctx);
  assert.ok(a.gpa);
  assert.equal(a.gpa.cr, 9); // A+ 3 + B0 3 + C+ 3 (F는 재수강으로 빠지고 P·계획은 뺀다)
  assert.equal(a.gpa.gpa, (4.5 + 3 + 2.5) / 3);
  assert.deepEqual(a.gpa.terms['2023-1'], { gpa: 4.5 / 2, cr: 6 }); // 학기 평점은 그 학기 성적표 그대로(F 포함)
  const r = find(a.programs[0].result, 'gpa');
  assert.equal(r?.have, a.gpa.gpa); // 직접 넣은 4.5보다 계산값이 우선
});

test('재수강하지 않은 F는 평점에 남고, 성적이 없으면 직접 넣은 값을 쓴다', () => {
  const a = audit(p, [{ code: 'HBHA4373', term: '2023-1', grade: 'A0', credits: 3 }, { code: 'HBHA4387', term: '2023-1', grade: 'F', credits: 3 }], ctx);
  assert.equal(a.gpa?.gpa, 2);
  const b = audit(p, [{ code: 'HBHA4373', term: '2023-1', grade: 'P', credits: 3 }], ctx);
  assert.equal(b.gpa, undefined);
  assert.equal(find(b.programs[0].result, 'gpa')?.have, 4.5);
});

test('평점 표시는 소수 둘째 자리 아래를 절사한다(학사에 관한 규정 제27조 ②)', () => {
  assert.equal(gpaText(10.1 / 3), '3.36'); // 3.3666…: 반올림이면 3.37
  assert.equal(gpaText(3.995), '3.99'); // 반올림이면 4.00
  assert.equal(gpaText(3.9999999999999996), '4.00'); // 4.0의 부동소수 오차
  assert.equal(gpaText((10.5 + 6 + 12) / 9), '3.16'); // 3.1666…
  assert.equal(gpaText(4.5), '4.50');
  assert.equal(gpaText(0), '0.00');
});

test('계획·수강 중인 재수강은 성적이 나올 때까지 예전 성적을 평점에 남긴다', () => {
  const a = audit(p, [
    { code: 'HBHA4373', term: '2023-1', grade: 'A+', credits: 3 },
    { code: 'HBHA1011', term: '2023-2', grade: 'C0', credits: 3 },
    { code: 'HBHA1011', term: '2025-2', credits: 3, planned: true },
  ], ctx);
  assert.equal(a.gpa?.gpa, (4.5 + 2) / 2);
  assert.equal(a.items[1].out, 'retake'); // 학점은 두 번 세지 않는다
});

test('편입 전적대학 인정학점과 학점교류 과목은 평점평균 산출에서 뺀다(학사에 관한 규정 제33조 ④, 제51조 ③)', () => {
  const a = audit(p, [
    { code: 'HBHA4373', term: '2023-1', grade: 'A+', credits: 3 },
    { name: '전적대학과목', term: '2022-1', grade: 'C0', credits: 3, src: 'transfer' },
    { name: '타대교류과목', term: '2023-2', grade: 'D0', credits: 3, src: 'exchange' },
  ], ctx);
  assert.equal(a.gpa?.cr, 3);
  assert.equal(a.gpa?.gpa, 4.5);
});

test('재수강에서 F를 받으면 이전 성적(C0 등)은 학점·평점에서 모두 지워지고 F만 남는다', () => {
  const a = audit(p, [
    { code: 'HBHA4373', term: '2023-1', grade: 'A+', credits: 3 },
    { code: 'HBHA1011', term: '2023-1', grade: 'C0', credits: 3 },
    { code: 'HBHA1011', term: '2024-1', grade: 'F', credits: 3 },
  ], ctx);
  assert.equal(a.items[1].out, 'retake'); // 이전 C0는 재수강으로 제외(졸업 학점에도 안 셈)
  assert.equal(a.items[2].out, 'fail');   // 재수강 F는 낙제
  assert.equal(a.gpa?.cr, 6);             // A+ 3 + F 3 (C0 제외)
  assert.equal(a.gpa?.gpa, 4.5 / 2);      // (4.5*3 + 0*3) / 6 = 2.25
  // F → F 재수강도 마지막 F만 1번 반영
  const b = audit(p, [
    { code: 'HBHA4373', term: '2023-1', grade: 'A0', credits: 3 },
    { code: 'HBHA1011', term: '2023-1', grade: 'F', credits: 3 },
    { code: 'HBHA1011', term: '2024-1', grade: 'F', credits: 3 },
  ], ctx);
  assert.equal(b.gpa?.cr, 6);
  assert.equal(b.gpa?.gpa, 2);
});
