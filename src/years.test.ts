// 이수 현황 학년 열 묶기(byYear): 두 정규학기마다 한 학년, 계절학기는 앞 학년, 편입은 3학년부터, 학기 미정은 끝
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byYear } from './years.ts';

test('byYear: 학년 열 묶기', () => {
  const cols = byYear(['2022-1', '2022-S', '2022-2', '2023-1', '2024-1', ''], false);
  assert.deepEqual(cols, [
    { label: '1학년', terms: ['2022-1', '2022-S', '2022-2'] },
    { label: '2학년', terms: ['2023-1', '2024-1'] }, // 2023-2 휴학: 과목 없는 학기는 세지 않는다
    { label: '학기 미정', terms: [''] },
  ]);
  assert.deepEqual(byYear(['2025-1', '2025-2', '2026-1'], true).map(c => c.label), ['3학년', '4학년']);
});
