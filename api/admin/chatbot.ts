/**
 * 학사 챗봇 관리자 API 엔드포인트 (/api/admin/chatbot, ADR 0036 · 0046).
 *
 * 보안 불변식:
 * - 모든 요청은 Authorization: Bearer <Supabase user JWT>를 필수로 요구한다.
 * - DB 조회·수정은 service_role을 쓰지 않고 createRlsClient(e, userJwt)를 통해
 *   Postgres 3단계 RLS(super_admin / college_admin / dept_admin)를 강제한다.
 *
 * 지원 op:
 * - me               : 내 관리자 역할·소속 조회 (권한 없으면 role: null)
 * - docs.list        : 유형·학과·상태별 문서 목록
 * - docs.create      : 새 문서(preview/processing) 등록 + 학번 겹침 경고 조회
 * - docs.update      : 제목·유형·학과·적용학번·원문링크·본문(오타) 수정 + 학번 겹침 경고 조회
 * - docs.overlaps    : 학번 겹침(int4range &&) 후보만 조회
 * - docs.publish     : 미리보기 → 공개 (50청크 이하 즉시 청킹·임베딩·공개, 초과 시 Actions)
 * - docs.trash       : 휴지통 이동 (되돌리기 가능)
 * - docs.restore     : 휴지통에서 preview로 복구
 * - docs.purge       : 영구 삭제 (RLS에서 super_admin만 허용)
 * - logs.unresolved  : 거절·👎 미해결 질문 목록
 * - curated.upsert   : 답 못 한 질문에 담당자 지정 답 등록·임베딩
 * - roles.list/set   : 3단계 권한 목록·지정·해제 (RLS에서 super_admin·소속 college_admin만 허용)
 * - sync.trigger     : 주간 자동 수집 Actions 수동 실행
 */
import { env } from '../../server/smul/store.ts';
import {
  createRlsClient,
  embedCuratedQuestion,
  publishDocumentInline,
  toPgYearRange,
  triggerWorkflow,
} from '../../server/chatbot/admin.ts';

const json = (status: number, body: object) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

const MAX_BYTES = 256_000; // 본문 오타 수정 텍스트 포함 상한

export default {
  async fetch(req: Request): Promise<Response> {
    const e = env();
    const url = new URL(req.url);

    if (req.method !== 'POST') return json(405, { error: 'POST 요청만 받습니다.' });
    if ((req.headers.get('origin') ?? '').replace(/^https?:\/\//, '') !== url.host) {
      return json(403, { error: '허용되지 않은 요청이에요.' });
    }
    if (!e.SUPABASE_URL || !e.SUPABASE_ANON_KEY) {
      return json(503, { error: '관리자 기능을 지금은 사용할 수 없어요.' });
    }

    const userJwt = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
    if (!userJwt) return json(401, { error: '로그인이 필요해요.' });

    const raw = await req.text();
    if (raw.length > MAX_BYTES) return json(413, { error: '요청 크기가 너무 커요.' });
    let b: Record<string, unknown>;
    try {
      b = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return json(400, { error: '잘못된 요청이에요.' });
    }

    const rls = createRlsClient(e, userJwt);

    try {
      switch (b.op) {
        case 'me': {
          // RLS 목록의 첫 행이 다른 담당자일 수 있으므로, auth.uid() 본인 행만 반환하는 RPC로 정확히 조회한다
          const rows = (await rls('/rest/v1/rpc/chatbot_current_role', {
            method: 'POST',
            body: JSON.stringify({ p_fresh: true }),
          })) as { role: string | null; college: string | null; dept: string | null }[];
          const r = rows?.[0];
          return json(200, { role: r?.role ? r : null });
        }

        case 'docs.list': {
          const params = new URLSearchParams({
            select: 'id,doc_key,title,category,college,dept,years_label,url,status,updated_at',
            order: 'updated_at.desc',
            limit: '200',
          });
          if (typeof b.status === 'string' && b.status) params.set('status', `eq.${b.status}`);
          if (typeof b.category === 'string' && b.category) params.set('category', `eq.${b.category}`);
          if (typeof b.dept === 'string' && b.dept) params.set('dept', `eq.${b.dept}`);
          const rows = await rls(`/rest/v1/chatbot_documents?${params}`);
          return json(200, { docs: rows });
        }

        case 'docs.get': {
          const id = Number(b.id);
          if (!Number.isInteger(id) || id <= 0) return json(400, { error: '잘못된 문서 번호예요.' });
          const rows = (await rls(`/rest/v1/chatbot_documents?id=eq.${id}&select=*`)) as Record<string, unknown>[];
          const doc = rows?.[0];
          if (!doc) return json(404, { error: '문서를 찾을 수 없어요.' });
          const overlaps = await rls('/rest/v1/rpc/chatbot_find_year_overlaps', {
            method: 'POST',
            body: JSON.stringify({
              p_category: doc.category,
              p_dept: doc.dept,
              p_year_range: doc.year_range,
              p_exclude_id: id,
            }),
          });
          return json(200, { doc, overlaps });
        }

        case 'docs.overlaps': {
          const overlaps = await rls('/rest/v1/rpc/chatbot_find_year_overlaps', {
            method: 'POST',
            body: JSON.stringify({
              p_category: String(b.category ?? ''),
              p_dept: String(b.dept ?? '전체'),
              p_year_range: toPgYearRange(String(b.yearsLabel ?? '전체')),
              p_exclude_id: typeof b.excludeId === 'number' ? b.excludeId : null,
            }),
          });
          return json(200, { overlaps });
        }

        case 'docs.create': {
          const yearsLabel = String(b.yearsLabel ?? '전체');
          const yearRange = toPgYearRange(yearsLabel);
          const docKey = `upload/${crypto.randomUUID()}`;
          const created = (await rls('/rest/v1/chatbot_documents?select=*', {
            method: 'POST',
            headers: { prefer: 'return=representation' },
            body: JSON.stringify({
              doc_key: docKey,
              title: String(b.title ?? '').trim(),
              category: String(b.category ?? '15_학과공지'),
              college: typeof b.college === 'string' && b.college ? b.college : null,
              dept: String(b.dept ?? '전체'),
              years_label: yearsLabel,
              year_range: yearRange,
              url: String(b.url ?? '').trim(),
              parsed_text: String(b.parsedText ?? ''),
              storage_path: typeof b.storagePath === 'string' ? b.storagePath : null,
              status: b.needsOcr ? 'processing' : 'preview',
            }),
          })) as Record<string, unknown>[];
          const doc = created?.[0];
          if (b.needsOcr && doc?.id) {
            await triggerWorkflow(e, 'chatbot-ingest.yml', { doc_id: String(doc.id), mode: 'ocr' });
          }
          return json(200, { doc });
        }

        case 'docs.update': {
          const id = Number(b.id);
          if (!Number.isInteger(id) || id <= 0) return json(400, { error: '잘못된 문서 번호예요.' });
          const yearsLabel = String(b.yearsLabel ?? '전체');
          const patch: Record<string, unknown> = {
            title: String(b.title ?? '').trim(),
            category: String(b.category ?? ''),
            college: typeof b.college === 'string' && b.college ? b.college : null,
            dept: String(b.dept ?? '전체'),
            years_label: yearsLabel,
            year_range: toPgYearRange(yearsLabel),
            url: String(b.url ?? '').trim(),
            parsed_text: String(b.parsedText ?? ''),
            updated_at: new Date().toISOString(),
          };
          const updated = (await rls(`/rest/v1/chatbot_documents?id=eq.${id}&select=*`, {
            method: 'PATCH',
            headers: { prefer: 'return=representation' },
            body: JSON.stringify(patch),
          })) as Record<string, unknown>[];
          return json(200, { doc: updated?.[0] ?? null });
        }

        case 'docs.publish': {
          const id = Number(b.id);
          const replaceDocId = typeof b.replaceDocId === 'number' ? b.replaceDocId : null;
          if (!Number.isInteger(id) || id <= 0) return json(400, { error: '잘못된 문서 번호예요.' });
          const result = await publishDocumentInline(e, userJwt, id, replaceDocId);
          return json(200, result);
        }

        case 'docs.trash':
        case 'docs.restore': {
          const id = Number(b.id);
          if (!Number.isInteger(id) || id <= 0) return json(400, { error: '잘못된 문서 번호예요.' });
          const nextStatus = b.op === 'docs.trash' ? 'trashed' : 'preview';
          await rls(`/rest/v1/chatbot_documents?id=eq.${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: nextStatus, updated_at: new Date().toISOString() }),
          });
          return json(200, { ok: true, status: nextStatus });
        }

        case 'docs.purge': {
          const id = Number(b.id);
          if (!Number.isInteger(id) || id <= 0) return json(400, { error: '잘못된 문서 번호예요.' });
          // RLS docs_delete 정책이 super_admin 외에는 자동 차단한다
          await rls(`/rest/v1/chatbot_documents?id=eq.${id}&status=eq.trashed`, { method: 'DELETE' });
          return json(200, { ok: true });
        }

        case 'logs.unresolved': {
          const rows = await rls(
            '/rest/v1/chatbot_logs?resolved_curated_id=is.null&or=(mode.eq.refuse,feedback.eq.-1)&order=created_at.desc&limit=100&select=id,question,mode,top_cos,feedback,dept_hint,year_hint,created_at',
          );
          return json(200, { logs: rows });
        }

        case 'curated.upsert': {
          const question = String(b.question ?? '').trim();
          const answer = String(b.answer ?? '').trim();
          const variants = Array.isArray(b.variants) ? b.variants.map(v => String(v).trim()).filter(Boolean) : [];
          if (!question || !answer) return json(400, { error: '질문과 답변을 입력해 주세요.' });

          const embedding = await embedCuratedQuestion(e, question, variants);
          const created = (await rls('/rest/v1/chatbot_curated_answers?select=id', {
            method: 'POST',
            headers: { prefer: 'return=representation' },
            body: JSON.stringify({
              category: String(b.category ?? '09_FAQ'),
              college: typeof b.college === 'string' && b.college ? b.college : null,
              dept: String(b.dept ?? '전체'),
              question,
              variants,
              answer,
              doc_id: typeof b.docId === 'number' ? b.docId : null,
              embedding,
              active: true,
            }),
          })) as { id: number }[];
          const curatedId = created?.[0]?.id;
          if (curatedId && Array.isArray(b.resolveLogIds) && b.resolveLogIds.length > 0) {
            const ids = b.resolveLogIds.map(Number).filter(n => Number.isInteger(n) && n > 0);
            if (ids.length > 0) {
              await rls(`/rest/v1/chatbot_logs?id=in.(${ids.join(',')})`, {
                method: 'PATCH',
                body: JSON.stringify({ resolved_curated_id: curatedId }),
              });
            }
          }
          return json(200, { id: curatedId });
        }

        case 'roles.list': {
          const rows = await rls('/rest/v1/chatbot_admin_roles?select=user_id,role,college,dept,created_at&order=created_at.desc');
          return json(200, { roles: rows });
        }

        case 'roles.set': {
          const userId = String(b.userId ?? '').trim();
          const role = String(b.role ?? '').trim();
          if (!userId) return json(400, { error: '사용자 ID를 입력해 주세요.' });
          if (role === 'remove') {
            await rls(`/rest/v1/chatbot_admin_roles?user_id=eq.${encodeURIComponent(userId)}`, { method: 'DELETE' });
            return json(200, { ok: true });
          }
          await rls('/rest/v1/chatbot_admin_roles?on_conflict=user_id', {
            method: 'POST',
            headers: { prefer: 'resolution=merge-duplicates' },
            body: JSON.stringify({
              user_id: userId,
              role,
              college: typeof b.college === 'string' && b.college ? b.college : null,
              dept: typeof b.dept === 'string' && b.dept ? b.dept : null,
              updated_at: new Date().toISOString(),
            }),
          });
          return json(200, { ok: true });
        }

        case 'sync.trigger': {
          // 권한 확인: 본인 역할 RPC로 super_admin 여부만 정확히 확인
          const roles = (await rls('/rest/v1/rpc/chatbot_current_role', {
            method: 'POST',
            body: JSON.stringify({ p_fresh: true }),
          })) as { role: string | null }[];
          if (roles?.[0]?.role !== 'super_admin') {
            return json(403, { error: '전체 관리자만 자동 수집을 실행할 수 있어요.' });
          }
          await triggerWorkflow(e, 'chatbot-sync.yml');
          return json(200, { ok: true });
        }

        default:
          return json(400, { error: '알 수 없는 요청이에요.' });
      }
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 401 || status === 403) {
        return json(status, { error: '권한이 없어요. 담당 범위를 확인해 주세요.' });
      }
      console.error('admin chatbot fail', b.op, (err as Error).message);
      return json(503, { error: '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.' });
    }
  },
};
