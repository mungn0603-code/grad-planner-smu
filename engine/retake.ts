// 재수강 추천(ADR 0045). 졸업 계획(plan) 뒤 학기마다 남은 자리에 재수강 과목만 정수계획(HiGHS)으로 넣는다. 졸업 계획은 바꾸지 않는다.
// 재수강은 이전 기록을 지우고 새 성적으로 바꾼다. 과목의 이득 = 새 학점 × 최고 성적 평점 − 옛 학점 × 원래 평점, 분모는 (새 학점 − 옛 학점)만큼 바뀐다(대개 0)
// 최대 모드: 이득 합 최대(같으면 재수강 학점 적게). 목표 모드: 예상 최종 평점 ≥ 목표에서 재수강 학점 최소(못 넘으면 최대 모드 + met: false)
// 풀이기가 없으면 null(탐욕 대체는 만들지 않는다, ADR 0045 대안 A·B)
import type { Profile, Enrollment, Row, Term } from './types.ts';
import { audit, catalogsOf, match, replaced, termOrd, type Ctx, type Item } from './audit.ts';
import { solver, type Plan } from './plan.ts';

export interface RetakeOpts { target?: number; expect?: number } // expect: 앞으로 들을 과목의 예상 평균(없으면 최근 두 정규 학기 평균)
export interface RetakeRow { term: Term; code: string; name: string; cr: number; grade: string; gain: number; dcr: number } // code·name·cr: 지금 신청할 과목, dcr: 새 학점 − 옛 학점
export interface RetakeSkip { code: string; name: string; grade: string; why: 'gone' | 'noTerm' } // gone: 최신 교육과정에 학수번호·대응 과목 없음, noTerm: 남은 학기에 열리지 않음
export interface Retake {
  rows: RetakeRow[]; skipped: RetakeSkip[]; gain: number; expect: number;
  held: { code: string; cr: number }[]; // 이미 담았거나 듣는 중인 재수강(예전 성적이 아직 평점에 있음). 최종 평점에 A로 넣는다
  final: [number, number, number]; // 예상 최종 평점: 예상 평균 −0.3, 그대로, +0.3일 때
  target?: number; met?: boolean;
}

const isSea = (t: Term) => /-[SW]$/.test(t), half = (t: Term) => +t.split('-')[1];
const num = (v: number) => (Math.round(v * 1e6) / 1e6).toString();

export function planRetake(p: Profile, es: Enrollment[], ctx: Ctx, plan: Pick<Plan, 'rows' | 'fut' | 'sea' | 'load' | 'lim'> & Partial<Pick<Plan, 'carry'>>, opts: RetakeOpts = {}): Retake | null {
  const { policy } = ctx.univ, scale = policy.gpa?.scale, highs = solver();
  if (!scale || !highs) return null;
  const a = audit(p, es, ctx), G = a.gpa;
  if (!G) return null;
  const top = scale[policy.retake.maxGrade], ok = new Set(policy.retake.eligible);
  const grade = (it: Item) => es[it.i]?.grade?.trim().toUpperCase() ?? '';
  const later = (it: Item) => a.items.some(o => !o.out && o !== it && termOrd(o.term) > termOrd(it.term) && [...o.ids].some(c => it.ids.has(c)));
  const rep = replaced(a.items, es), pt = (it: Item) => scale[grade(it)];
  // 이미 다시 듣는(담은·수강 중) 재수강: 예전 기록이 평점에 남아 있고 나중 시도는 성적이 없다. 이득은 추천과 같이 최고 성적으로 보고, 나중 시도 학점은 분모에 넣지 않는다
  const held = a.items.filter(it => !it.planned && it.cr > 0 && pt(it) != null && (it.out === 'retake' || it.out === 'fail') && !rep(it) && later(it));
  const heldGain = held.reduce((s, it) => s + it.cr * Math.max(0, top - pt(it)), 0);
  const attempt = (o: Item) => held.some(h => termOrd(o.term) > termOrd(h.term) && [...o.ids].some(c => h.ids.has(c)));
  // 지금 신청할 과목: 내 교육과정 최신 판에서 같은 학수번호나 대응 과목(학교 대응표, it.ids), 없으면 다른 학과 교육과정 최신 판의 같은 학수번호
  // ponytail: 이름만 같은 다른 학수번호는 찾지 않는다. 학교는 같은 학수번호·대응 과목만 재수강으로 본다(이슈 #142)
  const lastOf = (cs: Iterable<{ editions: Record<string, Row[]> }>) => { const m = new Map<string, Row>();
    for (const c of cs) { const eds = Object.keys(c.editions).sort(); for (const r of c.editions[eds[eds.length - 1]] ?? []) if (!m.has(r.c)) m.set(r.c, r); } return m; };
  const latest = lastOf(catalogsOf(p, ctx)); let others: Map<string, Row> | undefined;
  const nowRow = (it: Item) => (it.code && latest.get(it.code)) || [...it.ids].map(c => latest.get(c)).find(Boolean)
    || (it.code ? (others ??= lastOf(Object.values(ctx.catalogs))).get(it.code) : undefined);
  // 남은 자리. 학점 이월분은 재수강에 쓰지 않는다: 이월받은 학기는 이월 없는 상한까지만, 졸업 계획이 이월을 쓴 학기의 앞 학기는 그만큼 남겨 둔다(앞 학기에 더 넣으면 이월이 줄어든다)
  const cin = (t: Term) => plan.carry?.find(c => c.to === t)?.n ?? 0, own = (t: Term) => (plan.lim[t] ?? 0) - cin(t), ld = (t: Term) => plan.load[t] ?? 0;
  const keep = (t: Term) => { const c = plan.carry?.find(x => x.from === t); return c ? Math.max(0, ld(c.to) - own(c.to)) : 0; };
  const terms = [...plan.fut, ...plan.sea], room = (t: Term) => Math.max(0, Math.min(own(t) - ld(t), keep(t) ? policy.termMax - ld(t) - keep(t) : Infinity));

  // 후보: 평점에 들어간 기록(재수강 이전 기록·나중에 다시 든 F는 빠져 있다) 중 재수강할 수 있는 성적. 최근 기록부터 보고 같은 학수번호는 한 번만
  const cand: { it: Item; row: Row; g: string; gain: number; dcr: number; ts: Term[] }[] = [], skipped: RetakeSkip[] = [], seen = new Set<string>();
  for (const it of [...a.items].sort((x, y) => termOrd(y.term) - termOrd(x.term))) {
    const g = grade(it);
    if (it.planned || !(it.cr > 0) || !ok.has(g) || !(g in scale) || scale[g] >= top) continue;
    if (it.out && !(it.out === 'fail' && !later(it))) continue;
    if (it.code && seen.has(it.code)) continue;
    if (it.code) seen.add(it.code);
    const row = nowRow(it);
    if (!row) { skipped.push({ code: it.code ?? '', name: it.name, grade: g, why: 'gone' }); continue; }
    // 들을 수 있는 학기: 정규학기는 개설 학기(권장 학기·alt), 계절학기는 계절 허용 과목(전공 아님). plan.ts canIn과 같은 기준
    const hs = row.s ? new Set([row.s, ...String(row.alt || '').split(',').filter(Boolean).map(x => +x.split('-')[1])]) : null;
    const sea = !!policy.season.offered && match({ ...it, out: undefined }, policy.season.offered) && !it.tags.has('major');
    const open = terms.filter(t => (isSea(t) ? sea : !hs || hs.has(half(t))));
    if (!open.length) { skipped.push({ code: it.code ?? '', name: it.name, grade: g, why: 'noTerm' }); continue; }
    cand.push({ it, row, g, gain: row.cr * top - it.cr * scale[g], dcr: row.cr - it.cr, ts: open.filter(t => row.cr <= room(t)) });
  }

  // 예상 최종 평점 = (현재 평점 × 현재 학점 + 예상 평균 × 앞으로 들을 학점 + 이득 합) ÷ (현재 학점 + 앞으로 들을 학점 + 학점 변화 합)
  // ponytail: 앞으로 들을 학점 = 성적 없는 수강 중·계획 기록 + 졸업 계획 추천 학점. P/NP 과목도 들어간다(대개 1~2학점이라 오차 작음)
  const fut = a.items.filter(it => !it.out && it.cr > 0 && !grade(it) && !attempt(it)).reduce((s, it) => s + it.cr, 0) + plan.rows.reduce((s, r) => s + r.cr, 0);
  const regs = Object.keys(G.terms).filter(t => /-[12]$/.test(t)).sort((x, y) => termOrd(x) - termOrd(y)).slice(-2).map(t => G.terms[t]);
  const regCr = regs.reduce((s, x) => s + x.cr, 0);
  const expect = opts.expect ?? (regCr ? regs.reduce((s, x) => s + x.gpa * x.cr, 0) / regCr : G.gpa);
  const max = Math.max(...Object.values(scale));
  const final = (e: number, gain: number, dcr = 0) => Math.min(max, Math.max(0, (G.gpa * G.cr + e * fut + heldGain + gain) / (G.cr + fut + dcr)));

  // 정수계획: x[후보, 학기] ∈ {0,1}. 학기마다 남은 자리, 과목당 한 번
  const X: [number, Term, string][] = [];
  cand.forEach((c, k) => c.ts.forEach((t, j) => X.push([k, t, `x${k}_${j}`])));
  const solve = (mode: 'max' | 'target', need = 0, T = 0): number[] | null => {
    if (!X.length) return mode === 'max' || need <= 0 ? [] : null;
    const cons: string[] = [];
    cand.forEach((_, k) => { const vs = X.filter(x => x[0] === k).map(x => x[2]); if (vs.length > 1) cons.push(`once${k}: ${vs.join(' + ')} <= 1`); });
    terms.forEach((t, i) => { const vs = X.filter(x => x[1] === t); if (vs.length) cons.push(`cap${i}: ${vs.map(([k, , v]) => `+ ${num(cand[k].row.cr)} ${v}`).join(' ')} <= ${num(room(t))}`); });
    // 동점 처리 계수 0.001: 이득은 0.5 단위, 학점은 1 단위라 주 목적을 뒤집지 않는다
    const obj = X.map(([k, , v]) => { const c = cand[k]; return mode === 'max' ? `+ ${num(0.001 * c.row.cr - c.gain)} ${v}` : `+ ${num(c.row.cr - 0.001 * c.gain)} ${v}`; });
    // 목표: (S + Σ이득) ÷ (D + Σ학점 변화) ≥ T  ⇔  Σ(이득 − T × 학점 변화) ≥ T × D − S = need
    if (mode === 'target') cons.push(`goal: ${X.map(([k, , v]) => `+ ${num(cand[k].gain - T * cand[k].dcr)} ${v}`).join(' ')} >= ${num(need - 1e-9)}`);
    const lp = `Minimize\n obj: ${obj.join(' ')}\nSubject To\n${cons.map(c => ' ' + c).join('\n')}\nBinaries\n ${X.map(x => x[2]).join(' ')}\nEnd`;
    let r: any;
    try { r = highs.solve(lp, { output_flag: false, time_limit: 1, mip_rel_gap: 0, mip_abs_gap: 1e-6 }); } catch { return null; }
    if (r.Status !== 'Optimal') return null;
    return X.map(([, , v]) => Math.round(r.Columns[v]?.Primal ?? 0));
  };

  let target: number | undefined, met: boolean | undefined, pick: number[] | null = null;
  if (opts.target != null) {
    target = opts.target;
    const need = target * (G.cr + fut) - G.gpa * G.cr - heldGain - expect * fut; // 목표를 넘는 데 필요한 이득 합
    pick = need <= 1e-9 ? X.map(() => 0) : solve('target', need, target);
    met = !!pick;
  }
  pick ??= solve('max') ?? X.map(() => 0);
  const rows: RetakeRow[] = X.filter((_, i) => pick![i]).map(([k, t]) => { const c = cand[k];
    return { term: t, code: c.row.c, name: c.row.n, cr: c.row.cr, grade: c.g, gain: c.gain, dcr: c.dcr }; })
    .sort((x, y) => terms.indexOf(x.term) - terms.indexOf(y.term) || y.gain - x.gain);
  const gain = rows.reduce((s, r) => s + r.gain, 0), dcr = rows.reduce((s, r) => s + r.dcr, 0);
  return { rows, skipped, gain, expect, held: held.map(it => ({ code: it.code ?? '', cr: it.cr })), final: [final(expect - 0.3, gain, dcr), final(expect, gain, dcr), final(expect + 0.3, gain, dcr)],
    ...(target != null ? { target, met } : {}) };
}
