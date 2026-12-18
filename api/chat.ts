/**
 * 학사 챗봇 학생용 엔드포인트 (/api/chat, ADR 0046).
 *
 * POST { op: 'ask', question, studentSummary?, selectedDocId? }  → 즉답/되묻기/거절 응답
 * POST { op: 'feedback', logId, feedback: 1 | -1 }               → 👍/👎 기록
 *
 * 보안·운영 원칙:
 * - 기존 api/account.ts · api/smul.ts와 동일한 단일 오리진 Origin 검사 + 요청 본문 8KB 상한.
 * - 무료 LLM 한도 고갈 방어를 위해 기존 smul_try 저장소로 IP별 분당 5회 / 일 30회 쿼터를 건다.
 * - 학번·이름·졸업현황은 로그와 DB에 절대 기록하지 않는다(ADR 0009·0035).
 */
import { timingSafeEqual } from 'node:crypto';
import { env, hmac, inc, sameOrigin, type Env } from '../server/smul/store.ts';
import { user as authUser } from '../server/account.ts';
import {
  createLlmClient,
  createSupabaseChatRepo,
  createWorkersAiEmbedder,
} from '../server/chatbot/adapters.ts';
import { handleChatAsk } from '../server/chatbot/service.ts';
import deptNamesJson from '../data/smu-cheonan/dept-names.json' with { type: 'json' };

const json = (status: number, body: object) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

const MAX_BYTES = 8_192;
const MIN_LIMIT = 5;   // 사용자/IP당 분당 5회
const DAY_LIMIT = 30;  // 사용자/IP당 일일 30회

const PROGRAMS = deptNamesJson as { name: string; college?: string }[];
const DEPT_NAMES: string[] = PROGRAMS.map(p => p.name);
const DEPT_TO_COLLEGE: Record<string, string> = Object.fromEntries(
  PROGRAMS.filter(p => p.college).map(p => [p.name, p.college!]),
);

function clientIp(req: Request, e: Env): string {
  // Vercel이 덮어쓴 값만 믿는다(server/smul/limit.ts와 동일). 로컬·비-Vercel 환경에서는 스푸핑 가능한 헤더를 무시한다
  if (!e.VERCEL) return 'local';
  const fwd = req.headers.get('x-forwarded-for') ?? req.headers.get('x-real-ip') ?? '';
  return fwd.split(',')[0]?.trim() || 'unknown';
}

function safeEqual(a: string, b: string): boolean {
  const aBuf = new TextEncoder().encode(a);
  const bBuf = new TextEncoder().encode(b);
  if (aBuf.byteLength !== bBuf.byteLength) return false;
  return timingSafeEqual(aBuf, bBuf);
}

export default {
  async fetch(req: Request): Promise<Response> {
    const e = env();
    const url = new URL(req.url);

    if (req.method !== 'POST') return json(405, { error: 'POST 요청만 받습니다.' });
    if (!sameOrigin(req, url, e)) {
      return json(403, { error: '허용되지 않은 요청이에요.' });
    }

    const raw = await req.text();
    if (raw.length > MAX_BYTES) return json(413, { error: '질문이 너무 길어요.' });
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return json(400, { error: '잘못된 요청이에요.' });
    }

    if (
      !e.SUPABASE_URL || !e.SUPABASE_SERVICE_ROLE_KEY || !e.SMUL_KEY_SECRET ||
      !e.CF_ACCOUNT_ID || !e.CF_API_TOKEN || (!e.GEMINI_API_KEY && !e.OPENROUTER_API_KEY)
    ) {
      return json(503, { error: '챗봇 준비 중이에요. 잠시 후 다시 이용해 주세요.' });
    }

    const repo = createSupabaseChatRepo(e);

    try {
      if (body.op === 'feedback') {
        const logId = Number(body.logId);
        const fb = body.feedback === 1 ? 1 : body.feedback === -1 ? -1 : null;
        const token = typeof body.logToken === 'string' ? body.logToken : '';
        if (!Number.isInteger(logId) || logId <= 0 || fb === null || !token) {
          return json(400, { error: '잘못된 피드백 요청이에요.' });
        }
        const expected = await hmac(e.SMUL_KEY_SECRET, `chat:fb:${logId}`);
        if (!safeEqual(token, expected)) {
          return json(403, { error: '유효하지 않은 피드백 서명이에요.' });
        }
        await repo.setFeedback(logId, fb);
        return json(200, { ok: true });
      }

      if (body.op !== 'ask' || typeof body.question !== 'string' || body.question.trim().length < 2) {
        return json(400, { error: '질문을 2글자 이상 입력해 주세요.' });
      }

      // 남용 방어: 로그인 사용자는 계정 ID, 비로그인은 IP 기준 쿼터 (캠퍼스 와이파이 IP 공유 문제 완화)
      const bearer = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
      const u = bearer ? await authUser(e, bearer).catch(() => null) : null;
      const quotaScope = u ? `u:${u.id}` : `ip:${clientIp(req, e)}`;

      const [minKey, dayKey] = await Promise.all([
        hmac(e.SMUL_KEY_SECRET, `chat:m:${quotaScope}`),
        hmac(e.SMUL_KEY_SECRET, `chat:d:${quotaScope}`),
      ]);
      const [mCount, dCount] = await Promise.all([
        inc(e, minKey, 60),
        inc(e, dayKey, 86_400),
      ]);
      if (mCount > MIN_LIMIT) {
        return json(429, { error: '잠시 후 다시 요청해 주세요. (분당 요청 제한)' });
      }
      if (dCount > DAY_LIMIT) {
        return json(429, { error: '오늘 이용 횟수를 모두 사용했어요. 내일 다시 이용해 주세요.' });
      }

      const selectedDocId = typeof body.selectedDocId === 'number' && Number.isInteger(body.selectedDocId)
        ? body.selectedDocId
        : null;

      const res = await handleChatAsk(
        {
          question: body.question,
          studentSummary: body.studentSummary as never,
          selectedDocId,
        },
        {
          embedder: createWorkersAiEmbedder(e),
          repo,
          llm: createLlmClient(e),
          deptNames: DEPT_NAMES,
          deptToCollege: DEPT_TO_COLLEGE,
        },
      );
      if (res.logId) {
        res.logToken = await hmac(e.SMUL_KEY_SECRET, `chat:fb:${res.logId}`);
      }
      return json(200, res);
    } catch (err) {
      // 에러 로그에는 작업명·오류 메시지만 기록 (질문·학적 정보 미기록)
      console.error('chat fail', body.op, (err as Error).message);
      return json(503, { error: '지금은 답변을 만들지 못했어요. 잠시 후 다시 시도해 주세요.' });
    }
  },
};
