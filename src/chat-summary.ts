/**
 * 챗봇에 보내는 졸업요건 요약 항목 만들기 (ADR 0046 결정 5, ADR 0049).
 *
 * 왜 따로 뒀나:
 * - 예전에는 프로그램 결과의 첫 단계 자식만 보냈다. 그린화학공학과처럼 요건이 '이름 없는 묶음(primary) → 졸업 학점·전공·교양'으로
 *   한 단계 더 들어가면 AI가 'primary 2/7'만 받고 졸업 학점·전공 학점은 받지 못했다(평가 세트 --dry로 확인, 2026-12-12).
 * - 화면(src/chat.tsx)과 평가 스크립트(etl/.../chat_eval.ts)가 같은 규칙을 쓰도록 순수 함수로 둔다.
 */
import type { Result } from '../engine/types.ts';
import type { StudentReqSummary } from '../server/chatbot/types.ts';

export const MAX_REQ_ITEMS = 24; // server/chatbot/types.ts sanitizeStudentSummary 상한과 같다

/**
 * 요건 트리를 넓이 우선으로 펼쳐 이름 있는 항목만 고른다(위 단계가 먼저 → 상한에 걸려도 큰 항목이 남는다).
 * - 이름 없는 묶음은 건너뛰고 안으로 들어간다.
 * - 기준이 0인 학점 항목(다전공을 안 고른 '다전공·부전공 0/0' 등)은 뺀다.
 * - 주전공이 아닌 프로그램 항목에는 프로그램 이름을 앞에 붙여 '전공'이 겹치지 않게 한다.
 */
export function flattenRequirements(
  programs: readonly { id: string; role: string; result: Result }[],
  nameOf: (programId: string) => string,
  max = MAX_REQ_ITEMS,
): StudentReqSummary[] {
  const out: StudentReqSummary[] = [];
  const queue: { r: Result; prefix: string }[] = programs.map(pr => ({
    r: pr.result,
    prefix: pr.role === 'primary' ? '' : `${nameOf(pr.id)}: `,
  }));
  while (queue.length > 0 && out.length < max) {
    const { r, prefix } = queue.shift()!;
    const named = Boolean(r.label);
    const empty = r.kind === 'credits' && r.need === 0;
    if (named && !empty) {
      out.push({ label: `${prefix}${r.label}`, have: r.have, done: r.done, need: r.need, ok: r.ok, ...(r.kind ? { kind: r.kind } : {}) });
    }
    for (const c of r.children ?? []) queue.push({ r: c, prefix });
  }
  return out;
}
