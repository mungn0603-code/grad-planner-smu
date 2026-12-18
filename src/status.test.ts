// 화면 4상태·부분 합계 헤더·추천 요건 태그·챗봇 학적 변경 감지 단위 테스트(ADR 0049)
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { areaHeadText, bucketOf, formatStamp, isStaleTurn, reasonTags, summaryFingerprint } from './status.ts';
import type { StudentSummary } from '../server/chatbot/types.ts';

describe('bucketOf & areaHeadText (4상태 · 부분 합계)', () => {
  it('충족·수강 중 충족 가정·부족·입력 필요 4상태를 정확히 분리한다', () => {
    assert.equal(bucketOf({ ok: true, done: 15, need: 15 }), 'ok');
    assert.equal(bucketOf({ ok: true, done: 12, need: 15 }), 'pending');
    assert.equal(bucketOf({ ok: false, done: 9, need: 15 }), 'bad');
    assert.equal(bucketOf({ ok: null, done: 0, need: 1 }), 'null');
  });

  it('영역 헤더는 미입력·수강 중 가정을 모두 충족으로 덮지 않는다', () => {
    assert.equal(areaHeadText([{ ok: true, done: 15, need: 15 }]), '모두 충족');
    assert.equal(areaHeadText([{ ok: true, done: 12, need: 15 }, { ok: true, done: 15, need: 15 }]), '수강 중 포함 충족');
    assert.equal(areaHeadText([{ ok: true, done: 15, need: 15 }, { ok: null, done: 0, need: 1 }]), '미입력 1개');
    assert.equal(areaHeadText([{ ok: false, done: 6, need: 15 }, { ok: null, done: 0, need: 1 }]), '1개 부족');
  });
});

describe('reasonTags (추천 과목 채우는 요건 태그)', () => {
  const labels = new Map<string, string>([
    ['total', '졸업 학점'],
    ['chem.total', '졸업 학점'],
    ['chem.deep', '전공심화'],
    ['chem.ge_bal', '균형교양'],
    ['sec.major', '정보보안공학과 전공'],
    ['major', '전공'],
  ]);

  it('구체 요건이 있으면 total을 빼고 최대 2개 + 나머지 개수로 정리한다', () => {
    assert.deepEqual(
      reasonTags(['chem.total', 'chem.deep', 'chem.ge_bal', 'sec.major'], undefined, labels),
      { shown: ['전공심화', '균형교양'], extra: 1 },
    );
  });

  it('구체 요건이 없고 total만 있으면 졸업 학점을 그대로 보여 준다', () => {
    assert.deepEqual(reasonTags(['chem.total'], ['total'], labels), { shown: ['졸업 학점'], extra: 0 });
  });

  it('프로그램별 키를 우선 조회해 주전공과 다전공 라벨을 구분한다', () => {
    assert.deepEqual(reasonTags(['sec.major'], ['major'], labels), { shown: ['정보보안공학과 전공'], extra: 0 });
  });
});

describe('summaryFingerprint & isStaleTurn (챗봇 학적 변경 감지)', () => {
  const base: StudentSummary = {
    catalogYear: 2024,
    dept: '그린화학공학과',
    majorSystem: '심화전공',
    extraPrograms: [],
    admission: 'freshman',
    gpa: 3.85,
    requirements: [{ label: '전공심화', have: 12, done: 12, need: 15, ok: false }],
  };

  it('과목·전공·평점이 바뀌면 지문이 달라져 이전 답변을 변경 전으로 표시한다', () => {
    const k1 = summaryFingerprint(base);
    const k2 = summaryFingerprint({ ...base, requirements: [{ label: '전공심화', have: 15, done: 12, need: 15, ok: true }] });
    assert.ok(k1 && k2);
    assert.notEqual(k1, k2);
    assert.equal(isStaleTurn({ usedSummary: true, summaryKey: k1 }, k1), false);
    assert.equal(isStaleTurn({ usedSummary: true, summaryKey: k1 }, k2), true);
    // 규정만 질문한 답변은 학적이 바뀌어도 낡음 표시를 붙이지 않는다
    assert.equal(isStaleTurn({ usedSummary: false, summaryKey: null }, k2), false);
  });

  it('formatStamp는 절대 시각(YYYY-MM-DD HH:mm)을 만든다', () => {
    assert.equal(formatStamp(new Date(2026, 11, 17, 9, 5)), '2026-12-17 09:05');
  });
});
