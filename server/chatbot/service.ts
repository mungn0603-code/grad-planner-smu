/**
 * 학사 챗봇 질의 오케스트레이터 (0단계 지정답 → 1단계 검색+게이트 → 2단계 LLM+출처 검증 → 비식별 로깅).
 *
 * 왜 별도 서비스 모듈로 뒀나:
 * - HTTP 계층(api/chat.ts)과 완전히 분리해, 테스트에서 가짜 Embedder/ChatRepo/LlmClient를 주입해
 *   네트워크 없이 모든 분기(지정답·거절·되묻기·환각 강제 거절·비동의 개인질문 안내)를 결정론적으로 검증할 수 있다.
 */
import {
  bigrams,
  buildPrompts,
  evaluateSearchGate,
  extractQueryHints,
  maskStudentNumbers,
  PERSONAL_REFUSE_MESSAGE,
  REFUSE_MESSAGE,
  verifyLlmOutput,
} from './gate.ts';
import {
  DEFAULT_THRESHOLDS,
  sanitizeStudentSummary,
  type ChatAskInput,
  type ChatAskResponse,
  type ChatRepo,
  type Embedder,
  type GateThresholds,
  type LlmClient,
} from './types.ts';

export interface ChatServiceDeps {
  embedder: Embedder;
  repo: ChatRepo;
  llm: LlmClient;
  deptNames: readonly string[];
  deptToCollege?: Record<string, string>;
  thresholds?: Partial<GateThresholds>;
}

const NO_CONSENT_PERSONAL_MSG =
  '내 졸업현황 기반 답변은 "내 졸업현황 포함해 시작"에 동의해 주셔야 안내할 수 있어요. 마이페이지나 챗봇 상단 설정에서 공유를 켜시거나, 학교 규정 질문으로 다시 물어봐 주세요.';

const LLM_FALLBACK_MSG =
  '지금은 AI 답변 요청이 몰려 요약 답변을 만들지 못했어요. 대신 질문과 가장 관련 높은 학교 규정·공지 원문을 바로 찾아 드렸어요.';

export async function handleChatAsk(
  input: ChatAskInput,
  deps: ChatServiceDeps,
): Promise<ChatAskResponse> {
  const tStart = performance.now();
  const question = input.question.trim().slice(0, 500);
  const studentSummary = sanitizeStudentSummary(input.studentSummary);
  const th: GateThresholds = { ...DEFAULT_THRESHOLDS, ...deps.thresholds };
  const hints = extractQueryHints(question, deps.deptNames, studentSummary);
  const collegeHint = hints.dept ? (deps.deptToCollege?.[hints.dept] ?? null) : null;
  const safeQuestionLog = maskStudentNumbers(question);

  // 비동의 상태("규정만 질문하기")에서 내 개인 졸업현황만 직접 물으면 안내 반환(규정 질문이 섞이면 규정 검색으로 보낸다)
  if (!studentSummary && hints.personalOnly && hints.conceptIds.length === 0) {
    return {
      mode: 'clarify',
      answer: NO_CONSENT_PERSONAL_MSG,
      citations: [],
      latencyMs: { total: Math.round(performance.now() - tStart) },
    };
  }

  // 1. 질문 임베딩 (Workers AI bge-m3)
  const tEmb = performance.now();
  const embedding = await deps.embedder.embed(question);
  const embedMs = Math.round(performance.now() - tEmb);

  // 2. 0단계: 담당자 지정 답(curated_answers) 우선 매칭 (LLM 호출 0회)
  const tSearch = performance.now();
  const curated = input.selectedDocId
    ? null
    : await deps.repo.matchCurated(embedding, hints.dept, th.curatedCos);
  if (curated) {
    const searchMs = Math.round(performance.now() - tSearch);
    const total = Math.round(performance.now() - tStart);
    const citations = curated.docId
      ? [{ id: 'C1', docId: curated.docId, title: curated.docTitle, url: curated.docUrl, category: '담당자 안내', yearsLabel: '전체' }]
      : [];
    const logId = await deps.repo.insertLog({
      question: safeQuestionLog,
      mode: 'curated',
      topCos: curated.cosineSim,
      gapCos: null,
      topBm25: null,
      chunkIds: [],
      docIds: curated.docId ? [curated.docId] : [],
      model: 'curated',
      latencyMs: { embed: embedMs, search: searchMs, total },
      collegeHint,
      deptHint: hints.dept,
      yearHint: hints.year,
    }).catch(() => null);
    return {
      mode: 'curated',
      answer: curated.answer,
      citations,
      logId: logId ?? undefined,
      latencyMs: { embed: embedMs, search: searchMs, total },
    };
  }

  // 3. 1단계: 단일 DB RPC 하이브리드 + 온톨로지 검색
  const chunks = await deps.repo.matchChunks({
    embedding,
    queryTerms: bigrams(question),
    conceptIds: [...hints.conceptIds, ...hints.entityIds],
    year: hints.year,
    dept: hints.dept,
    selectedDocId: input.selectedDocId ?? null,
    limit: 8,
  });
  const searchMs = Math.round(performance.now() - tSearch);

  // 동의 상태의 내 현황 질문은 규정 문서와 유사도가 낮아도 졸업현황 요약으로 답할 수 있으므로 1차 선차단·되묻기를 건너뛴다.
  // (실측 2026-12-12: '사표 나 몇 학점이야'·'내 사고와 표현 성적 확인해줘'가 규정 검색 단계에서 거절·되묻기로 끝남)
  const personalRoute = studentSummary !== null && hints.asksPersonalStatus;
  const searched = evaluateSearchGate(question, chunks, th, input.selectedDocId);
  const gate = personalRoute && searched.action !== 'generate'
    ? { ...searched, action: 'generate' as const, clarifyOptions: undefined }
    : searched;
  const chunkIds = chunks.map(c => c.chunkId);
  const docIds = [...new Set(chunks.map(c => c.docId))];

  if (gate.action === 'refuse') {
    const total = Math.round(performance.now() - tStart);
    const logId = await deps.repo.insertLog({
      question: safeQuestionLog,
      mode: 'refuse',
      topCos: gate.topCos,
      gapCos: gate.gapCos,
      topBm25: gate.topBm25,
      chunkIds,
      docIds,
      model: null,
      latencyMs: { embed: embedMs, search: searchMs, total },
      collegeHint,
      deptHint: hints.dept,
      yearHint: hints.year,
    }).catch(() => null);
    return {
      mode: 'refuse',
      answer: REFUSE_MESSAGE,
      citations: [],
      logId: logId ?? undefined,
      latencyMs: { embed: embedMs, search: searchMs, total },
    };
  }

  if (gate.action === 'clarify') {
    const total = Math.round(performance.now() - tStart);
    const logId = await deps.repo.insertLog({
      question: safeQuestionLog,
      mode: 'clarify',
      topCos: gate.topCos,
      gapCos: gate.gapCos,
      topBm25: gate.topBm25,
      chunkIds,
      docIds,
      model: null,
      latencyMs: { embed: embedMs, search: searchMs, total },
      collegeHint,
      deptHint: hints.dept,
      yearHint: hints.year,
    }).catch(() => null);
    return {
      mode: 'clarify',
      answer: '질문이 여러 규정에 걸쳐 있어요. 아래 주제 중 궁금한 항목을 골라 주세요.',
      citations: [],
      clarifyOptions: gate.clarifyOptions,
      logId: logId ?? undefined,
      latencyMs: { embed: embedMs, search: searchMs, total },
    };
  }

  // 4. 2단계: LLM 생성 + 출처 서버 재검증 (장애·한도 소진 시 상위 3개 규정 링크로 우아하게 대체)
  const { systemPrompt, userPrompt } = buildPrompts(question, chunks, studentSummary);
  const tLlm = performance.now();
  let llmRes: { text: string; model: string } | null = null;
  try {
    llmRes = await deps.llm.generate(systemPrompt, userPrompt);
  } catch (err) {
    llmRes = null;
    // 불변식(ADR 0009·0035): 질문 원문·학적 요약·개인정보는 로그에 넣지 않는다. 사유는 어댑터가 만든 모델·상태·시간만.
    const reason = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    console.warn('chat llm fallback', reason, `${Math.round(performance.now() - tLlm)}ms`);
  }
  const llmMs = Math.round(performance.now() - tLlm);

  if (!llmRes) {
    const seen = new Set<number>();
    const topCitations = chunks
      .filter(c => {
        if (seen.has(c.docId)) return false;
        seen.add(c.docId);
        return true;
      })
      .slice(0, 3)
      .map((c, idx) => ({
        id: `C${idx + 1}`,
        docId: c.docId,
        title: c.docTitle,
        url: c.docUrl,
        category: c.category,
        yearsLabel: c.yearsLabel,
      }));
    const total = Math.round(performance.now() - tStart);
    const logId = await deps.repo.insertLog({
      question: safeQuestionLog,
      mode: 'answer',
      topCos: gate.topCos,
      gapCos: gate.gapCos,
      topBm25: gate.topBm25,
      chunkIds,
      docIds: topCitations.map(c => c.docId),
      model: 'fallback:links',
      latencyMs: { embed: embedMs, search: searchMs, llm: llmMs, total },
      collegeHint,
      deptHint: hints.dept,
      yearHint: hints.year,
    }).catch(() => null);
    return {
      mode: 'answer',
      answer: LLM_FALLBACK_MSG,
      citations: topCitations,
      fallbackLinksOnly: true,
      logId: logId ?? undefined,
      latencyMs: { embed: embedMs, search: searchMs, llm: llmMs, total },
    };
  }

  // 출처 0개 예외는 내 졸업현황이 있고 실제로 개인 현황을 물은 질문일 때만 허용
  const checked = verifyLlmOutput(llmRes.text, chunks, personalRoute);
  // 내 현황 질문의 거절은 규정 문의 안내 대신 무엇을 물을 수 있는지 알려 준다
  const verified = personalRoute && checked.mode === 'refuse'
    ? { ...checked, answer: PERSONAL_REFUSE_MESSAGE }
    : checked;
  const total = Math.round(performance.now() - tStart);

  const logId = await deps.repo.insertLog({
    question: safeQuestionLog,
    mode: verified.mode,
    topCos: gate.topCos,
    gapCos: gate.gapCos,
    topBm25: gate.topBm25,
    chunkIds,
    docIds: verified.citations.length > 0 ? verified.citations.map(c => c.docId) : docIds,
    model: llmRes.model,
    latencyMs: { embed: embedMs, search: searchMs, llm: llmMs, total },
    collegeHint,
    deptHint: hints.dept,
    yearHint: hints.year,
  }).catch(() => null);

  return {
    mode: verified.mode,
    answer: verified.answer,
    citations: verified.citations,
    logId: logId ?? undefined,
    latencyMs: { embed: embedMs, search: searchMs, llm: llmMs, total },
  };
}
