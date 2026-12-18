// 추천(정수계획)을 Worker로 돌리고, 학생이 고른 바꾸기를 추천 행에 덮어쓴다
import { audit, type Audit, type Ctx } from '../engine/audit.ts';
import { regTerms, type Plan, type Alt } from '../engine/plan.ts';
import type { Retake, RetakeRow } from '../engine/retake.ts';
import type { Enrollment, Profile, Result, Term } from '../engine/types.ts';
import type { PlanReq } from './plan.worker.ts';

export type PlanMsg = { id: number; solver?: boolean; plan?: Omit<Plan, 'after'> & { after: Pick<Audit, 'programs' | 'warnings'> }; retake?: Retake; error?: string };
const WORKER_TIMEOUT_MS = 15_000, CACHE_MAX = 16;
let worker: Worker | null = null, seq = 0, sentCtx: Ctx | null = null, cacheCtx: Ctx | null = null;
const planCache = new Map<string, PlanMsg>();
const pending = new Map<number, { resolve: (m: PlanMsg) => void; timer: ReturnType<typeof setTimeout> }>();

function resetWorker(reason: string) {
  if (worker) { worker.terminate(); worker = null; }
  sentCtx = null;
  for (const [id, p] of pending) {
    clearTimeout(p.timer);
    p.resolve({ id, error: reason });
  }
  pending.clear();
}

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('./plan.worker.ts', import.meta.url), { type: 'module' });
  w.addEventListener('message', (e: MessageEvent<PlanMsg>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(e.data.id);
    p.resolve(e.data);
  });
  w.addEventListener('error', (e: ErrorEvent) => {
    if (worker === w) resetWorker(e.message || '추천 계산 중 오류가 발생했습니다.');
  });
  w.addEventListener('messageerror', () => {
    if (worker === w) resetWorker('추천 결과를 전달받지 못했습니다.');
  });
  worker = w;
  return w;
}

export function runPlan(req: Omit<PlanReq, 'id'> & { ctx: Ctx }): Promise<PlanMsg> {
  if (req.ctx !== cacheCtx) { planCache.clear(); cacheCtx = req.ctx; }
  const { ctx, ...rest } = req;
  const cacheKey = JSON.stringify(rest);
  const hit = planCache.get(cacheKey);
  if (hit) {
    // LRU 갱신
    planCache.delete(cacheKey);
    planCache.set(cacheKey, hit);
    return Promise.resolve(hit);
  }
  const w = getWorker(), id = ++seq;
  const sendCtx = ctx !== sentCtx;
  if (sendCtx) sentCtx = ctx;
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      if (worker === w) resetWorker('추천 계산 시간이 초과되었습니다.');
    }, WORKER_TIMEOUT_MS);
    pending.set(id, {
      resolve: (m: PlanMsg) => {
        if (!m.error && m.plan) {
          planCache.set(cacheKey, m);
          if (planCache.size > CACHE_MAX) {
            const first = planCache.keys().next().value;
            if (first !== undefined) planCache.delete(first);
          }
        }
        resolve(m);
      },
      timer,
    });
    try {
      w.postMessage(sendCtx ? { ...rest, ctx, id } : { ...rest, id });
    } catch (err) {
      resetWorker(String((err as Error)?.message ?? err));
    }
  });
}

// 고른 바꾸기를 추천 행에 덮어쓴다(지금 계획에 없는 바꾸기·중복 과목은 무시)
export function applySwaps(P: NonNullable<PlanMsg['plan']>, swaps: Record<string, string>) {
  const used = new Set<string>();
  return P.rows.map(r => {
    const k = `${r.term}|${r.code}`, pick = swaps[k];
    const alt = pick && !used.has(pick) ? P.alts[k]?.find(x => x.code === pick) : undefined;
    const row = { ...r, k, orig: r, ...(alt ? { code: alt.code, name: alt.name, cr: alt.cr, cat: alt.cat, swapped: true } : { swapped: false }) };
    used.add(row.code);
    return row;
  });
}

export type ShownPlanRow = ReturnType<typeof applySwaps>[number];

// 평가 결과에서 미충족 칸의 부족분을 '프로그램.칸id → 부족분' 맵으로 뽑는다(plan.ts failing과 같은 기준)
function unmetGaps(a: Pick<Audit, 'programs'>, activeProgs: Set<string>): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (g: string, r: Result) => {
    if (r.ok !== false || r.kind === 'check') return;
    if (r.kind === 'all' && r.need >= (r.children?.length ?? 0)) return r.children!.forEach(c => walk(g, c));
    out.set(`${g}.${r.id}`, Math.max(0, r.need - r.have));
  };
  for (const p of a.programs) if (activeProgs.has(p.id)) walk(p.id, p.result);
  return out;
}

// 연속 교체 방어: 이미 다른 과목을 바꾼 상태에서 row를 x로 추가로 바꿔도
// ① 중복 과목 ② 학기 상한·최소학점 ③ 다음 학기 이월 상한 ④ 모든 졸업요건 부족분(audit 실검산)이 나빠지지 않는 후보만 남긴다.
// 아직 바꾼 과목이 없으면(swapN === 0) 엔진의 단일 교체 보장이 그대로 성립하므로 빠른 학점·중복 검사만 한다
export function safeSwapAlts(
  P: NonNullable<PlanMsg['plan']>,
  shown: ShownPlanRow[],
  row: ShownPlanRow,
  env?: { profile: Profile; es: Enrollment[]; ctx: Ctx; tracks?: string[]; retakeLoad?: Record<Term, number> },
): Alt[] {
  const raw = P.alts[row.k] ?? [];
  if (!raw.length) return [];
  const used = new Set(shown.map(r => r.code));
  const loadOf = (t: Term) => (P.load[t] ?? 0)
    + shown.filter(r => r.term === t).reduce((s, r) => s + r.cr - r.orig.cr, 0)
    + (env?.retakeLoad?.[t] ?? 0);
  const curLoad = loadOf(row.term), lim = P.lim[row.term] ?? 0;
  const carryOut = P.carry?.find(c => c.from === row.term);
  const pol = env?.ctx.univ.policy;
  const isSea = /-[SW]$/.test(row.term);
  // 학기 순번(이월 최소학점·학기 최소학점 계산용): fut에서의 위치와 profile 시작 학기로 구할 필요 없이,
  // carry/termMin 검사가 필요할 때만 계산한다
  let termMinKeep = 0, carryMin = 0;
  if (env && pol && !isSea) {
    const ord = regTerms(env.profile).find(x => x.term === row.term)?.ord;
    if (ord != null) {
      const ordIdx = ord - 1;
      termMinKeep = Math.min(P.load[row.term] ?? 0, pol.termMin[ordIdx] ?? 0);
      carryMin = pol.carry?.min[ordIdx] ?? 0;
    }
  }
  const basic = raw.filter(x => {
    if (used.has(x.code)) return false;
    const nl = curLoad - row.cr + x.cr;
    if (nl > lim || nl < termMinKeep) return false;
    if (carryOut && pol?.carry) {
      const baseToLim = (P.lim[carryOut.to] ?? 0) - carryOut.n;
      const newCarry = nl >= carryMin ? Math.min(pol.carry.max, Math.max(0, pol.termMax - nl)) : 0;
      if (loadOf(carryOut.to) > baseToLim + newCarry) return false;
    }
    return true;
  });
  const otherSwapped = shown.some(r => r !== row && r.swapped);
  if (!otherSwapped || !env || !basic.length) return basic;
  const activeProgs = new Set(env.profile.programs.filter(g => g.role !== 'track' || (env.tracks ?? []).includes(g.id)).map(g => g.id));
  const baseGaps = unmetGaps(P.after, activeProgs);
  const toEnr = (r: { code: string; term: Term; cat?: string }): Enrollment =>
    ({ code: r.code, term: r.term, planned: true, ...(r.cat ? { category: r.cat } : {}) });
  return basic.filter(x => {
    const es2 = [...env.es, ...shown.map(r => r === row ? toEnr({ code: x.code, term: row.term, cat: x.cat }) : toEnr(r))];
    const gaps2 = unmetGaps(audit(env.profile, es2, env.ctx), activeProgs);
    for (const [k, g] of gaps2) if (g > (baseGaps.get(k) ?? 0) + 1e-9) return false;
    return true;
  });
}

// 담기: 추천이 정한 이수구분(다전공 과목은 그 종류의 이수구분, 재수강은 예전 기록의 이수구분)이 카탈로그 기본값과 다를 때만 기록에 넣는다.
// 안 넣으면 담은 과목이 카탈로그 이수구분(대개 주전공)으로 판정돼 다전공 칸을 못 채운다.
// 전공제도 계획(가상 미리보기) 중에는 넣지 않는다: 실제 학적에 없는 전공의 이수구분이 저장되면 안 되고, 미리보기는 재배정(reassign)이 맡는다
export const takeCategory = (cat: string | undefined, catalogCat: string, whatif: boolean): string | undefined =>
  !whatif && cat && cat !== catalogCat ? cat : undefined;

export type ShownRetakeRow =RetakeRow & { k: string; orig: RetakeRow; swapped: boolean };

// 재수강 추천 바꾸기를 반영하고 예상 최종 평점·목표 달성 여부를 다시 계산한다(지금 계획에 없는 바꾸기·중복 과목은 무시)
export function applyRetakeSwaps(R: Retake, swaps: Record<string, string>) {
  const used = new Set<string>();
  const rows: ShownRetakeRow[] = R.rows.map(r => {
    const k = `${r.term}|${r.code}`, pick = swaps[k];
    const alt = pick && !used.has(pick) ? R.alts?.[k]?.find(x => x.code === pick) : undefined;
    const row = alt
      ? { ...r, code: alt.code, name: alt.name, cr: alt.cr, grade: alt.grade, want: alt.want, gain: alt.gain, dcr: alt.dcr, cat: alt.cat, k, orig: r, swapped: true }
      : { ...r, k, orig: r, swapped: false };
    used.add(row.code);
    return row;
  });
  const gain = rows.reduce((s, r) => s + r.gain, 0), dcr = rows.reduce((s, r) => s + r.dcr, 0);
  const final = R.calc ? Math.min(R.calc.max, Math.max(0, (R.calc.num + gain) / (R.calc.den + dcr))) : R.final;
  const met = R.target != null ? final >= R.target - 1e-9 : undefined;
  return { rows, gain, dcr, final, met };
}
