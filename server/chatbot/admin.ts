/**
 * 학사 챗봇 관리자 API 핵심 로직 — BFF + Supabase RLS JWT Passthrough (ADR 0036 · 0046 결정 3).
 *
 * 왜 service_role을 쓰지 않고 사용자 JWT를 그대로 넘기나:
 * - vercel.json의 CSP(connect-src 'self')를 유지해 브라우저에서 Supabase 주소를 숨기면서도,
 *   PostgREST에 apikey=SUPABASE_ANON_KEY + Authorization=Bearer <user_jwt>를 전달해
 *   Postgres RLS(관리자 admin / 담당자 manager / 운영자 operator, ADR 0047)가 DB 레벨에서 강제되게 한다.
 * - 서버 비밀 키를 쓰는 경로(Actions 공개 위임, PDF 임시 링크)는 RLS를 건너뛰므로, 그 전에 DB 판정 함수
 *   chatbot_can / chatbot_log_download를 사용자 JWT로 먼저 부른다(ADR 0047 '우회 경로').
 * - 관리자가 미리보기에서 오타를 고친 뒤 '공개'를 누르면 50청크 이하 문서는 여기서 2~3초 안에 즉시 청킹·임베딩·공개한다.
 */
import type { Env } from '../smul/store.ts';
import { bigrams } from './gate.ts';

const MAX_INLINE_CHUNKS = 50; // 5만 자 이하 문서는 공개 클릭 시 즉시 처리, 초과는 GitHub Actions로 위임

export type AdminRole = 'admin' | 'manager' | 'operator';

export interface AdminGrant {
  id: number;
  role: AdminRole;
  part_id: number | null;
  part_name: string | null;
  dept: string | null;
  expires_at: string | null;
}

/** 내 권한 행 중 가장 높은 등급 (화면 메뉴 표시용. 실제 판정은 DB의 chatbot_can이 한다) */
export function topRole(grants: AdminGrant[]): AdminRole | null {
  const order: AdminRole[] = ['admin', 'manager', 'operator'];
  return order.find(r => grants.some(g => g.role === r)) ?? null;
}

/** 사용자 JWT로 PostgREST를 호출하는 RLS 강제 클라이언트 */
export function createRlsClient(e: Env, userJwt: string) {
  const url = e.SUPABASE_URL;
  const anonKey = e.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error('SUPABASE_URL / SUPABASE_ANON_KEY missing');

  return async function rlsCall(path: string, init: RequestInit = {}) {
    const r = await fetch(`${url}${path}`, {
      ...init,
      signal: AbortSignal.timeout(10000),
      headers: {
        apikey: anonKey,
        authorization: `Bearer ${userJwt}`,
        'content-type': 'application/json',
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    const text = await r.text();
    if (!r.ok) {
      const err = new Error(`rls ${path} ${r.status}: ${text.slice(0, 200)}`) as Error & { status?: number };
      err.status = r.status;
      throw err;
    }
    return text ? JSON.parse(text) : null;
  };
}

/** 학번 표기('전체', '2026', '2023~', '~2022', '2022~2024') → Postgres int4range 문자열 */
export function toPgYearRange(yearsLabel: string): string {
  const s = (yearsLabel || '전체').trim();
  if (!s || s === '전체') return '(,)';
  if (/^\d{4}$/.test(s)) return `[${s},${s}]`;
  const mFrom = /^(\d{4})~$/.exec(s);
  if (mFrom) return `[${mFrom[1]},)`;
  const mTo = /^~(\d{4})$/.exec(s);
  if (mTo) return `(,${mTo[1]}]`;
  const mBetween = /^(\d{4})~(\d{4})$/.exec(s);
  if (mBetween) return `[${mBetween[1]},${mBetween[2]}]`;
  return '(,)';
}

/** M1 실험 1 채택 청킹(현행 1000자 + 제목 접두)과 동일한 문서 분할 + 2글자 TF 계산 */
export function splitDocForPublish(title: string, body: string) {
  const clean = body.replace(/\x00/g, '').trim();
  const parts: string[] = [];
  if (clean.length <= 1000) {
    parts.push(clean);
  } else {
    for (let i = 0; i < clean.length; i += 1000) parts.push(clean.slice(i, i + 1000));
  }
  return parts.map((content, chunkIdx) => {
    const fullText = `${title}\n${content}`;
    const words = fullText.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
    const tf: Record<string, number> = {};
    let dl = 0;
    for (const w of words) {
      const toks = w.length <= 2 ? [w] : Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2));
      for (const t of toks) {
        tf[t] = (tf[t] ?? 0) + 1;
        dl += 1;
      }
    }
    return {
      chunkIdx,
      prefix: title,
      content,
      fullText,
      bigramKeys: Object.keys(tf).sort(),
      bigramTf: tf,
      dl,
    };
  });
}

/** Workers AI bge-m3 배치 임베딩 (관리자 '공개' 즉시 반영용) */
async function embedBatch(e: Env, texts: string[]): Promise<string[]> {
  const accountId = e.CF_ACCOUNT_ID;
  const token = e.CF_API_TOKEN;
  if (!accountId || !token) throw new Error('CF_ACCOUNT_ID / CF_API_TOKEN missing');

  const r = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/baai/bge-m3`,
    {
      method: 'POST',
      signal: AbortSignal.timeout(25000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: texts }),
    },
  );
  if (!r.ok) throw new Error(`cf_embed_batch ${r.status}`);
  const j = (await r.json()) as { result?: { data?: number[][] } };
  const rows = j.result?.data ?? [];
  if (rows.length !== texts.length) throw new Error('cf_embed_batch length mismatch');
  return rows.map(vec => {
    const norm = Math.hypot(...vec) || 1;
    return `[${vec.map(x => (x / norm).toFixed(6)).join(',')}]`;
  });
}

/** GitHub Actions workflow_dispatch 트리거 (PDF OCR 또는 주간 수집 수동 실행) */
export async function triggerWorkflow(
  e: Env,
  workflowFile: 'chatbot-ingest.yml' | 'chatbot-sync.yml',
  inputs: Record<string, string> = {},
): Promise<void> {
  const token = e.GITHUB_ACTIONS_TOKEN;
  const repo = e.GITHUB_REPO || 'mungn0603-code/grad-planner-smu';
  const ref = e.GITHUB_WORKFLOW_REF || 'dev';
  if (!token) throw new Error('GITHUB_ACTIONS_TOKEN missing');

  const r = await fetch(
    `https://api.github.com/repos/${repo}/actions/workflows/${workflowFile}/dispatches`,
    {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'user-agent': 'grad-planner-smu',
      },
      body: JSON.stringify({ ref, inputs }),
    },
  );
  if (!r.ok) throw new Error(`gha_dispatch ${workflowFile} ${r.status}`);
}

/** 문서 1건 즉시 공개: 50청크 이하면 여기서 청킹·임베딩·온톨로지 갱신 후 published 전환 */
export async function publishDocumentInline(
  e: Env,
  userJwt: string,
  docId: number,
  replaceDocId?: number | null,
): Promise<{ mode: 'inline' | 'actions'; chunks: number }> {
  const rls = createRlsClient(e, userJwt);
  const docs = (await rls(`/rest/v1/chatbot_documents?id=eq.${docId}&select=*`)) as Record<string, unknown>[];
  const doc = docs?.[0];
  if (!doc) throw new Error('문서를 찾을 수 없거나 권한이 없어요.');
  // Actions(비밀 키)로 넘기는 큰 문서는 DB 트리거 검사를 건너뛰므로 여기서 같은 판정 함수로 먼저 막는다
  const allowed = await rls('/rest/v1/rpc/chatbot_can', {
    method: 'POST',
    body: JSON.stringify({ p_action: 'publish', p_category: doc.category, p_dept: doc.dept }),
  });
  if (allowed !== true) throw Object.assign(new Error('publish forbidden'), { status: 403 });

  const title = String(doc.title ?? '');
  const body = String(doc.parsed_text ?? '');
  const chunks = splitDocForPublish(title, body);

  if (chunks.length > MAX_INLINE_CHUNKS) {
    // 승인한 내용 그대로 공개되게 '처리 중'으로 잠근다(운영자 수정은 DB 트리거가 막고, Actions는 처리 중일 때만 공개)
    // 읽은 그대로일 때만 잠근다: 읽은 뒤 내용·상태가 바뀌었으면 0행 → 중단
    const locked = (await rls(
      `/rest/v1/chatbot_documents?id=eq.${docId}&updated_at=eq.${encodeURIComponent(String(doc.updated_at))}&status=in.(preview,review,published)`,
      {
        method: 'PATCH',
        headers: { prefer: 'return=representation' },
        body: JSON.stringify({ status: 'processing', updated_at: new Date().toISOString() }),
      },
    )) as unknown[];
    if (!locked?.length) throw Object.assign(new Error('changed before lock'), { status: 409 });
    await triggerWorkflow(e, 'chatbot-ingest.yml', { doc_id: String(docId), mode: 'publish' });
    return { mode: 'actions', chunks: chunks.length };
  }

  const vecs = await embedBatch(e, chunks.map(c => c.fullText));

  // 단일 트랜잭션 RPC로 청크·역색인 교체 + published 전환 + 구판 보관 + 온톨로지 노드/엣지를 원자적으로 처리
  const payload = chunks.map((c, idx) => ({
    chunkIdx: c.chunkIdx,
    prefix: c.prefix,
    content: c.content,
    dl: c.dl,
    bigramTf: c.bigramTf,
    embedding: vecs[idx],
  }));
  await rls('/rest/v1/rpc/publish_chatbot_document', {
    method: 'POST',
    body: JSON.stringify({
      p_doc_id: docId,
      p_chunks: payload,
      p_replace_doc_id: replaceDocId ?? null,
    }),
  });

  return { mode: 'inline', chunks: chunks.length };
}

/** 비공개 PDF 60초 임시 링크: DB가 판정·감사 기록을 남긴 저장 경로로만 서명한다 */
export async function signDownload(e: Env, userJwt: string, docId: number): Promise<string> {
  const rls = createRlsClient(e, userJwt);
  const path = (await rls('/rest/v1/rpc/chatbot_log_download', {
    method: 'POST',
    body: JSON.stringify({ p_doc_id: docId }),
  })) as string;
  if (!e.SUPABASE_SERVICE_ROLE_KEY) throw new Error('SUPABASE_SERVICE_ROLE_KEY missing');
  // DB가 경로 형식을 막지만, 비밀 키로 서명하는 마지막 지점에서 한 번 더 확인한다
  if (!/^upload\/[0-9a-f-]{36}\//.test(path) || path.includes('..')) throw Object.assign(new Error('bad path'), { status: 403 });
  const objectPath = path.split('/').map(encodeURIComponent).join('/');
  const r = await fetch(`${e.SUPABASE_URL}/storage/v1/object/sign/chatbot-uploads/${objectPath}`, {
    method: 'POST',
    signal: AbortSignal.timeout(5000),
    headers: {
      apikey: e.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${e.SUPABASE_SERVICE_ROLE_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ expiresIn: 60 }),
  });
  if (!r.ok) throw new Error(`storage_sign ${r.status}`);
  const { signedURL } = (await r.json()) as { signedURL: string };
  return signedURL.startsWith('http') ? signedURL : `${e.SUPABASE_URL}/storage/v1${signedURL}`;
}

/** Supabase Auth 사용자 객체에서 화면 표시용 이름을 고른다 (메타데이터 이름 → 이메일 앞부분) */
export function extractUserLabel(
  user: { email?: string; user_metadata?: Record<string, unknown> } | null | undefined,
): string | null {
  const meta = user?.user_metadata ?? {};
  for (const k of ['full_name', 'name', 'nickname', 'preferred_username']) {
    const v = meta[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return user?.email?.split('@')[0]?.trim() || null;
}

/**
 * 사용자 ID → 표시 이름. 보안: 반드시 RLS로 열람 권한이 검증된 결과(감사 기록·권한 목록)에
 * 등장한 사용자 ID만 넘긴다. 비밀 키로 Auth Admin API를 부르므로 임의 ID 조회 경로로 쓰면 안 된다.
 * 개별 실패는 무시한다(화면은 축약 ID로 표시).
 */
export async function resolveUserLabels(
  e: Env,
  userIds: readonly (string | null | undefined)[],
): Promise<Record<string, string>> {
  const url = e.SUPABASE_URL;
  const key = e.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return {};
  const ids = [...new Set(userIds.filter((id): id is string => !!id && /^[0-9a-f-]{36}$/i.test(id)))].slice(0, 50);
  const out: Record<string, string> = {};
  await Promise.all(ids.map(async id => {
    try {
      const r = await fetch(`${url}/auth/v1/admin/users/${id}`, {
        signal: AbortSignal.timeout(4000),
        headers: { apikey: key, authorization: `Bearer ${key}` },
      });
      if (!r.ok) return;
      const label = extractUserLabel(await r.json());
      if (label) out[id] = label;
    } catch {
      // 이름을 못 찾으면 축약 ID로 표시한다
    }
  }));
  return out;
}

/** 지정 답(curated_answers) 저장 시 질문 임베딩 생성 */
export async function embedCuratedQuestion(e: Env, question: string, variants: string[]): Promise<string> {
  const combined = [question, ...variants].filter(Boolean).join('\n');
  const [vec] = await embedBatch(e, [combined || question]);
  return vec;
}

export { bigrams };
