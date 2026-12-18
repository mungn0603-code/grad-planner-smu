// 재수강 추천(ADR 0045)과 재수강 관리(ADR 0048: 과목별 목표 성적·묶음 비교·학점포기). 2단계 정수계획.
//
// 왜 있나: 평점을 올리려는 학생에게 "어느 과목을 언제 다시 들으면 가장 많이 오르나"를 알려 준다.
// 졸업 계획(1단계, plan.ts)을 먼저 확정하고, 학기마다 남은 자리에 재수강 과목만 넣는다(2단계).
// 한 모델에 합치지 않는 이유: plan.ts 목적식의 '추천 학점 최소'와 반대 방향인 이득 항이 섞이고,
// 졸업 과목이 재수강에 밀릴 수 있어서다. 2단계로 두면 졸업이 항상 먼저다(ADR 0045 대안 D·결과).
// 탐욕(이득 순·학점당 이득 순)은 자리가 모자랄 때 배낭 문제 반례로 틀린다(ADR 0045 대안 A·B, 검증 케이스 1).
//
// 불변식
// - 졸업 계획(plan.rows)은 읽기만 하고 바꾸지 않는다.
// - 재수강은 이전 기록을 지우고 새 성적으로 바꾼다. 과목의 이득 = 새 학점 × 목표 성적 평점 − 옛 학점 × 원래 평점,
//   분모는 (새 학점 − 옛 학점)만큼 바뀐다(대개 0). 목표 성적은 학생이 정하고(없으면 최고 성적) 최고 성적을 넘지 않는다.
// - 재수강 규정(가능한 성적·최고 성적·대체 과목)과 학점포기 규정은 policy.retake·policy.abandon 데이터에서만 읽는다. 엔진에 학교 숫자를 두지 않는다.
// - 학점포기는 평점과 빠지는 학점만 계산한다. 졸업요건 판정(audit)은 다시 하지 않는다(ADR 0048).
// - 풀이기가 없으면 null을 돌려준다(탐욕 대체는 만들지 않는다, ADR 0045 대안 A·B).
//
// 모드
// - 최대 모드: 예상 최종 평점 최대(Dinkelbach 반복, 같으면 재수강 학점 적게). 학점 변화가 없으면 이득 합 최대와 같다.
// - 목표 모드: 예상 최종 평점 ≥ 목표에서 재수강 학점 최소(못 넘으면 최대 모드 + met: false).
//
// 파일 구성: 1. 이미 다시 듣는 재수강 / 2. 신청할 과목·남은 자리 / 3. 후보 고르기 / 4. 예상 최종 평점 / 5. 정수계획 / 6. 결과 / 7. 묶음 비교 / 8. 학점포기
import type { Profile, Enrollment, Row, Term, Univ } from './types.ts';
import { audit, catalogsOf, match, replaced, termOrd, type Audit, type Ctx, type Item } from './audit.ts';
import { solver, regTerms, type Plan } from './plan.ts';

// expect: 앞으로 들을 과목의 예상 평균(없으면 최근 두 정규 학기 평균)
// grade: 재수강 목표 성적 일괄(gpa.scale 키, 없으면 최고 성적), grades: 과목별 목표 성적(예전 학수번호 → 성적)
// sem: 지금까지 다닌 정규학기 수(학점포기 조건), abandon: 학점포기로 고른 예전 학수번호
// maxCount: 목표 평점을 비웠을 때 추천할 최대 과목 수(기본 3, 0이면 무제한)
export interface RetakeOpts { target?: number; expect?: number; grade?: string; grades?: Record<string, string>; sem?: number; abandon?: string[]; maxCount?: number }
// code·name·cr: 지금 신청할 과목, grade·want: 예전 성적·목표 성적, dcr: 새 학점 − 옛 학점
// cat: 예전 기록의 이수구분(담을 때 그대로 넣어 다전공 과목의 재수강이 주전공으로 바뀌지 않게)
export interface RetakeRow { term: Term; code: string; name: string; cr: number; grade: string; want: string; gain: number; dcr: number; cat?: string }
// 바꾸기 후보(취향별로 같은 학기 자리에 대신 들을 수 있는 다른 재수강 과목)
export interface RetakeAlt { code: string; name: string; cr: number; grade: string; want: string; gain: number; dcr: number; up: number; cat?: string }
export interface RetakeSkip { code: string; name: string; grade: string; why: 'gone' | 'noTerm' } // gone: 최신 교육과정에 학수번호·대응 과목 없음, noTerm: 남은 학기에 열리지 않음
// 재수강할 수 있는 과목 하나(묶음 비교용). code·name·grade·cr: 예전 기록, to·toName·toCr: 지금 신청할 과목.
// set: now 같은 학수번호로 바로 재수강, alt 대체 과목(학교 대응표·policy.retake.alt, 따로 신청), ask 대체 과목을 모름(학과 문의).
// ask는 예전 학점 그대로 들었다고 보고 계산한다(화면에는 '추정'이라고 쓰지 않는다, ADR 0018)
// want: 목표 성적, up: 이 과목만 재수강했을 때 예상 평점이 오르는 폭
export interface RetakeCand { code: string; name: string; grade: string; cr: number; to?: string; toName?: string; toCr: number; set: 'now' | 'alt' | 'ask'; want: string; gain: number; dcr: number; up: number }
// 학점포기: ok 학기 수 조건을 채웠는가, list 고를 수 있는 과목, on 실제로 반영한 과목(한도 안), lost 빠지는 학점, gpa 반영한 예상 평점
export interface Abandon { ok: boolean; min: number; max: number; list: { code: string; name: string; grade: string; cr: number }[]; on: string[]; lost: number; gpa: number }
export interface Retake {
  rows: RetakeRow[]; alts: Record<string, RetakeAlt[]>; skipped: RetakeSkip[]; gain: number; expect: number;
  held: { code: string; cr: number }[]; // 이미 담았거나 듣는 중인 재수강(예전 성적이 아직 평점에 있음). 최종 평점에 목표 성적으로 넣는다
  final: number; // 예상 최종 평점(추천한 재수강을 목표 성적으로, 남은 과목은 예상 평균으로)
  calc: { num: number; den: number; max: number }; // 재수강 과목 바꾸기 뒤 예상 최종 평점을 다시 계산하기 위한 기준 분자·분모·최고 평점
  best: number; // 후보를 모두 최고 성적으로 재수강했을 때
  cands: RetakeCand[]; // 오르는 폭이 큰 순
  // 묶음 비교(남은 자리와 상관없이 그 묶음을 모두 재수강했을 때): base 재수강 없음, now 바로 재수강 묶음, both 바로 재수강 + 대체·문의 묶음
  sets: { base: number; now: number; both: number; nowCr: number; altCr: number };
  abandon?: Abandon;
  target?: number; met?: boolean;
}

const isSea = (t: Term) => /-[SW]$/.test(t), half = (t: Term) => +t.split('-')[1];
const num = (v: number) => (Math.round(v * 1e6) / 1e6).toString();

// 재수강 없이 본 예상 최종 평점의 기준(풀이기 없이 계산). planRetake와 화면(재수강을 껐을 때)이 같은 값을 쓴다.
// base: audit(p, es, ctx) 결과, rows: 졸업 계획 추천 행. 평점 척도나 현재 평점이 없으면 null
export function gpaBaseline(base: Audit, es: Enrollment[], policy: Univ['policy'], rows: { cr: number }[], opts: RetakeOpts = {}) {
  const scale = policy.gpa?.scale, gpaNow = base.gpa;
  if (!scale || !gpaNow) return null;
  const top = scale[policy.retake.maxGrade];
  const grade = (it: Item) => es[it.i]?.grade?.trim().toUpperCase() ?? '';
  // 같은 과목(학수번호·대응 과목)을 나중 학기에 또 들었는가(성적 유무와 상관없이)
  const later = (it: Item) => base.items.some(o =>
    !o.out && o !== it && termOrd(o.term) > termOrd(it.term) && [...o.ids].some(c => it.ids.has(c)));
  const rep = replaced(base.items, es), pt = (it: Item) => scale[grade(it)];
  // 목표 성적: 과목별 > 일괄 > 최고 성적. 척도에 없는 값은 최고 성적, 최고 성적보다 높으면 최고 성적으로 본다
  const want = (it: Item) => opts.grades?.[it.code ?? ''] ?? opts.grade ?? policy.retake.maxGrade;
  const wantPt = (it: Item) => Math.min(scale[want(it)] ?? top, top);

  // 이미 다시 듣는 재수강: 담았거나 수강 중인 재수강은 예전 기록이 평점에 남아 있고 나중 시도는 성적이 없다.
  // 이득은 목표 성적으로 보고, 나중 시도 학점은 분모에 넣지 않는다(두 번 세면 예상 평점이 낮게 나온다)
  const held = base.items.filter(it =>
    !it.planned && it.cr > 0 && pt(it) != null && (it.out === 'retake' || it.out === 'fail') && !rep(it) && later(it));
  const heldGain = held.reduce((s, it) => s + it.cr * Math.max(0, wantPt(it) - pt(it)), 0);
  const attempt = (o: Item) => held.some(h => termOrd(o.term) > termOrd(h.term) && [...o.ids].some(c => h.ids.has(c)));

  // 예상 최종 평점 = (현재 평점 × 현재 학점 + 예상 평균 × 앞으로 들을 학점 + 이득 합) ÷ (현재 학점 + 앞으로 들을 학점 + 학점 변화 합)
  // ponytail: 앞으로 들을 학점 = 성적 없는 수강 중·계획 기록 + 졸업 계획 추천 학점. P/NP 과목도 들어간다(대개 1~2학점이라 오차 작음)
  const fut = base.items.filter(it => !it.out && it.cr > 0 && !grade(it) && !attempt(it)).reduce((s, it) => s + it.cr, 0)
    + rows.reduce((s, r) => s + r.cr, 0);
  const regs = Object.keys(gpaNow.terms).filter(t => /-[12]$/.test(t))
    .sort((x, y) => termOrd(x) - termOrd(y)).slice(-2).map(t => gpaNow.terms[t]);
  const regCr = regs.reduce((s, x) => s + x.cr, 0);
  const expect = opts.expect ?? (regCr ? regs.reduce((s, x) => s + x.gpa * x.cr, 0) / regCr : gpaNow.gpa);
  const max = Math.max(...Object.values(scale));
  // minus·lost: 학점포기로 빠지는 (평점 × 학점) 합과 학점 합
  const final = (e: number, gain: number, dcr = 0, minus = 0, lost = 0) =>
    Math.min(max, Math.max(0, (gpaNow.gpa * gpaNow.cr + e * fut + heldGain + gain - minus) / (gpaNow.cr + fut + dcr - lost)));
  return { scale, top, max, gpaNow, grade, later, want, wantPt, held, heldGain, fut, expect, final, base: final(expect, 0) };
}

export function planRetake(
  p: Profile, es: Enrollment[], ctx: Ctx,
  plan: Pick<Plan, 'rows' | 'fut' | 'sea' | 'load' | 'lim'> & Partial<Pick<Plan, 'carry'>>,
  opts: RetakeOpts = {},
): Retake | null {
  const { policy } = ctx.univ, highs = solver();
  if (!highs) return null;
  const base = audit(p, es, ctx), B = gpaBaseline(base, es, policy, plan.rows, opts);
  if (!B) return null;
  const { scale, top, gpaNow, grade, later, want, wantPt, held, heldGain, fut, expect, final } = B;
  const ok = new Set(policy.retake.eligible);

  // ── 2. 신청할 과목·남은 자리 ──
  // 지금 신청할 과목: 내 교육과정 최신 판에서 같은 학수번호나 대응 과목(학교 대응표, it.ids)
  // ponytail: 이름만 같은 다른 학수번호는 찾지 않는다. 학교는 같은 학수번호·대응 과목만 재수강으로 본다(이슈 #142)
  const latest = new Map<string, Row>();
  for (const c of catalogsOf(p, ctx)) {
    const eds = Object.keys(c.editions).sort();
    for (const r of c.editions[eds[eds.length - 1]]) if (!latest.has(r.c)) latest.set(r.c, r);
  }
  // 대응표에 없으면 policy.retake.alt(학과 공지의 대체 과목, 따로 신청)
  const alt = policy.retake.alt ?? {};
  const nowRow = (it: Item) => [...it.ids].map(c => latest.get(c)).find(Boolean) ?? (it.code && alt[it.code] ? latest.get(alt[it.code]) : undefined);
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
  // 폐지되어 재수강할 수 없는 과목(policy.abandon.codes)은 후보에서 빼고 학점포기 목록으로 보낸다
  const cand: { it: Item; row: Row; g: string; gain: number; dcr: number; open: Term[]; ts: Term[] }[] = [];
  const skipped: RetakeSkip[] = [], seen = new Set<string>(), asks: { it: Item; g: string }[] = [];
  const abCodes = new Set(policy.abandon?.codes ?? []), abList: Abandon['list'] = [];
  const eRule = policy.elearning, eSet = new Set(eRule?.codes ?? []);
  const ordOf = new Map(regTerms(p).map(x => [x.term, x.ord]));
  for (const it of [...base.items].sort((x, y) => termOrd(y.term) - termOrd(x.term))) {
    const g = grade(it), src = es[it.i]?.src;
    // 학점교류·편입 인정 과목은 재수강·학점포기 불가(국내대학 간 학점교류 시행세칙 제9조 ⑤⑥, 학점포기 안내)
    if (it.planned || !(it.cr > 0) || !ok.has(g) || !(g in scale) || scale[g] >= top || src === 'exchange' || src === 'transfer') continue;
    if (it.out && !(it.out === 'fail' && !later(it))) continue;
    if (it.code && seen.has(it.code)) continue;
    if (it.code) seen.add(it.code);
    // 현재 재수강 중인 과목은 학점포기 불가(학점포기 안내)
    if (it.code && abCodes.has(it.code)) { if (!later(it)) abList.push({ code: it.code, name: it.name, grade: g, cr: it.cr }); continue; }
    const row = nowRow(it);
    if (!row) { skipped.push({ code: it.code ?? '', name: it.name, grade: g, why: 'gone' }); asks.push({ it, g }); continue; }
    // 들을 수 있는 학기: 정규학기는 개설 학기(권장 학기·alt) 및 교양 e-러닝 최소 학기 순번, 계절학기는 계절 허용 과목(전공 아님). plan.ts canIn과 같은 기준
    const halves = row.s ? new Set([row.s, ...String(row.alt || '').split(',').filter(Boolean).map(x => +x.split('-')[1])]) : null;
    const sea = !!policy.season.offered && match({ ...it, out: undefined }, policy.season.offered) && !it.tags.has('major');
    const isElearnGe = eSet.has(row.c) && !it.tags.has('major');
    const open = terms.filter(t => (isSea(t) ? sea : (!halves || halves.has(half(t))) && (!isElearnGe || eRule?.minOrd == null || (ordOf.get(t) ?? 99) >= eRule.minOrd)));
    if (!open.length) { skipped.push({ code: it.code ?? '', name: it.name, grade: g, why: 'noTerm' }); continue; }
    cand.push({ it, row, g, gain: row.cr * wantPt(it) - it.cr * scale[g], dcr: row.cr - it.cr, open, ts: open.filter(t => row.cr <= room(t)) });
  }

  // ── 4. 예상 최종 평점 ── (gpaBaseline: 재수강을 켜지 않은 화면과 같은 기준)
  const max = B.max;

  // ── 5. 정수계획 ──
  // 변수 x[후보, 학기] ∈ {0,1}. 제약: 학기마다 남은 자리, 과목당 한 번
  const vars: [number, Term, string][] = []; // [후보 번호, 학기, 변수 이름]
  cand.forEach((c, k) => c.ts.forEach((t, j) => vars.push([k, t, `x${k}_${j}`])));
  const solve = (mode: 'max' | 'target', need = 0, T = 0, capCount?: number): number[] | null => {
    if (!vars.length) return mode === 'max' || need <= 0 ? [] : null;
    const cons: string[] = [];
    // 같은 신청 과목(row.c)은 한 번만 추천한다(두 예전 과목이 같은 대체 과목으로 가는 경우 포함)
    const byTarget = new Map<string, string[]>();
    vars.forEach(([k, , v]) => { const tc = cand[k].row.c; (byTarget.get(tc) || byTarget.set(tc, []).get(tc)!).push(v); });
    let oi = 0;
    for (const vs of byTarget.values()) if (vs.length > 1) cons.push(`once${oi++}: ${vs.join(' + ')} <= 1`);
    terms.forEach((t, i) => {
      const vs = vars.filter(x => x[1] === t);
      if (vs.length) cons.push(`cap${i}: ${vs.map(([k, , v]) => `+ ${num(cand[k].row.cr)} ${v}`).join(' ')} <= ${num(room(t))}`);
    });
    if (mode === 'max' && capCount != null && capCount > 0) {
      cons.push(`cnt: ${vars.map(([, , v]) => `+ 1 ${v}`).join(' ')} <= ${capCount}`);
    }
    // 동점 처리 계수 0.001: 이득은 0.5 단위, 학점은 1 단위라 주 목적을 뒤집지 않는다.
    // 최대 모드의 T는 Dinkelbach 기준 평점 λ: 이득 − λ × 학점 변화를 최대로(학점 변화가 0이면 이득 최대와 같다)
    const obj = vars.map(([k, , v]) => {
      const c = cand[k];
      return mode === 'max' ? `+ ${num(0.001 * c.row.cr - (c.gain - T * c.dcr))} ${v}` : `+ ${num(c.row.cr - 0.001 * c.gain)} ${v}`;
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
  // 목표를 못 넘으면(또는 목표가 없으면) 최대 모드로 평점을 가장 많이 올리는 안을 보여 준다.
  // 평점은 (S + Σ이득) ÷ (D + Σ학점 변화)라 이득 합 최대가 평점 최대가 아니다(학점이 늘어난 과목은 이득이 있어도 평점을 내릴 수 있다).
  // Dinkelbach: λ = 지금 안의 평점으로 두고 Σ(이득 − λ × 학점 변화)를 최대로 푼다. 값이 0보다 크면 평점이 오른 새 안으로 λ를 올려 다시 푼다.
  // 빈 안(값 0)이 늘 가능하므로 고른 안의 평점은 재수강 없음보다 낮아지지 않는다
  if (!pick) {
    // 목표 평점이 없을 때는 현실적인 범위(기본 최대 3과목) 안에서 평점을 가장 많이 올리는 조합을 고른다
    const capCount = opts.target == null ? (opts.maxCount === 0 ? undefined : (opts.maxCount ?? 3)) : undefined;
    const S = gpaNow.gpa * gpaNow.cr + expect * fut + heldGain, D = gpaNow.cr + fut;
    const ratio = (x: number[]) => {
      const g = vars.reduce((s, [k], i) => s + (x[i] ? cand[k].gain : 0), 0), d = vars.reduce((s, [k], i) => s + (x[i] ? cand[k].dcr : 0), 0);
      return D + d > 0 ? (S + g) / (D + d) : -Infinity;
    };
    let lam = D > 0 ? S / D : 0, best = vars.map(() => 0);
    for (let it = 0; it < 8; it++) {
      const x = solve('max', 0, lam, capCount); if (!x) break;
      const r = ratio(x);
      if (!(r > lam + 1e-12)) break; // 더 오르는 안이 없다(λ가 최적 평점)
      best = x; lam = r;
    }
    pick = best;
  }
  const rows: RetakeRow[] = vars.filter((_, i) => pick![i]).map(([k, t]) => {
    const c = cand[k];
    return { term: t, code: c.row.c, name: c.row.n, cr: c.row.cr, grade: c.g, want: want(c.it), gain: c.gain, dcr: c.dcr, ...(c.it.cat ? { cat: c.it.cat } : {}) };
  }).sort((x, y) => terms.indexOf(x.term) - terms.indexOf(y.term) || y.gain - x.gain);
  const gain = rows.reduce((s, r) => s + r.gain, 0), dcr = rows.reduce((s, r) => s + r.dcr, 0);

  // ── 7. 묶음 비교·바꾸기 후보 ──
  // 남은 자리와 상관없이 그 묶음을 모두 재수강했을 때. 대체·문의 묶음은 바로 재수강 묶음 위에 더한 값으로 본다(ADR 0048)
  const base0 = B.base;
  // 바꾸기 후보: 추천된 각 재수강 과목 자리에 같은 학기 개설 + 남은 자리 안에 들어가는 다른 재수강 후보(오르는 폭 큰 순).
  // 평점을 실제로 올리는 후보만(이득이 있어도 학점이 늘어 평점이 내려가는 과목은 뺀다)
  const alts: Record<string, RetakeAlt[]> = {};
  for (const r of rows) {
    const used = rows.filter(x => x.term === r.term).reduce((s, x) => s + x.cr, 0);
    const avail = room(r.term) - used + r.cr;
    const seenAlt = new Set<string>();
    alts[`${r.term}|${r.code}`] = cand
      .filter(c => c.row.c !== r.code && c.gain > 0 && c.open.includes(r.term) && c.row.cr <= avail)
      .map(c => ({ code: c.row.c, name: c.row.n, cr: c.row.cr, grade: c.g, want: want(c.it), gain: c.gain, dcr: c.dcr, up: final(expect, c.gain, c.dcr) - base0, ...(c.it.cat ? { cat: c.it.cat } : {}) }))
      .filter(x => x.up > 1e-12)
      .sort((x, y) => y.up - x.up || y.gain - x.gain)
      .filter(x => !seenAlt.has(x.code) && (seenAlt.add(x.code), true));
  }
  const cands: RetakeCand[] = [
    ...cand.map(c => ({ code: c.it.code ?? '', name: c.it.name, grade: c.g, cr: c.it.cr, to: c.row.c, toName: c.row.n, toCr: c.row.cr,
      set: c.row.c === c.it.code ? 'now' as const : 'alt' as const, want: want(c.it), gain: c.gain, dcr: c.dcr })),
    ...asks.map(({ it, g }) => ({ code: it.code ?? '', name: it.name, grade: g, cr: it.cr, toCr: it.cr, set: 'ask' as const, want: want(it), gain: it.cr * (wantPt(it) - scale[g]), dcr: 0 })),
  ].map(c => ({ ...c, up: final(expect, c.gain, c.dcr) - base0 })).sort((x, y) => y.up - x.up);
  const sum = (xs: RetakeCand[], f: (c: RetakeCand) => number) => xs.reduce((s, c) => s + f(c), 0);
  const nowSet = cands.filter(c => c.set === 'now'), altSet = cands.filter(c => c.set !== 'now');
  const sets = {
    base: base0, now: final(expect, sum(nowSet, c => c.gain), sum(nowSet, c => c.dcr)), both: final(expect, sum(cands, c => c.gain), sum(cands, c => c.dcr)),
    nowCr: sum(nowSet, c => c.toCr), altCr: sum(altSet, c => c.toCr),
  };
  const best = final(expect, sum(cands, c => c.toCr * top - c.cr * scale[c.grade]), sum(cands, c => c.dcr));

  // ── 8. 학점포기 ──
  // 정규학기 수 조건을 채웠을 때만, 고른 순서대로 한도 학점까지 반영한다. 추천한 재수강 위에 더한 예상 평점
  let abandon: Abandon | undefined;
  const A = policy.abandon;
  if (A) {
    const okSem = (opts.sem ?? 0) >= A.minSem, on: string[] = [];
    let lost = 0, minus = 0;
    if (okSem) for (const code of opts.abandon ?? []) {
      const x = abList.find(a => a.code === code);
      if (!x || on.includes(code) || lost + x.cr > A.maxCr) continue;
      on.push(code); lost += x.cr; minus += x.cr * scale[x.grade];
    }
    abandon = { ok: okSem, min: A.minSem, max: A.maxCr, list: abList, on, lost, gpa: final(expect, gain, dcr, minus, lost) };
  }
  return {
    rows, alts, skipped, gain, expect,
    held: held.map(it => ({ code: it.code ?? '', cr: it.cr })),
    final: final(expect, gain, dcr),
    calc: { num: gpaNow.gpa * gpaNow.cr + expect * fut + heldGain, den: gpaNow.cr + fut, max },
    best, cands, sets,
    ...(abandon ? { abandon } : {}),
    ...(target != null ? { target, met } : {}),
  };
}
