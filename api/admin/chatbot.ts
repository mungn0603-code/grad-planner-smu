/**
 * 학사 챗봇 관리자 API 엔드포인트 (/api/admin/chatbot, ADR 0036 · 0046 · 0047).
 *
 * 보안 불변식:
 * - 모든 요청은 Authorization: Bearer <Supabase user JWT>를 필수로 요구한다.
 * - DB 조회·수정은 service_role을 쓰지 않고 createRlsClient(e, userJwt)를 통해 RLS를 강제한다.
 *   권한 규칙은 DB의 chatbot_can() 하나에만 있다. 여기서는 판정하지 않고, 화면용 등급 표시만 돌려준다.
 * - 비밀 키를 쓰는 두 경로(Actions 공개 위임, PDF 임시 링크)는 server/chatbot/admin.ts에서 DB 판정을 먼저 거친다.
 *
 * 지원 op:
 * - me                  : 내 권한 행과 가장 높은 등급
 * - docs.list/get       : 문서 목록·상세(+학번 겹침 후보)
 * - docs.create/update  : 미리보기 등록·수정
 * - docs.overlaps       : 학번 겹침 후보만 조회
 * - docs.request_review : 운영자 공개 요청 (preview → review)
 * - docs.publish        : 공개·승인 (담당자 이상, DB가 판정)
 * - docs.reject         : 반려 + 사유 (review → preview)
 * - docs.unpublish      : 공개 내리기 (published → preview)
 * - docs.archive        : 겹침 정리 — 구판 보관 (replaced_by 지정)
 * - docs.trash/restore  : 휴지통·되돌리기
 * - docs.purge          : 영구 삭제 (관리자)
 * - docs.download       : 비공개 PDF 60초 임시 링크 (감사 기록)
 * - overlaps.list       : 내 공개 범위 안 겹치는 문서 쌍
 * - logs.unresolved     : 거절·👎 미해결 질문
 * - curated.upsert      : 지정 답 등록 (운영자는 사용 대기로 저장)
 * - curated.pending     : 사용 대기 지정 답 / curated.approve : 사용 승인
 * - roles.list/add/remove : 권한 행 (한 단계 아래만, DB가 판정)
 * - parts.list/create/delete, parts.scope_add/scope_remove : 파트 (관리자)
 * - audit.list          : 감사 기록 (행위 유형·등급·사람·기간으로 골라 보기)
 * - sync.trigger        : 주간 자동 수집 수동 실행 (관리자)
 */
import { env } from '../../server/smul/store.ts';
import {
  createRlsClient,
  embedCuratedQuestion,
  publishDocumentInline,
  resolveUserLabels,
  signDownload,
  toPgYearRange,
  topRole,
  triggerWorkflow,
  type AdminGrant,
} from '../../server/chatbot/admin.ts';

const json = (status: number, body: object) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

const MAX_BYTES = 256_000; // 본문 오타 수정 텍스트 포함 상한

const posInt = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// 감사 기록 '유형' 묶음 → action 목록 (화면 필터)
const AUDIT_TYPES: Record<string, string[]> = {
  upload: ['doc.create', 'doc.edit'],
  review: ['doc.review'],
  publish: ['doc.published', 'doc.archived'],
  reject: ['doc.preview'],
  trash: ['doc.trashed', 'doc.purge'],
  download: ['doc.download'],
  curated: ['curated.create', 'curated.edit', 'curated.approve', 'curated.delete'],
  grant: ['grant.add', 'grant.change', 'grant.remove'],
  part: ['part.insert', 'part.update', 'part.delete'],
};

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
    const patchDoc = (id: number, body: object, filter = '') =>
      rls(`/rest/v1/chatbot_documents?id=eq.${id}${filter}`, {
        method: 'PATCH',
        headers: { prefer: 'return=representation' },
        body: JSON.stringify({ ...body, updated_at: new Date().toISOString() }),
      }) as Promise<unknown[]>;
    // RLS에 가려 0행이면 권한 없음으로 돌려준다(조용히 성공한 것처럼 보이지 않게)
    const one = (rows: unknown[]) => {
      if (!rows?.length) throw Object.assign(new Error('no row'), { status: 403 });
      return rows[0];
    };

    try {
      switch (b.op) {
        case 'me': {
          const grants = (await rls('/rest/v1/rpc/chatbot_my_grants', { method: 'POST', body: '{}' })) as AdminGrant[];
          return json(200, { grants, role: topRole(grants ?? []) });
        }

        case 'docs.list': {
          const params = new URLSearchParams({
            select: 'id,doc_key,title,category,college,dept,years_label,url,status,review_note,storage_path,updated_at',
            order: 'updated_at.desc',
            limit: '200',
          });
          if (str(b.status)) params.set('status', `eq.${str(b.status)}`);
          if (str(b.category)) params.set('category', `eq.${str(b.category)}`);
          if (str(b.dept)) params.set('dept', `eq.${str(b.dept)}`);
          return json(200, { docs: await rls(`/rest/v1/chatbot_documents?${params}`) });
        }

        case 'docs.get': {
          const id = posInt(b.id);
          if (!id) return json(400, { error: '잘못된 문서 번호예요.' });
          const rows = (await rls(`/rest/v1/chatbot_documents?id=eq.${id}&select=*`)) as Record<string, unknown>[];
          const doc = rows?.[0];
          if (!doc) return json(404, { error: '문서를 찾을 수 없어요.' });
          const overlaps = await rls('/rest/v1/rpc/chatbot_find_year_overlaps', {
            method: 'POST',
            body: JSON.stringify({ p_category: doc.category, p_dept: doc.dept, p_year_range: doc.year_range, p_exclude_id: id }),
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
              p_exclude_id: posInt(b.excludeId),
            }),
          });
          return json(200, { overlaps });
        }

        case 'docs.create': {
          const yearsLabel = String(b.yearsLabel ?? '전체');
          // 원본 PDF 경로는 클라이언트 값을 받지 않고 문서 키에서 만든다(다른 문서 PDF 경로 위조 방지, DB 트리거도 확인)
          const docKey = `upload/${crypto.randomUUID()}`;
          const created = (await rls('/rest/v1/chatbot_documents?select=*', {
            method: 'POST',
            headers: { prefer: 'return=representation' },
            body: JSON.stringify({
              doc_key: docKey,
              title: String(b.title ?? '').trim(),
              category: String(b.category ?? '15_학과공지'),
              college: str(b.college),
              dept: String(b.dept ?? '전체'),
              years_label: yearsLabel,
              year_range: toPgYearRange(yearsLabel),
              url: String(b.url ?? '').trim(),
              parsed_text: String(b.parsedText ?? ''),
              storage_path: b.needsOcr ? `${docKey}/original.pdf` : null,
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
          const id = posInt(b.id);
          if (!id) return json(400, { error: '잘못된 문서 번호예요.' });
          const yearsLabel = String(b.yearsLabel ?? '전체');
          const doc = one(await patchDoc(id, {
            title: String(b.title ?? '').trim(),
            category: String(b.category ?? ''),
            college: str(b.college),
            dept: String(b.dept ?? '전체'),
            years_label: yearsLabel,
            year_range: toPgYearRange(yearsLabel),
            url: String(b.url ?? '').trim(),
            parsed_text: String(b.parsedText ?? ''),
          }));
          return json(200, { doc });
        }

        case 'docs.request_review': {
          const id = posInt(b.id);
          if (!id) return json(400, { error: '잘못된 문서 번호예요.' });
          one(await patchDoc(id, { status: 'review' }, '&status=eq.preview'));
          return json(200, { ok: true, status: 'review' });
        }

        case 'docs.publish': {
          const id = posInt(b.id);
          if (!id) return json(400, { error: '잘못된 문서 번호예요.' });
          return json(200, await publishDocumentInline(e, userJwt, id, posInt(b.replaceDocId)));
        }

        case 'docs.reject': {
          const id = posInt(b.id);
          const note = str(b.note);
          if (!id) return json(400, { error: '잘못된 문서 번호예요.' });
          if (!note) return json(400, { error: '반려 사유를 적어 주세요.' });
          one(await patchDoc(id, { status: 'preview', review_note: note }, '&status=eq.review'));
          return json(200, { ok: true, status: 'preview' });
        }

        case 'docs.unpublish': {
          const id = posInt(b.id);
          if (!id) return json(400, { error: '잘못된 문서 번호예요.' });
          one(await patchDoc(id, { status: 'preview' }, '&status=eq.published'));
          return json(200, { ok: true, status: 'preview' });
        }

        case 'docs.archive': {
          const id = posInt(b.id);
          const keepId = posInt(b.keepId);
          if (!id || !keepId || id === keepId) return json(400, { error: '남길 문서와 보관할 문서를 골라 주세요.' });
          one(await patchDoc(id, { status: 'archived', replaced_by: keepId }));
          return json(200, { ok: true, status: 'archived' });
        }

        case 'docs.trash':
        case 'docs.restore': {
          const id = posInt(b.id);
          if (!id) return json(400, { error: '잘못된 문서 번호예요.' });
          const nextStatus = b.op === 'docs.trash' ? 'trashed' : 'preview';
          one(await patchDoc(id, { status: nextStatus }));
          return json(200, { ok: true, status: nextStatus });
        }

        case 'docs.purge': {
          const id = posInt(b.id);
          if (!id) return json(400, { error: '잘못된 문서 번호예요.' });
          // RLS docs_delete 정책이 관리자 외에는 0행으로 막는다
          const rows = (await rls(`/rest/v1/chatbot_documents?id=eq.${id}&status=eq.trashed`, {
            method: 'DELETE',
            headers: { prefer: 'return=representation' },
          })) as unknown[];
          one(rows);
          return json(200, { ok: true });
        }

        case 'docs.download': {
          const id = posInt(b.id);
          if (!id) return json(400, { error: '잘못된 문서 번호예요.' });
          return json(200, { url: await signDownload(e, userJwt, id) });
        }

        case 'overlaps.list': {
          const pairs = await rls('/rest/v1/rpc/chatbot_scope_overlaps', { method: 'POST', body: '{}' });
          return json(200, { pairs });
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
          const category = String(b.category ?? '09_FAQ');
          const dept = String(b.dept ?? '전체');
          // 권한 확인을 외부 임베딩 호출보다 먼저 수행해 미승인 사용자의 AI 쿼터 소모를 막는다
          const canEdit = (await rls('/rest/v1/rpc/chatbot_can', {
            method: 'POST',
            body: JSON.stringify({ p_action: 'edit', p_category: dept === '전체' ? category : null, p_dept: dept }),
          })) === true;
          if (!canEdit) return json(403, { error: '이 범위의 지정 답을 등록할 권한이 없어요.' });
          // 사용(active) 여부도 DB 판정 함수로 정한다: 운영자는 사용 대기로 저장된다
          const canUse = (await rls('/rest/v1/rpc/chatbot_can', {
            method: 'POST',
            body: JSON.stringify({ p_action: 'publish', p_category: dept === '전체' ? category : null, p_dept: dept }),
          })) === true;

          const embedding = await embedCuratedQuestion(e, question, variants);
          const created = (await rls('/rest/v1/chatbot_curated_answers?select=id', {
            method: 'POST',
            headers: { prefer: 'return=representation' },
            body: JSON.stringify({
              category, college: str(b.college), dept, question, variants, answer,
              doc_id: posInt(b.docId), embedding, active: canUse,
            }),
          })) as { id: number }[];
          const curatedId = created?.[0]?.id;
          const ids = Array.isArray(b.resolveLogIds) ? b.resolveLogIds.map(posInt).filter((n): n is number => n !== null) : [];
          if (canUse && curatedId && ids.length > 0) {
            await rls(`/rest/v1/chatbot_logs?id=in.(${ids.join(',')})`, {
              method: 'PATCH',
              body: JSON.stringify({ resolved_curated_id: curatedId }),
            });
          }
          return json(200, { id: curatedId, active: canUse });
        }

        case 'curated.pending': {
          const rows = await rls('/rest/v1/chatbot_curated_answers?active=is.false&order=created_at.desc&limit=100&select=id,category,dept,question,answer,created_at');
          return json(200, { answers: rows });
        }

        case 'curated.approve': {
          const id = posInt(b.id);
          if (!id) return json(400, { error: '잘못된 답 번호예요.' });
          one((await rls(`/rest/v1/chatbot_curated_answers?id=eq.${id}`, {
            method: 'PATCH',
            headers: { prefer: 'return=representation' },
            body: JSON.stringify({ active: true, updated_at: new Date().toISOString() }),
          })) as unknown[]);
          return json(200, { ok: true });
        }

        case 'roles.list': {
          const rows = ((await rls('/rest/v1/chatbot_admin_roles?select=id,user_id,role,part_id,dept,expires_at,created_at&order=created_at.desc')) ?? []) as { user_id: string | null }[];
          // RLS가 보여 준 행의 ID만 이름으로 바꾼다
          const names = await resolveUserLabels(e, rows.map(r => r.user_id));
          return json(200, { roles: rows.map(row => ({ ...row, user_name: row.user_id ? (names[row.user_id] ?? null) : null })) });
        }

        case 'roles.add': {
          const userId = str(b.userId);
          const role = str(b.role);
          if (!userId || !role || !['admin', 'manager', 'operator'].includes(role)) {
            return json(400, { error: '사용자와 등급을 골라 주세요.' });
          }
          if (role === 'operator' && (!str(b.dept) || !str(b.expiresAt))) {
            return json(400, { error: '운영자는 학과와 만료일이 필요해요.' });
          }
          if (role === 'manager' && !posInt(b.partId)) return json(400, { error: '담당자는 파트를 골라 주세요.' });
          await rls('/rest/v1/chatbot_admin_roles', {
            method: 'POST',
            body: JSON.stringify({
              user_id: userId,
              role,
              part_id: role === 'manager' ? posInt(b.partId) : null,
              dept: role === 'operator' ? str(b.dept) : null,
              expires_at: str(b.expiresAt),
            }),
          });
          return json(200, { ok: true });
        }

        case 'roles.remove': {
          const id = posInt(b.id);
          if (!id) return json(400, { error: '잘못된 권한 번호예요.' });
          one((await rls(`/rest/v1/chatbot_admin_roles?id=eq.${id}`, {
            method: 'DELETE',
            headers: { prefer: 'return=representation' },
          })) as unknown[]);
          return json(200, { ok: true });
        }

        case 'parts.list': {
          const rows = await rls('/rest/v1/chatbot_parts?select=id,name,chatbot_part_scopes(id,dept,category)&order=name');
          return json(200, { parts: rows });
        }

        case 'parts.create': {
          const name = str(b.name);
          if (!name) return json(400, { error: '파트 이름을 적어 주세요.' });
          await rls('/rest/v1/chatbot_parts', { method: 'POST', body: JSON.stringify({ name }) });
          return json(200, { ok: true });
        }

        case 'parts.delete': {
          const id = posInt(b.id);
          if (!id) return json(400, { error: '잘못된 파트 번호예요.' });
          one((await rls(`/rest/v1/chatbot_parts?id=eq.${id}`, { method: 'DELETE', headers: { prefer: 'return=representation' } })) as unknown[]);
          return json(200, { ok: true });
        }

        case 'parts.scope_add': {
          const partId = posInt(b.partId);
          const dept = str(b.dept);
          const category = str(b.category);
          if (!partId || !!dept === !!category) return json(400, { error: '학과나 문서 종류 중 하나를 골라 주세요.' });
          await rls('/rest/v1/chatbot_part_scopes', { method: 'POST', body: JSON.stringify({ part_id: partId, dept, category }) });
          return json(200, { ok: true });
        }

        case 'parts.scope_remove': {
          const id = posInt(b.id);
          if (!id) return json(400, { error: '잘못된 범위 번호예요.' });
          one((await rls(`/rest/v1/chatbot_part_scopes?id=eq.${id}`, { method: 'DELETE', headers: { prefer: 'return=representation' } })) as unknown[]);
          return json(200, { ok: true });
        }

        case 'audit.list': {
          // 범위는 RLS(chatbot_can 'view')가 정한다. 여기서는 고르기 조건만 붙인다.
          const params = new URLSearchParams({
            select: 'id,actor_id,actor_role,action,target_type,target_id,category,dept,before_data,after_data,created_at',
            order: 'created_at.desc,id.desc',
            limit: '200',
          });
          const types = (Array.isArray(b.types) ? b.types : []).flatMap(t => AUDIT_TYPES[String(t)] ?? []);
          if (types.length) params.set('action', `in.(${types.join(',')})`);
          const roles = (Array.isArray(b.roles) ? b.roles : []).map(String).filter(r => ['admin', 'manager', 'operator', 'system'].includes(r));
          if (roles.length) params.set('actor_role', `in.(${roles.join(',')})`);
          const actor = str(b.actorId);
          if (actor && /^[0-9a-f-]{36}$/i.test(actor)) params.set('actor_id', `eq.${actor}`);
          const from = str(b.from);
          const to = str(b.to);
          if (from && !Number.isNaN(Date.parse(from))) params.append('created_at', `gte.${new Date(from).toISOString()}`);
          if (to && !Number.isNaN(Date.parse(to))) params.append('created_at', `lt.${new Date(to).toISOString()}`);
          const items = ((await rls(`/rest/v1/chatbot_audit_log?${params}`)) ?? []) as { actor_id: string | null }[];
          // RLS가 보여 준 행의 ID만 이름으로 바꾼다
          const names = await resolveUserLabels(e, items.map(i => i.actor_id));
          return json(200, { items: items.map(item => ({ ...item, actor_name: item.actor_id ? (names[item.actor_id] ?? null) : null })) });
        }

        case 'sync.trigger': {
          const ok = await rls('/rest/v1/rpc/chatbot_can', {
            method: 'POST',
            body: JSON.stringify({ p_action: 'admin', p_category: null, p_dept: null }),
          });
          if (ok !== true) return json(403, { error: '관리자만 자동 수집을 실행할 수 있어요.' });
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
      if (status === 409) return json(409, { error: '그 사이 문서가 바뀌었어요. 다시 열어 확인해 주세요.' });
      console.error('admin chatbot fail', b.op, (err as Error).message);
      return json(503, { error: '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.' });
    }
  },
};
