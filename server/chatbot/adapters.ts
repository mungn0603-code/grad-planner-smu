/**
 * 학사 챗봇 외부 연동 어댑터 (Web Standard fetch 기반, Node 전용 API 미사용).
 *
 * 왜 어댑터를 분리했나 (ADR 0046 결정 1):
 * - 현재(Vercel + Cloudflare Workers AI REST + OpenRouter :free + Supabase REST)와
 *   학교 도입 시(Cloudflare Workers AI 바인딩 + Supabase Pro + 엔터프라이즈 LLM)의 차이를 이 파일 1곳으로 격리한다.
 */
import type { Env } from '../smul/store.ts';
import type {
  ChatLogEntry,
  ChatRepo,
  ChatSearchParams,
  CuratedHit,
  Embedder,
  LlmClient,
  LlmResult,
  RetrievedChunk,
} from './types.ts';

/** 1. Cloudflare Workers AI @cf/baai/bge-m3 REST 어댑터 (L2 정규화 포함) */
export function createWorkersAiEmbedder(e: Env): Embedder {
  const accountId = e.CF_ACCOUNT_ID;
  const token = e.CF_API_TOKEN;
  if (!accountId || !token) throw new Error('CF_ACCOUNT_ID / CF_API_TOKEN missing');

  return {
    async embed(text: string): Promise<number[]> {
      const r = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/baai/bge-m3`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(8000),
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ text: [text] }),
        },
      );
      if (!r.ok) throw new Error(`cf_embed ${r.status}`);
      const j = (await r.json()) as { result?: { data?: number[][] } };
      const vec = j.result?.data?.[0];
      if (!vec || vec.length !== 1024) throw new Error('cf_embed invalid vector');
      const norm = Math.hypot(...vec) || 1;
      return vec.map(x => x / norm);
    },
  };
}

/** 2. LLM 어댑터 — Gemini 하위 모델(1차 기본) 또는 OpenRouter(대체) OpenAI 호환 호출 */
const DEFAULT_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
];

/** verifyLlmOutput()이 읽는 답 형식 */
const ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    mode: { type: 'string', enum: ['answer', 'refuse'] },
    answer: { type: 'string' },
    citations: { type: 'array', items: { type: 'string' } },
    uses_student_summary: { type: 'boolean' },
  },
  required: ['mode', 'answer', 'citations', 'uses_student_summary'],
};

const DEFAULT_OPENROUTER_MODELS = [
  'google/gemma-3-27b-it:free',
  'meta-llama/llama-3.3-70b-instruct:free',
];

interface OpenAiCompatOptions {
  extraHeaders?: Record<string, string>;
  /** 공급자별 요청 본문 파라미터 (예: Gemini reasoning_effort, response_format) */
  extraBody?: Record<string, unknown>;
  /** 요청 1회 최대 시간 */
  timeoutMs?: number;
  /** 체인 전체(모델 2개 + 400 재시도) 공용 마감 시간. 함수가 먼저 끊겨 원문 링크 대체 응답을 못 보내는 일을 막는다 */
  totalTimeoutMs?: number;
  maxTokens?: number;
}

/** 남은 예산이 이보다 적으면 다음 모델·재시도를 시작하지 않는다 */
const MIN_ATTEMPT_MS = 1_500;

function createOpenAiCompatLlm(
  baseUrl: string,
  apiKey: string,
  chain: string[],
  {
    extraHeaders = {},
    extraBody = {},
    timeoutMs = 10_000,
    totalTimeoutMs = 12_000,
    maxTokens = 1024,
  }: OpenAiCompatOptions = {},
): LlmClient {
  const endpoint = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
  return {
    async generate(systemPrompt: string, userPrompt: string): Promise<LlmResult> {
      // 실패 사유는 모델명·HTTP 상태·finish_reason·소요시간만 남긴다 (응답 본문·프롬프트·키 금지)
      const fails: string[] = [];
      const deadline = performance.now() + totalTimeoutMs;
      const remaining = () => deadline - performance.now();
      const post = (model: string, bodyExtras: Record<string, unknown>, budgetMs: number) =>
        fetch(endpoint, {
          method: 'POST',
          signal: AbortSignal.timeout(Math.max(1, Math.round(Math.min(timeoutMs, budgetMs)))),
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
            ...extraHeaders,
          },
          body: JSON.stringify({
            model,
            temperature: 0.1,
            max_tokens: maxTokens,
            ...bodyExtras,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
          }),
        });

      for (const model of chain.slice(0, 2)) {
        if (remaining() < MIN_ATTEMPT_MS) {
          fails.push(`${model}:budget_exceeded`);
          break;
        }
        const t0 = performance.now();
        const elapsed = () => Math.round(performance.now() - t0);
        try {
          let r = await post(model, extraBody, remaining());
          // GEMINI_MODELS로 reasoning_effort 미지원 모델이 들어와 400이 나면 reasoning_effort를 빼고 1회 재시도한다
          if (r.status === 400 && 'reasoning_effort' in extraBody) {
            void r.body?.cancel();
            if (remaining() < MIN_ATTEMPT_MS) {
              fails.push(`${model}:http400:budget_exceeded:${elapsed()}ms`);
              break;
            }
            fails.push(`${model}:http400:retry-no-effort:${elapsed()}ms`);
            const { reasoning_effort: _omit, ...fallbackExtras } = extraBody;
            r = await post(model, fallbackExtras, remaining());
          } else if (r.status === 503 && remaining() >= MIN_ATTEMPT_MS) {
            // 503(서버 사용 불가)은 운영에서 약 1초 만에 돌아왔다. 같은 모델을 한 번만 더 부른다(#226)
            void r.body?.cancel();
            fails.push(`${model}:http503:retry:${elapsed()}ms`);
            r = await post(model, extraBody, remaining());
          }
          if (!r.ok) {
            void r.body?.cancel();
            fails.push(`${model}:http${r.status}:${elapsed()}ms`);
            continue;
          }
          const j = (await r.json()) as {
            choices?: { message?: { content?: string }; finish_reason?: string }[];
          };
          const finishReason = j.choices?.[0]?.finish_reason;
          const text = j.choices?.[0]?.message?.content?.trim();
          if (finishReason === 'length') {
            fails.push(`${model}:truncated:${elapsed()}ms`);
            continue;
          }
          if (!text) {
            fails.push(`${model}:empty(finish=${finishReason ?? 'none'}):${elapsed()}ms`);
            continue;
          }
          return { text, model };
        } catch (err) {
          const name = (err as { name?: string } | null)?.name;
          const reason = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : name || 'Error';
          fails.push(`${model}:${reason}:${elapsed()}ms`);
        }
      }
      throw new Error(`llm all failed [${fails.join(', ')}]`);
    },
  };
}

/** 환경 변수에 따라 Gemini(우선) 또는 OpenRouter LLM 어댑터를 생성한다 */
export function createLlmClient(e: Env): LlmClient {
  const pref = (e.LLM_PROVIDER ?? '').toLowerCase();
  const useGemini = pref === 'gemini' || (pref !== 'openrouter' && Boolean(e.GEMINI_API_KEY));

  if (useGemini) {
    if (!e.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY missing');
    const models = (e.GEMINI_MODELS ?? '').split(',').map(s => s.trim()).filter(Boolean);
    return createOpenAiCompatLlm(
      'https://generativelanguage.googleapis.com/v1beta/openai',
      e.GEMINI_API_KEY,
      models.length > 0 ? models : DEFAULT_GEMINI_MODELS,
      // 실측(2026-12-11): Gemini 3.5에서 'none'은 HTTP 400 미지원, 'minimal'이 내부 추론 0토큰으로 최저 지연.
      // 답 형식은 json_schema로 강제한다. json_object만으로는 글만 쓰거나 유니코드 표기가 깨진 답이 가끔 나와 거절됐다(2026-12-31, 612개 중 7개).
      {
        maxTokens: 1536,
        extraBody: {
          reasoning_effort: 'minimal',
          response_format: { type: 'json_schema', json_schema: { name: 'chat_answer', strict: true, schema: ANSWER_SCHEMA } },
        },
      },
    );
  }

  return createOpenRouterLlm(e);
}

export function createOpenRouterLlm(e: Env): LlmClient {
  const apiKey = e.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error('OPENROUTER_API_KEY missing');
  const models = (e.OPENROUTER_MODELS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  return createOpenAiCompatLlm(
    e.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
    apiKey,
    models.length > 0 ? models : DEFAULT_OPENROUTER_MODELS,
    {
      extraHeaders: {
        'http-referer': 'https://grad-planner-dusky.vercel.app',
        'x-title': 'grad-planner-smu-chatbot',
      },
    },
  );
}

/** 3. Supabase REST 어댑터 (service_role 전용 검색 RPC + 비식별 로그 저장) */
const toVecLiteral = (vec: number[]) => `[${vec.map(x => x.toFixed(6)).join(',')}]`;

export function createSupabaseChatRepo(e: Env): ChatRepo {
  const url = e.SUPABASE_URL;
  const key = e.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing');

  const call = async (path: string, init: RequestInit = {}) => {
    const r = await fetch(`${url}${path}`, {
      ...init,
      signal: AbortSignal.timeout(5000),
      headers: {
        apikey: key,
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!r.ok) throw new Error(`supabase ${path} ${r.status}`);
    const t = await r.text();
    return t ? JSON.parse(t) : null;
  };

  return {
    async matchCurated(embedding, dept, threshold): Promise<CuratedHit | null> {
      const rows = (await call('/rest/v1/rpc/match_chatbot_curated', {
        method: 'POST',
        body: JSON.stringify({
          p_query_emb: toVecLiteral(embedding),
          p_dept: dept,
          p_threshold: threshold,
        }),
      })) as Record<string, unknown>[] | null;
      const row = rows?.[0];
      if (!row) return null;
      return {
        curatedId: Number(row.curated_id),
        question: String(row.question ?? ''),
        answer: String(row.answer ?? ''),
        docId: row.doc_id != null ? Number(row.doc_id) : null,
        docTitle: String(row.doc_title ?? ''),
        docUrl: String(row.doc_url ?? ''),
        cosineSim: Number(row.cosine_sim ?? 0),
      };
    },

    async matchChunks(params: ChatSearchParams): Promise<RetrievedChunk[]> {
      const rows = (await call('/rest/v1/rpc/match_chatbot_chunks', {
        method: 'POST',
        body: JSON.stringify({
          p_query_emb: toVecLiteral(params.embedding),
          p_query_terms: params.queryTerms,
          p_concept_ids: params.conceptIds,
          p_year: params.year,
          p_dept: params.dept,
          p_selected_doc_id: params.selectedDocId,
          p_limit: params.limit,
        }),
      })) as Record<string, unknown>[] | null;
      return (rows ?? []).map(r => ({
        chunkId: Number(r.chunk_id),
        docId: Number(r.doc_id),
        docKey: String(r.doc_key ?? ''),
        docTitle: String(r.doc_title ?? ''),
        docUrl: String(r.doc_url ?? ''),
        category: String(r.category ?? ''),
        dept: String(r.dept ?? '전체'),
        yearsLabel: String(r.years_label ?? '전체'),
        prefix: String(r.prefix ?? ''),
        content: String(r.content ?? ''),
        cosineSim: Number(r.cosine_sim ?? 0),
        bm25Score: Number(r.bm25_score ?? 0),
        graphScore: Number(r.graph_score ?? 0),
        rrfScore: Number(r.rrf_score ?? 0),
      }));
    },

    async insertLog(entry: ChatLogEntry): Promise<number | null> {
      // 불변식: entry에는 학번·이름·졸업현황 등 개인정보 필드가 없다(ADR 0009·0035)
      const rows = (await call('/rest/v1/chatbot_logs', {
        method: 'POST',
        headers: { prefer: 'return=representation' },
        body: JSON.stringify({
          question: entry.question.slice(0, 500),
          mode: entry.mode,
          top_cos: entry.topCos,
          gap_cos: entry.gapCos,
          top_bm25: entry.topBm25,
          chunk_ids: entry.chunkIds,
          doc_ids: entry.docIds,
          model: entry.model,
          latency_ms: entry.latencyMs,
          college_hint: entry.collegeHint,
          dept_hint: entry.deptHint,
          year_hint: entry.yearHint,
        }),
      })) as { id: number }[] | null;
      return rows?.[0]?.id ?? null;
    },

    async setFeedback(logId: number, feedback: 1 | -1): Promise<void> {
      await call(`/rest/v1/chatbot_logs?id=eq.${Math.trunc(logId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ feedback }),
      });
    },
  };
}
