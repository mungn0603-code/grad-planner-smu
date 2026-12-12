/**
 * 내 현황 질문 회귀 테스트 (ADR 0049).
 * 2026-12-12 운영 로그에서 거절된 실제 질문('사표 나 몇 학점이야', '내 사표 성적 어떻게 돼' 등)을 고정해 다시 깨지지 않게 한다.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { answerCourseQuestion, autoInitials, matchCourses, type LocalCourse } from './chat-local.ts';
import { detectPersonal, PERSONAL_REFUSE_MESSAGE } from '../server/chatbot/gate.ts';
import { handleChatAsk, type ChatServiceDeps } from '../server/chatbot/service.ts';
import type { RetrievedChunk, StudentSummary } from '../server/chatbot/types.ts';

const records: LocalCourse[] = [
  { name: '사고와표현', credits: 3, term: '2024-1', grade: 'A+', category: '교양필수', planned: false },
  { name: '법학의세계', credits: 3, term: '2024-2', grade: 'B0', category: '교양선택', planned: false },
  { name: '캡스톤디자인Ⅰ(그린화학공학)', credits: 3, term: '2026-1', category: '전공필수', planned: true },
  { name: '캡스톤디자인Ⅱ(그린화학공학)', credits: 3, term: '2026-2', category: '전공필수', planned: true },
  { name: '일반화학및연습I', credits: 3, term: '2024-1', grade: 'F', category: '전공기초', planned: false, excluded: 'retake' },
  { name: '일반화학및연습I', credits: 3, term: '2025-S', grade: 'B+', category: '전공기초', planned: false },
];

describe('브라우저 과목 질문 답변 (chat-local)', () => {
  it('와·과·의로 나뉘는 과목명은 첫 글자 줄임말을 자동으로 만든다', () => {
    assert.equal(autoInitials('사고와표현'), '사표');
    assert.equal(autoInitials('법학의세계'), '법세');
    assert.equal(autoInitials('생활과학'), null); // '학' 한 글자 조각은 만들지 않는다
  });

  it('운영 로그에서 거절됐던 질문에 내 기록으로 답한다', () => {
    for (const q of ['사표 나 몇 학점이야', '내 사표 성적 어떻게 돼', '내 사고와 표현 성적 확인해줘', '법세 성적 뭐야']) {
      const a = answerCourseQuestion(q, records);
      assert.ok(a, q);
    }
    assert.match(answerCourseQuestion('사표 나 몇 학점이야', records)!, /3학점.*A\+/);
    assert.match(answerCourseQuestion('법세 성적 뭐야', records)!, /B0/);
  });

  it('캡스톤·캡디와 번호를 알아듣는다', () => {
    assert.equal(matchCourses('캡스톤 언제 들어?', records).courses.length, 2);
    assert.equal(matchCourses('캡디2 학점', records).courses[0].name, '캡스톤디자인Ⅱ(그린화학공학)');
    assert.equal(matchCourses('캡스톤 1 성적', records).courses[0].name, '캡스톤디자인Ⅰ(그린화학공학)');
    assert.match(answerCourseQuestion('내 캡디1 성적', records)!, /수강 예정/);
  });

  it('재수강으로 빠진 기록과 새 기록을 함께 보여 준다', () => {
    const a = answerCourseQuestion('일반화학및연습 내 성적', records)!;
    assert.match(a, /2과목/);
    assert.match(a, /재수강/);
  });

  it('규정·방법 질문과 기록에 없는 일반 과목 질문은 서버로 넘긴다', () => {
    assert.equal(answerCourseQuestion('캡스톤을 2까지 들어야하는걸로 알고잇는데 안들어도 되는거야?', records), null);
    assert.equal(answerCourseQuestion('사표 재수강 가능해?', records), null);
    assert.equal(answerCourseQuestion('나 일반화학 F 받았는데 재수강하면 성적 어떻게 돼?', records), null);
    assert.equal(answerCourseQuestion('내 졸업까지 몇 학점 남았어?', records), null);
    assert.equal(answerCourseQuestion('휴학 최대 몇 학기야', records), null);
  });

  it('줄임말로 짚은 과목이 내 기록에 없으면 없다고 답한다', () => {
    const a = answerCourseQuestion('내 사표 성적', records.slice(1));
    assert.match(a!, /사고와표현.*찾지 못했어요/);
  });
});

describe('서버 내 현황 판정·경로 (gate·service)', () => {
  it('detectPersonal(): 1인칭·현황 문구는 잡고, 규정 질문은 개인 단독으로 보지 않는다', () => {
    assert.equal(detectPersonal('사표 나 몇 학점이야').asksPersonalStatus, true);
    assert.equal(detectPersonal('내 사표 성적 어떻게 돼').asksPersonalStatus, true);
    assert.equal(detectPersonal('졸업까지 몇 학점 남았어?').personalOnly, true);
    assert.equal(detectPersonal('나 이대로 졸업할 수 있어?').personalOnly, true);
    // 규정 질문: 1인칭 없음 → 개인 아님 (예전에는 '졸업할 수 있'만으로 개인 질문으로 잡혀 비동의 안내가 나갔다)
    assert.deepEqual(detectPersonal('조기졸업할 수 있는 조건이 뭐야?'), { asksPersonalStatus: false, personalOnly: false });
    assert.deepEqual(detectPersonal('휴학은 최대 몇 학기까지 할 수 있나요?'), { asksPersonalStatus: false, personalOnly: false });
    // 1인칭 + 규정 → 섞인 질문: 개인 단독은 아님
    assert.deepEqual(detectPersonal('저 학점포기 신청 방법 알려주세요'), { asksPersonalStatus: true, personalOnly: false });
  });

  const summary: StudentSummary = {
    catalogYear: 2024, dept: '그린화학공학과', majorSystem: '심화전공', extraPrograms: [], admission: 'freshman', gpa: 3.6,
    requirements: [{ label: '전공', have: 40, done: 30, need: 60, ok: false, kind: 'credits' }],
  };
  const lowChunk: RetrievedChunk = {
    chunkId: 1, docId: 1, docKey: 'k', docTitle: '학사에 관한 규정', docUrl: 'https://rule.smu.ac.kr/x', category: '01_학칙규정',
    dept: '전체', yearsLabel: '전체', prefix: '', content: '규정', cosineSim: 0.45, bm25Score: 1, graphScore: 0, rrfScore: 0.01,
  };
  const deps = (llmText: string, calls: { n: number }): ChatServiceDeps => ({
    deptNames: ['그린화학공학과'],
    embedder: { async embed() { return [0]; } },
    repo: {
      async matchCurated() { return null; },
      async matchChunks() { return [lowChunk]; },
      async insertLog() { return 1; },
      async setFeedback() {},
    },
    llm: { async generate() { calls.n += 1; return { text: llmText, model: 'test' }; } },
  });

  it('동의 상태의 내 현황 질문은 규정 유사도가 낮아도(0.45) 선차단하지 않고 요약으로 답한다', async () => {
    const calls = { n: 0 };
    const res = await handleChatAsk(
      { question: '나 졸업까지 전공 몇 학점 남았어?', studentSummary: summary },
      deps('{"mode":"answer","answer":"전공 **30학점** 부족해요.","citations":[],"uses_student_summary":true}', calls),
    );
    assert.equal(calls.n, 1);
    assert.equal(res.mode, 'answer');
    assert.match(res.answer, /30학점/);
  });

  it('같은 질문이라도 일반 규정 질문이면 예전처럼 1차에서 거절한다', async () => {
    const calls = { n: 0 };
    const res = await handleChatAsk({ question: '오늘 학식 뭐야?', studentSummary: summary }, deps('{}', calls));
    assert.equal(calls.n, 0);
    assert.equal(res.mode, 'refuse');
  });

  it('내 현황 질문을 AI가 거절하면 규정 문의 안내 대신 물을 수 있는 방법을 알려 준다', async () => {
    const calls = { n: 0 };
    const res = await handleChatAsk(
      { question: '내 사표 성적 어떻게 돼', studentSummary: summary },
      deps('{"mode":"refuse","answer":"","citations":[],"uses_student_summary":false}', calls),
    );
    assert.equal(res.mode, 'refuse');
    assert.equal(res.answer, PERSONAL_REFUSE_MESSAGE);
  });

  it('비동의 상태에서 규정이 섞인 1인칭 질문은 공유 안내 대신 규정 검색으로 보낸다', async () => {
    const calls = { n: 0 };
    const res = await handleChatAsk({ question: '저 학점포기 신청 방법 알려주세요', studentSummary: null }, deps('{}', calls));
    assert.doesNotMatch(res.answer, /동의/);
  });
});

describe('졸업요건 요약 펼치기 (chat-summary)', () => {
  it('이름 없는 묶음 안의 졸업 학점·전공·교양을 꺼내고, 기준 0 항목은 빼고, 다전공에는 이름을 붙인다', async () => {
    const { flattenRequirements } = await import('./chat-summary.ts');
    const tree = {
      id: 'green', kind: 'all' as const, ok: false, have: 0, done: 0, need: 2, children: [
        { id: 'primary', kind: 'all' as const, ok: false, have: 1, done: 1, need: 3, children: [
          { id: 'total', label: '졸업 학점', kind: 'credits' as const, ok: false, have: 67, done: 55, need: 130 },
          { id: 'major', label: '전공', kind: 'credits' as const, ok: false, have: 59, done: 47, need: 75 },
          { id: 'ext', label: '다전공·부전공', kind: 'credits' as const, ok: true, have: 0, done: 0, need: 0 },
        ] },
        { id: 'gearea', label: '교양 필수 영역', kind: 'all' as const, ok: false, have: 0, done: 0, need: 3 },
      ],
    };
    const second = { id: 'sw', kind: 'all' as const, ok: false, have: 0, done: 0, need: 1, children: [
      { id: 'major', label: '전공', kind: 'credits' as const, ok: false, have: 9, done: 9, need: 36 },
    ] };
    const out = flattenRequirements(
      [{ id: 'green', role: 'primary', result: tree }, { id: 'sw', role: 'second', result: second }],
      id => (id === 'sw' ? '소프트웨어학과' : id),
    );
    assert.deepEqual(out.map(r => r.label), ['교양 필수 영역', '소프트웨어학과: 전공', '졸업 학점', '전공']);
    assert.equal(out.find(r => r.label === '졸업 학점')?.done, 55);
    assert.equal(flattenRequirements([{ id: 'green', role: 'primary', result: tree }], x => x, 2).length, 2);
  });
});
