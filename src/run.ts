// 추천(정수계획)을 Worker로 돌리고, 학생이 고른 바꾸기를 추천 행에 덮어쓴다
import type { Audit } from '../engine/audit.ts';
import type { Plan } from '../engine/plan.ts';
import type { Retake, RetakeRow } from '../engine/retake.ts';
import type { PlanReq } from './plan.worker.ts';

export type PlanMsg = { id: number; solver?: boolean; plan?: Omit<Plan, 'after'> & { after: Pick<Audit, 'programs' | 'warnings'> }; retake?: Retake; error?: string };
let worker: Worker | null = null, seq = 0;
export function runPlan(req: Omit<PlanReq, 'id'>): Promise<PlanMsg> {
  worker ??= new Worker(new URL('./plan.worker.ts', import.meta.url), { type: 'module' });
  const w = worker, id = ++seq;
  return new Promise(res => { const on = (e: MessageEvent<PlanMsg>) => { if (e.data.id !== id) return; w.removeEventListener('message', on); res(e.data); };
    w.addEventListener('message', on); w.postMessage({ ...req, id }); });
}

// 고른 바꾸기를 추천 행에 덮어쓴다(지금 계획에 없는 바꾸기는 무시)
export function applySwaps(P: NonNullable<PlanMsg['plan']>, swaps: Record<string, string>) {
  return P.rows.map(r => { const k = `${r.term}|${r.code}`, alt = P.alts[k]?.find(x => x.code === swaps[k]);
    return { ...r, k, orig: r, ...(alt ? { code: alt.code, name: alt.name, cr: alt.cr, cat: alt.cat, swapped: true } : { swapped: false }) }; });
}

export type ShownRetakeRow = RetakeRow & { k: string; orig: RetakeRow; swapped: boolean };

// 재수강 추천 바꾸기를 반영하고 예상 최종 평점·목표 달성 여부를 다시 계산한다(지금 계획에 없는 바꾸기·중복 과목은 무시)
export function applyRetakeSwaps(R: Retake, swaps: Record<string, string>) {
  const used = new Set<string>();
  const rows: ShownRetakeRow[] = R.rows.map(r => {
    const k = `${r.term}|${r.code}`, pick = swaps[k];
    const alt = pick && !used.has(pick) ? R.alts?.[k]?.find(x => x.code === pick) : undefined;
    const row = alt
      ? { ...r, code: alt.code, name: alt.name, cr: alt.cr, grade: alt.grade, want: alt.want, gain: alt.gain, dcr: alt.dcr, k, orig: r, swapped: true }
      : { ...r, k, orig: r, swapped: false };
    used.add(row.code);
    return row;
  });
  const gain = rows.reduce((s, r) => s + r.gain, 0), dcr = rows.reduce((s, r) => s + r.dcr, 0);
  const final = R.calc ? Math.min(R.calc.max, Math.max(0, (R.calc.num + gain) / (R.calc.den + dcr))) : R.final;
  const met = R.target != null ? final >= R.target - 1e-9 : undefined;
  return { rows, gain, dcr, final, met };
}
