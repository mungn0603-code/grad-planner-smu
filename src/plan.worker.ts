// 추천(정수계획)을 화면 스레드 밖에서 돌린다. highs.wasm 위치는 빌드가 정한 URL로 넘긴다.
import wasmUrl from 'highs/runtime?url';
import { plan, initHighs, type PlanOpts } from '../engine/plan.ts';
import { planRetake, type RetakeOpts } from '../engine/retake.ts';
import type { Ctx } from '../engine/audit.ts';
import type { Enrollment, Profile } from '../engine/types.ts';

export interface PlanReq { id: number; profile: Profile; enrollments: Enrollment[]; ctx?: Ctx; opts: PlanOpts; retake?: RetakeOpts } // retake: 있으면 재수강 추천도 같이(ADR 0045). ctx는 바뀔 때만 넘겨 복제 비용을 줄인다

const ready = initHighs({ locateFile: () => wasmUrl });
let cachedCtx: Ctx | null = null;

onmessage = async (e: MessageEvent<PlanReq>) => {
  const { id, profile, enrollments, ctx, opts, retake } = e.data;
  if (ctx) cachedCtx = ctx;
  const activeCtx = ctx ?? cachedCtx;
  if (!activeCtx) {
    postMessage({ id, error: '대학 데이터가 준비되지 않았습니다.' });
    return;
  }
  try {
    const solver = await ready;
    const { after, ...r } = plan(profile, enrollments, activeCtx, opts);
    const rt = retake && solver ? planRetake(profile, enrollments, activeCtx, r, retake) : null; // 풀이기가 없으면 재수강 추천은 숨긴다
    postMessage({ id, solver, plan: { ...r, after: { programs: after.programs, warnings: after.warnings } }, ...(rt ? { retake: rt } : {}) }); // 항목(Set·카탈로그 참조)은 보내지 않는다
  } catch (err) {
    postMessage({ id, error: String((err as Error)?.message ?? err) });
  }
};
