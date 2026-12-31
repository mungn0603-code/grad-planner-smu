/**
 * 학사 챗봇 공용 타입 · 포트 인터페이스(Port) · 익명 졸업요약 정제기.
 *
 * 왜 이렇게 나눴나 (ADR 0046):
 * - 외부 연동 3곳(임베딩·LLM·DB)을 얇은 인터페이스로 분리해, 현재(Vercel + Workers AI REST + OpenRouter :free)에서
 *   학교 정식 도입 시(Cloudflare Workers 바인딩 + Supabase Pro + 엔터프라이즈 LLM) 어댑터만 교체하고 핵심 로직을 무수정 이전한다.
 * - 브라우저는 개인식별정보(학번·이름·과목별 성적)를 뺀 StudentSummary만 보내며, 서버는 크기·필드를 화이트리스트로 정제하고 저장하지 않는다(ADR 0009·0035).
 */

export type ReplyMode = 'curated' | 'answer' | 'clarify' | 'refuse';

/** 졸업요건 항목 단위 (engine/types.ts Result.kind 계약과 동일) */
export type StudentReqKind = 'credits' | 'courses' | 'all' | 'check';
export const STUDENT_REQ_KINDS: readonly StudentReqKind[] = ['credits', 'courses', 'all', 'check'];

/** 브라우저가 계산한 졸업요건 요약 (개인식별정보·과목 목록 원천 배제) */
export interface StudentReqSummary {
  label: string;
  have: number;
  done: number;
  need: number;
  ok: boolean | null;
  /** 단위 정보. 구 클라이언트는 보내지 않으므로 선택 필드 */
  kind?: StudentReqKind;
}

export interface StudentSummary {
  catalogYear: number;
  dept: string;
  majorSystem: string;
  extraPrograms: string[];
  admission: 'freshman' | 'transfer' | 'bachelor';
  gpa?: number;
  requirements: StudentReqSummary[];
}

export interface ChatAskInput {
  question: string;
  studentSummary?: StudentSummary | null;
  selectedDocId?: number | null;
}

export interface RetrievedChunk {
  chunkId: number;
  docId: number;
  docKey: string;
  docTitle: string;
  docUrl: string;
  category: string;
  dept: string;
  yearsLabel: string;
  prefix: string;
  content: string;
  cosineSim: number;
  bm25Score: number;
  graphScore: number;
  rrfScore: number;
}

export interface CuratedHit {
  curatedId: number;
  question: string;
  answer: string;
  docId: number | null;
  docTitle: string;
  docUrl: string;
  cosineSim: number;
}

export interface CitationLink {
  id: string;        // 'C1', 'C2', ...
  docId: number;
  title: string;
  url: string;
  category: string;
  yearsLabel: string;
}

export interface ClarifyOption {
  docId: number;
  title: string;
  category: string;
  yearsLabel: string;
}

export interface ChatAskResponse {
  mode: ReplyMode;
  answer: string;
  citations: CitationLink[];
  clarifyOptions?: ClarifyOption[];
  logId?: number;
  logToken?: string; // 피드백 조작 방지용 서명(api/chat.ts에서 부착)
  fallbackLinksOnly?: boolean; // 무료 AI 장애·한도 소진 시 검색 상위 규정 링크로 대체됨
  latencyMs: {
    embed?: number;
    search?: number;
    llm?: number;
    total: number;
  };
}

/** 3단계 판정 임계값 — M1 실측(docs/reports/m1-chatbot-search-benchmark.md) 기준 기본값 */
export interface GateThresholds {
  curatedCos: number;     // 0단계 담당자 지정 답 매칭 기준 (초기 0.88)
  refuseCos: number;      // 1단계 범위 밖 즉시 거절 기준 (실측 0.52: 정상 오거절 0, OOD 63.3% 선차단)
  clarifyCos: number;     // 1단계 애매함 되묻기 상한. refuseCos와 같으면 유사도만으로는 되묻지 않는다 (ADR 0057)
  clarifyGap: number;     // 1·2위 문서 코사인 격차 모호 기준 (실측 0.015: 모호 질문 8/10 포착)
  clarifyMaxLen: number;  // 짧은 모호 질문 길이 기준 (10자, ADR 0057)
}

export const DEFAULT_THRESHOLDS: GateThresholds = {
  curatedCos: 0.88,
  refuseCos: 0.52,
  clarifyCos: 0.52,
  clarifyGap: 0.015,
  clarifyMaxLen: 10,
};

/** ── 외부 연동 포트 인터페이스 (Web Standard 비종속) ── */
export interface Embedder {
  embed(text: string): Promise<number[]>;
}

export interface LlmResult {
  text: string;
  model: string;
}

export interface LlmClient {
  generate(systemPrompt: string, userPrompt: string): Promise<LlmResult>;
}

export interface ChatSearchParams {
  embedding: number[];
  queryTerms: string[];
  conceptIds: string[];
  year: number | null;
  dept: string | null;
  selectedDocId: number | null;
  limit: number;
}

export interface ChatLogEntry {
  question: string;
  mode: ReplyMode;
  topCos: number | null;
  gapCos: number | null;
  topBm25: number | null;
  chunkIds: number[];
  docIds: number[];
  model: string | null;
  latencyMs: Record<string, number>;
  collegeHint: string | null;
  deptHint: string | null;
  yearHint: number | null;
}

export interface ChatRepo {
  matchCurated(embedding: number[], dept: string | null, threshold: number): Promise<CuratedHit | null>;
  matchChunks(params: ChatSearchParams): Promise<RetrievedChunk[]>;
  insertLog(entry: ChatLogEntry): Promise<number | null>;
  setFeedback(logId: number, feedback: 1 | -1): Promise<void>;
}

/**
 * 클라이언트에서 넘어온 studentSummary를 화이트리스트 필드만 남겨 정제한다.
 * 불변식: 이름·학번·과목목록 등 미지정 필드는 통과할 수 없고, 문자열 길이와 배열 크기를 제한해 프롬프트 주입/과대 입력을 막는다.
 */
const clip = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/[\r\n<>]+/g, ' ').trim().slice(0, max) : '';

const numOr = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

export function sanitizeStudentSummary(raw: unknown): StudentSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const year = Math.trunc(numOr(r.catalogYear, 0));
  const dept = clip(r.dept, 40);
  if (year < 2010 || year > 2035 || !dept) return null;

  const adm = r.admission === 'transfer' || r.admission === 'bachelor' ? r.admission : 'freshman';
  const majorSystem = clip(r.majorSystem, 30) || '심화전공';
  const extraPrograms = Array.isArray(r.extraPrograms)
    ? r.extraPrograms.slice(0, 6).map(x => clip(x, 40)).filter(Boolean)
    : [];
  const gpaRaw = typeof r.gpa === 'number' && Number.isFinite(r.gpa) && r.gpa >= 0 && r.gpa <= 4.5
    ? Math.round(r.gpa * 100) / 100
    : undefined;

  const requirements: StudentReqSummary[] = Array.isArray(r.requirements)
    ? r.requirements.slice(0, 24).map(item => {
        const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        const kind = STUDENT_REQ_KINDS.find(k => k === o.kind);
        return {
          label: clip(o.label, 40),
          have: numOr(o.have, 0),
          done: numOr(o.done, 0),
          need: numOr(o.need, 0),
          ok: typeof o.ok === 'boolean' ? o.ok : null,
          ...(kind ? { kind } : {}),
        };
      }).filter(x => x.label.length > 0)
    : [];

  return { catalogYear: year, dept, majorSystem, extraPrograms, admission: adm, gpa: gpaRaw, requirements };
}
