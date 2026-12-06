// 재수강 추천(ADR 0045). 2단계 정수계획.
//
// 왜 있나: 평점을 올리려는 학생에게 "어느 과목을 언제 다시 들으면 가장 많이 오르나"를 알려 준다.
// 졸업 계획(1단계, plan.ts)을 먼저 확정하고, 학기마다 남은 자리에 재수강 과목만 넣는다(2단계).
// 한 모델에 합치지 않는 이유: plan.ts 목적식의 '추천 학점 최소'와 반대 방향인 이득 항이 섞이고,
// 졸업 과목이 재수강에 밀릴 수 있어서다. 2단계로 두면 졸업이 항상 먼저다(ADR 0045 대안 D·결과).
// 탐욕(이득 순·학점당 이득 순)은 자리가 모자랄 때 배낭 문제 반례로 틀린다(ADR 0045 대안 A·B, 검증 케이스 1).
//
// 불변식
// - 졸업 계획(plan.rows)은 읽기만 하고 바꾸지 않는다.
// - 재수강은 이전 기록을 지우고 새 성적으로 바꾼다. 과목의 이득 = 새 학점 × 최고 성적 평점 − 옛 학점 × 원래 평점,
//   분모는 (새 학점 − 옛 학점)만큼 바뀐다(대개 0).
// - 재수강 규정(가능한 성적·최고 성적)은 policy.retake 데이터에서만 읽는다. 엔진에 학교 숫자를 두지 않는다.
// - 풀이기가 없으면 null을 돌려준다(탐욕 대체는 만들지 않는다, ADR 0045 대안 A·B).
//
// 모드
// - 최대 모드: 이득 합 최대(같으면 재수강 학점 적게).
// - 목표 모드: 예상 최종 평점 ≥ 목표에서 재수강 학점 최소(못 넘으면 최대 모드 + met: false).
//
// 파일 구성: 1. 이미 다시 듣는 재수강 / 2. 신청할 과목·남은 자리 / 3. 후보 고르기 / 4. 예상 최종 평점 / 5. 정수계획 / 6. 결과
import type { Profile, Enrollment, Row, Term } from './types.ts';
import { audit, catalogsOf, match, replaced, termOrd, type Ctx, type Item } from './audit.ts';
import { solver, type Plan } from './plan.ts';

export interface RetakeOpts { target?: number; expect?: number } // expect: 앞으로 들을 과목의 예상 평균(없으면 최근 두 정규 학기 평균)
// code·name·cr: 지금 신청할 과목, dcr: 새 학점 − 옛 학점
export interface RetakeRow { term: Term; code: string; name: string; cr: number; grade: string; gain: number; dcr: number }
export interface RetakeSkip { code: string; name: string; grade: string; why: 'gone' | 'noTerm' } // gone: 최신 교육과정에 학수번호·대응 과목 없음, noTerm: 남은 학기에 열리지 않음
export interface Retake {
  rows: RetakeRow[]; skipped: RetakeSkip[]; gain: number; expect: number;
  held: { code: string; cr: number }[]; // 이미 담았거나 듣는 중인 재수강(예전 성적이 아직 평점에 있음). 최종 평점에 A로 넣는다
  final: [number, number, number]; // 예상 최종 평점: 예상 평균 −0.3, 그대로, +0.3일 때
  target?: number; met?: boolean;
}

const isSea = (t: Term) => /-[SW]$/.test(t), half = (t: Term) => +t.split('-')[1];
const num = (v: number) => (Math.round(v * 1e6) / 1e6).toString();

export function planRetake(
  p: Profile, es: Enrollment[], ctx: Ctx,
  plan: Pick<Plan, 'rows' | 'fut' | 'sea' | 'load' | 'lim'> & Partial<Pick<Plan, 'carry'>>,
  opts: RetakeOpts = {},
): Retake | null {
  const { policy } = ctx.univ, scale = policy.gpa?.scale, highs = solver();
  if (!scale || !highs) return null;
  const base = audit(p, es, ctx), gpaNow = base.gpa;
  if (!gpaNow) return null;
  const top = scale[policy.retake.maxGrade], ok = new Set(policy.retake.eligible);
  const grade = (it: Item) => es[it.i]?.grade?.trim().toUpperCase() ?? '';
  // 같은 과목(학수번호·대응 과목)을 나중 학기에 또 들었는가(성적 유무와 상관없이)
  const later = (it: Item) => base.items.some(o =>
    !o.out && o !== it && termOrd(o.term) > termOrd(it.term) && [...o.ids].some(c => it.ids.has(c)));
  const rep = replaced(base.items, es), pt = (it: Item) => scale[grade(it)];

  // ── 1. 이미 다시 듣는 재수강 ──
  // 담았거나 수강 중인 재수강: 예전 기록이 평점에 남아 있고 나중 시도는 성적이 없다.
  // 이득은 추천과 같이 최고 성적으로 보고, 나중 시도 학점은 분모에 넣지 않는다(두 번 세면 예상 평점이 낮게 나온다)
  const held = base.items.filter(it =>
    !it.planned && it.cr > 0 && pt(it) != null && (it.out === 'retake' || it.out === 'fail') && !rep(it) && later(it));
  const heldGain = held.reduce((s, it) => s + it.cr * Math.max(0, top - pt(it)), 0);
  const attempt = (o: Item) => held.some(h => termOrd(o.term) > termOrd(h.term) && [...o.ids].some(c => h.ids.has(c)));

  // ── 2. 신청할 과목·남은 자리 ──
  // 지금 신청할 과목: 내 교육과정 최신 판에서 같은 학수번호나 대응 과목(학교 대응표, it.ids)
  // ponytail: 이름만 같은 다른 학수번호는 찾지 않는다. 학교는 같은 학수번호·대응 과목만 재수강으로 본다(이슈 #142)
  const latest = new Map<string, Row>();
  for (const c of catalogsOf(p, ctx)) {
    const eds = Object.keys(c.editions).sort();
    for (const r of c.editions[eds[eds.length - 1]]) if (!latest.has(r.c)) latest.set(r.c, r);
  }
  const nowRow = (it: Item) => [...it.ids].map(c => latest.get(c)).find(Boolean);
  // 남은 자리. 학점 이월분은 재수강에 쓰지 않는다: 이월받은 학기는 이월 없는 상한까지만,
  // 졸업 계획이 이월을 쓴 학기의 앞 학기는 그만큼 남겨 둔다(앞 학기에 더 넣으면 이월이 줄어 졸업 계획이 깨진다)
  const carryIn = (t: Term) => plan.carry?.find(c => c.to === t)?.n ?? 0;
  const ownLim = (t: Term) => (plan.lim[t] ?? 0) - carryIn(t);
  const loadOf = (t: Term) => plan.load[t] ?? 0;
  const keep = (t: Term) => {
    const c = plan.carry?.find(x => x.from === t);
    return c ? Math.max(0, loadOf(c.to) - ownLim(c.to)) : 0;
  };
  const terms = [...plan.fut, ...plan.sea];
  const room = (t: Term) => Math.max(0, Math.min(ownLim(t) - loadOf(t), keep(t) ? policy.termMax - loadOf(t) - keep(t) : Infinity));

  // ── 3. 후보 고르기 ──
  // 평점에 들어간 기록(재수강 이전 기록·나중에 다시 든 F는 빠져 있다) 중 재수강할 수 있는 성적.
  // 최근 기록부터 보고 같은 학수번호는 한 번만(같은 과목을 두 번 추천하지 않게)
  const cand: { it: Item; row: Row; g: string; gain: number; dcr: number; ts: Term[] }[] = [];
  const skipped: RetakeSkip[] = [], seen = new Set<string>();
  for (const it of [...base.items].sort((x, y) => termOrd(y.term) - termOrd(x.term))) {
    const g = grade(it);
    if (it.planned || !(it.cr > 0) || !ok.has(g) || !(g in scale) || scale[g] >= top) continue;
    if (it.out && !(it.out === 'fail' && !later(it))) continue;
    if (it.code && seen.has(it.code)) continue;
    if (it.code) seen.add(it.code);
    const row = nowRow(it);
    if (!row) { skipped.push({ code: it.code ?? '', name: it.name, grade: g, why: 'gone' }); continue; }
    // 들을 수 있는 학기: 정규학기는 개설 학기(권장 학기·alt), 계절학기는 계절 허용 과목(전공 아님). plan.ts canIn과 같은 기준
    const halves = row.s ? new Set([row.s, ...String(row.alt || '').split(',').filter(Boolean).map(x => +x.split('-')[1])]) : null;
    const sea = !!policy.season.offered && match({ ...it, out: undefined }, policy.season.offered) && !it.tags.has('major');
    const open = terms.filter(t => (isSea(t) ? sea : !halves || halves.has(half(t))));
    if (!open.length) { skipped.push({ code: it.code ?? '', name: it.name, grade: g, why: 'noTerm' }); continue; }
    cand.push({ it, row, g, gain: row.cr * top - it.cr * scale[g], dcr: row.cr - it.cr, ts: open.filter(t => row.cr <= room(t)) });
  }

  // ── 4. 예상 최종 평점 ──
  // 예상 최종 평점 = (현재 평점 × 현재 학점 + 예상 평균 × 앞으로 들을 학점 + 이득 합) ÷ (현재 학점 + 앞으로 들을 학점 + 학점 변화 합)
  // ponytail: 앞으로 들을 학점 = 성적 없는 수강 중·계획 기록 + 졸업 계획 추천 학점. P/NP 과목도 들어간다(대개 1~2학점이라 오차 작음)
  const fut = base.items.filter(it => !it.out && it.cr > 0 && !grade(it) && !attempt(it)).reduce((s, it) => s + it.cr, 0)
    + plan.rows.reduce((s, r) => s + r.cr, 0);
  const regs = Object.keys(gpaNow.terms).filter(t => /-[12]$/.test(t))
    .sort((x, y) => termOrd(x) - termOrd(y)).slice(-2).map(t => gpaNow.terms[t]);
  const regCr = regs.reduce((s, x) => s + x.cr, 0);
  const expect = opts.expect ?? (regCr ? regs.reduce((s, x) => s + x.gpa * x.cr, 0) / regCr : gpaNow.gpa);
  const max = Math.max(...Object.values(scale));
  const final = (e: number, gain: number, dcr = 0) =>
    Math.min(max, Math.max(0, (gpaNow.gpa * gpaNow.cr + e * fut + heldGain + gain) / (gpaNow.cr + fut + dcr)));

  // ── 5. 정수계획 ──
  // 변수 x[후보, 학기] ∈ {0,1}. 제약: 학기마다 남은 자리, 과목당 한 번
  const vars: [number, Term, string][] = []; // [후보 번호, 학기, 변수 이름]
  cand.forEach((c, k) => c.ts.forEach((t, j) => vars.push([k, t, `x${k}_${j}`])));
  const solve = (mode: 'max' | 'target', need = 0, T = 0): number[] | null => {
    if (!vars.length) return mode === 'max' || need <= 0 ? [] : null;
    const cons: string[] = [];
    cand.forEach((_, k) => {
      const vs = vars.filter(x => x[0] === k).map(x => x[2]);
      if (vs.length > 1) cons.push(`once${k}: ${vs.join(' + ')} <= 1`);
    });
    terms.forEach((t, i) => {
      const vs = vars.filter(x => x[1] === t);
      if (vs.length) cons.push(`cap${i}: ${vs.map(([k, , v]) => `+ ${num(cand[k].row.cr)} ${v}`).join(' ')} <= ${num(room(t))}`);
    });
    // 동점 처리 계수 0.001: 이득은 0.5 단위, 학점은 1 단위라 주 목적을 뒤집지 않는다
    const obj = vars.map(([k, , v]) => {
      const c = cand[k];
      return mode === 'max' ? `+ ${num(0.001 * c.row.cr - c.gain)} ${v}` : `+ ${num(c.row.cr - 0.001 * c.gain)} ${v}`;
    });
    // 목표: (S + Σ이득) ÷ (D + Σ학점 변화) ≥ T  ⇔  Σ(이득 − T × 학점 변화) ≥ T × D − S = need.
    // 분수 제약을 양변에 분모를 곱해 선형으로 바꾼다(분모가 양수일 때 같은 뜻)
    if (mode === 'target') cons.push(`goal: ${vars.map(([k, , v]) => `+ ${num(cand[k].gain - T * cand[k].dcr)} ${v}`).join(' ')} >= ${num(need - 1e-9)}`);
    const lp = `Minimize\n obj: ${obj.join(' ')}\nSubject To\n${cons.map(c => ' ' + c).join('\n')}\nBinaries\n ${vars.map(x => x[2]).join(' ')}\nEnd`;
    let r: any;
    try { r = highs.solve(lp, { output_flag: false, time_limit: 1, mip_rel_gap: 0, mip_abs_gap: 1e-6 }); } catch { return null; }
    if (r.Status !== 'Optimal') return null;
    return vars.map(([, , v]) => Math.round(r.Columns[v]?.Primal ?? 0));
  };

  // ── 6. 결과 ──
  let target: number | undefined, met: boolean | undefined, pick: number[] | null = null;
  if (opts.target != null) {
    target = opts.target;
    const need = target * (gpaNow.cr + fut) - gpaNow.gpa * gpaNow.cr - heldGain - expect * fut; // 목표를 넘는 데 필요한 이득 합
    pick = need <= 1e-9 ? vars.map(() => 0) : solve('target', need, target);
    met = !!pick;
  }
  // 목표를 못 넘으면(또는 목표가 없으면) 최대 모드로 가장 많이 올리는 안을 보여 준다
  pick ??= solve('max') ?? vars.map(() => 0);
  const rows: RetakeRow[] = vars.filter((_, i) => pick![i]).map(([k, t]) => {
    const c = cand[k];
    return { term: t, code: c.row.c, name: c.row.n, cr: c.row.cr, grade: c.g, gain: c.gain, dcr: c.dcr };
  }).sort((x, y) => terms.indexOf(x.term) - terms.indexOf(y.term) || y.gain - x.gain);
  const gain = rows.reduce((s, r) => s + r.gain, 0), dcr = rows.reduce((s, r) => s + r.dcr, 0);
  return {
    rows, skipped, gain, expect,
    held: held.map(it => ({ code: it.code ?? '', cr: it.cr })),
    final: [final(expect - 0.3, gain, dcr), final(expect, gain, dcr), final(expect + 0.3, gain, dcr)],
    ...(target != null ? { target, met } : {}),
  };
}
