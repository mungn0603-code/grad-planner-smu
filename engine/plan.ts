// 남은 학기 추천(ADR 0003).
//
// 왜 있나: "남은 학기에 무엇을 들어야 졸업하나"를 최적으로 찾는다. 첫 앱(수뭉이)은 탐욕 규칙을 덧대다 회귀가 4건 → 9건으로 늘었고,
// 3,700개 사례 중 34.5%에서 최적보다 덜 채웠다. 문제를 정수계획으로 다시 분류해 HiGHS로 정확히 푼다(docs/ARCHITECTURE.md §4).
//
// 불변식
// - 목적은 사전식 우선순위다: ① 요건 부족분 ② 학기 최소학점 부족분 ③ 추천 학점 ④ 취향(관심 트랙·권장 학기·정규학기).
//   계수 크기(×1000 / ×10 / ×1 / 0.0001 단위)로 우선순위를 만든다. 아래 숫자를 바꿀 때는 ①~③이 뒤집히지 않는지 먼저 따진다.
// - 결과는 정수계획이든 탐욕이든 평가기(audit.ts)로 다시 판정한다. 판정 기준은 평가기 한 곳이다.
// - 풀이기를 못 쓰거나 시간 안에 해를 못 찾으면 첫 앱 수뭉이(smPlan)를 옮긴 가중 탐욕 + 1과목 수리로 대신한다.
// - 학교 숫자(학기 상한·최소학점·이월·계절학기)는 policy 데이터에서만 읽는다.
//
// 파일 구성
//   1. 풀이기 불러오기·타입 / 2. 학기 계산 / 3. 채울 칸 모으기 / 4. 부족분 척도 / 5. 준비(prepare)·채점(score)
//   6. 추천(plan): 6-1 하한·용량 / 6-2 정확 풀이(정수계획) / 6-3 대체 탐욕·수리 / 6-4 결과·이월·바꾸기 후보
import loadHighs from 'highs';
import type { Profile, Enrollment, Rule, Result, Filter, Row, Term } from './types.ts';
import { audit, resolve, match, strips, catalogsOf, pickSet, termOrd, type Ctx, type Item, type Audit } from './audit.ts';
import { nameKey } from './data.ts';

// ── 1. 풀이기 불러오기·타입 ──
// Node는 여기서 바로 불러온다. 브라우저(Web Worker)는 highs.wasm 위치를 알려야 하므로 initHighs({ locateFile })를 먼저 부른다.
// 못 불러오면 탐욕으로 대체
let highs = (globalThis as any).process?.versions?.node ? await loadHighs().catch(() => null) : null;
export async function initHighs(settings?: Parameters<typeof loadHighs>[0]) {
  highs = await loadHighs(settings).catch(() => null);
  return !!highs;
}
export const solver = () => highs; // 재수강 추천(retake.ts)이 같은 풀이기를 쓴다

// overload: 초과 신청할 정규학기 목록(ADR 0045 결정 7). true는 바로 다음 학기만(예전 저장값)
// targetSem: 목표 졸업 정규학기(조기졸업·학석사연계 6·7학기). 생략하면 8학기
export interface PlanOpts { tracks?: string[]; season?: boolean; overload?: boolean | Term[]; targetSem?: number; exact?: boolean; timeLimit?: number }
// keys: 채우는 요건 칸 '프로그램.id'(why는 id만), cat: 들을 때의 이수구분(다전공 과목은 그 종류의 이수구분)
export interface PlanRow { term: Term; code: string; name: string; cr: number; why: string[]; keys?: string[]; cat?: string }
export interface Unmet { program: string; id: string; label?: string; gap: number; reachable: boolean }
export interface Exact { status: string; optimal: boolean; ms: number; slack: Record<string, number> } // slack: 요건 칸 id → 풀이기가 본 부족분
export interface Alt { code: string; name: string; cr: number; cat?: string }
export interface Plan {
  alts: Record<string, Alt[]>; rows: PlanRow[]; fut: Term[]; sea: Term[]; load: Record<Term, number>; lim: Record<Term, number>;
  lb: number; capacity: number; unmet: Unmet[]; shortfall: number; after: Audit; repaired: number; strategy: 'milp' | 'greedy'; exact?: Exact;
  carry: { from: Term; to: Term; n: number }[]; // carry: 학점 이월(lim에 이미 더함)
  warnCut?: { term: Term; cut: number; consec: number }; // 학사경고로 인한 학기 상한 차감
  overBlocked?: Term; // 직전 학기 성적·학점 미달로 초과 신청이 막힌 학기
}

// ── 2. 학기 계산 ──
const nextReg = (t: Term) => { const [y, h] = t.split('-'); return h === '1' ? `${y}-2` : `${+y + 1}-1`; };
const seaAfter = (t: Term) => { const [y, h] = t.split('-'); return h === '1' ? `${y}-S` : `${y}-W`; };
const half = (t: Term) => +t.split('-')[1], isSea = (t: Term) => /-[SW]$/.test(t);
// 정규학기 목록(학년 순서 ord 1~maxSem, 기본 8). 휴학 학기는 건너뛰고 ord를 늘리지 않는다. guard는 잘못된 입력에서 무한 반복을 막는다
export function regTerms(p: Profile, maxSem = 8): { term: Term; ord: number }[] {
  const out: { term: Term; ord: number }[] = [];
  let t = p.startTerm ?? `${p.catalogYear}-1`, ord = p.startSemester;
  for (let guard = 0; ord <= maxSem && guard < 40; guard++, t = nextReg(t)) if (!p.leaves.includes(t)) out.push({ term: t, ord: ord++ });
  return out;
}

// ── 3. 채울 칸 모으기 ──
interface Leaf {
  program: string; id: string; label?: string; kind: 'credits' | 'courses';
  rem: number; need: number; have: number; of: Filter; w: number;
  group?: { rem: number; need: number; disjoint?: boolean }; ident: boolean; total: boolean; used: number[]; // used: 이미 이 칸에 센 기록
}
// 평가 결과 트리와 규칙 트리를 나란히 따라가 '채울 수 있는 칸'(학점·과목 수)을 모은다. need < 자식 수인 all은 고르기 묶음(예: 균형 3/5).
// 결과 트리를 같이 보는 이유: 이미 채운 양(have)과 변수 값(need)은 평가기가 계산한 값을 그대로 써야 기준이 하나로 남는다
function leaves(rule: Rule, res: Result, ctx: Ctx, program: string, w: number, group: Leaf['group'], out: Leaf[]) {
  if ('use' in rule) return leaves(ctx.univ.blocks[rule.use], res, ctx, program, rule.w ?? w, group, out);
  const ww = rule.w ?? w;
  if ('all' in rule) {
    const g = res.need < rule.all.length ? { rem: res.need - res.have, need: res.need, disjoint: rule.disjoint } : group;
    rule.all.forEach((r, k) => leaves(r, res.children![k], ctx, program, ww, g, out)); return;
  }
  if ('credits' in rule || 'courses' in rule) {
    const of = rule.of, ident = !!(of.codes || of.names);
    out.push({
      program, id: res.id, label: res.label, kind: 'credits' in rule ? 'credits' : 'courses',
      rem: res.need - res.have, need: res.need, have: res.have,
      of, w: ww, group, ident, total: !ident && !of.tags && !of.every && !of.not, used: res.used ?? [],
    });
  }
}
// 탐욕은 칸의 남은 양을 줄여 가며 쓰므로 복사본을 쓴다. 같은 묶음을 가리키던 칸은 복사본에서도 같은 묶음을 가리키게 한다
const cloneL = (L: Leaf[]) => {
  const g = new Map<object, NonNullable<Leaf['group']>>();
  return L.map(l => ({ ...l, group: l.group && (g.get(l.group) || g.set(l.group, { ...l.group }).get(l.group)) }));
};

// ── 4. 부족분 척도(풀이기 목적함수와 평가기 판정에 같은 값을 쓴다) ──
// 학점 칸은 1학점 = 1, 과목 수 칸과 고르기 묶음은 1개 = 3(대략 한 과목 학점), 가중치 w(졸업논문 10 등)는 ×(1 + w/10)
const UNIT = { credits: 1, courses: 3, group: 3 } as const, imp = (w: number) => 1 + w / 10;

// ── 5. 준비(prepare)·채점(score) ──
// 추천·채점 공통 준비: 기준 판정, 채울 칸, 학기, 후보
function prepare(p: Profile, es: Enrollment[], ctx: Ctx, opts: PlanOpts) {
  const { policy } = ctx.univ, cats = catalogsOf(p, ctx), st = strips(ctx, cats);
  const progs = p.programs.filter(g => g.role !== 'track' || (opts.tracks || []).includes(g.id));
  const base = audit(p, es, ctx);
  const L0: Leaf[] = []; // 기준 판정에서 모은 채울 칸(원본. 탐욕은 cloneL로 복사해 쓴다)
  for (const g of progs) {
    const set = pickSet(p, g, ctx.univ), r = base.programs.find(x => x.id === g.id)!.result;
    if (set) leaves(set.rule, r, ctx, g.id, 0, undefined, L0);
  }
  const trackL = L0.filter(l => l.program !== progs[0]?.id && (opts.tracks || []).includes(l.program));
  const nsCache = new Map<Filter, Set<string>>();
  const ns = (f: Filter) => {
    if (!f.names) return undefined;
    let s = nsCache.get(f);
    if (!s) nsCache.set(f, s = new Set(f.names.map(n => nameKey(n, st))));
    return s;
  };
  const fm = (it: Item, f: Filter): boolean => match(it, { ...f, not: undefined }, ns(f)) && !(f.not && fm(it, f.not));

  // 현재 학기가 학기 목록에 없으면(휴학을 안 넣어 8학기가 먼저 끝남, 또는 휴학 중) 현재 학기까지 지난 학기로 본다. 지난 학기에 추천하지 않는다
  const maxSem = opts.targetSem && opts.targetSem >= 1 && opts.targetSem < 8 ? opts.targetSem : 8;
  const seq = regTerms(p, maxSem);
  const nowOrd = seq.find(x => x.term === p.now)?.ord
    ?? (p.now ? Math.max(0, ...seq.filter(x => termOrd(x.term) <= termOrd(p.now)).map(x => x.ord)) : 99);
  const fut = seq.filter(x => x.ord > nowOrd).map(x => x.term), ordOf = new Map(seq.map(x => [x.term, x.ord]));
  const termOfOrd = new Map(seq.map(x => [x.ord, x.term]));
  const sea = opts.season ? [p.now, ...fut].filter((t): t is Term => !!t && (ordOf.get(t) ?? (maxSem + 1)) < maxSem).map(seaAfter) : [];
  const lim: Record<Term, number> = {}, baseLoad: Record<Term, number> = {};
  const nowTermGpa = p.now ? base.gpa?.terms[p.now] : undefined;
  const nowCr = p.now ? base.items.filter(it => !it.out && it.term === p.now).reduce((a, it) => a + it.cr, 0) : 0;
  // 초과 신청 자격(policy.overload): 직전 학기(p.now) 성적이 이미 나와 있으면 이수 학점 >= prevMin 및 평점 >= gpaMin일 때만 바로 다음 학기 초과 허용
  const overOk0 = !policy.overload || !p.now || !fut[0] || nextReg(p.now) !== fut[0]
    || !nowTermGpa || !(nowTermGpa.cr > 0)
    || (nowCr >= policy.overload.prevMin && Math.floor(nowTermGpa.gpa * 100 + 1e-9) / 100 >= policy.overload.gpaMin);
  const overWant0 = !!(fut[0] && (opts.overload === true || (Array.isArray(opts.overload) && opts.overload.includes(fut[0]))));
  const overBlocked = overWant0 && !overOk0 ? fut[0] : undefined;
  const over = (t: Term, i: number) => (opts.overload === true ? i === 0 : Array.isArray(opts.overload) && opts.overload.includes(t)) && (i > 0 || overOk0);
  fut.forEach((t, i) => { lim[t] = policy.overload && over(t, i) ? policy.overload.max : policy.termMax; });
  sea.forEach(t => { lim[t] = policy.season.max; });
  // 학사경고 수강신청 학점 제한(policy.warning): 직전 정규학기부터 연속 학사경고(평점 < gpaMin) 횟수만큼 다음 학기 상한 차감(4학년 예외, 휴학 시 연속 횟수 재산정)
  const warnRule = policy.warning;
  let warnCut: { term: Term; cut: number; consec: number } | undefined;
  if (warnRule && p.now && fut[0] && nextReg(p.now) === fut[0] && (ordOf.get(fut[0]) ?? 99) < (warnRule.exemptFromOrd ?? 99)) {
    const nowIdx = seq.findIndex(x => x.term === p.now);
    let consec = 0;
    for (let k = nowIdx; k >= 0; k--) {
      if (k < nowIdx && nextReg(seq[k].term) !== seq[k + 1].term) break; // 휴학으로 끊기면 연속 횟수 재산정
      const tg = base.gpa?.terms[seq[k].term];
      if (!tg || !(tg.cr > 0) || Math.floor(tg.gpa * 100 + 1e-9) / 100 >= warnRule.gpaMin) break;
      consec++;
    }
    if (consec > 0) {
      const cut = warnRule.cut[Math.min(consec, warnRule.cut.length) - 1] ?? 0;
      if (cut > 0) {
        lim[fut[0]] = Math.max(0, lim[fut[0]] - cut);
        warnCut = { term: fut[0], cut, consec };
      }
    }
  }
  for (const t of [...fut, ...sea]) baseLoad[t] = base.items.filter(it => !it.out && it.term === t).reduce((a, it) => a + it.cr, 0);
  // 학점 이월(policy.carry): 바로 앞 정규학기에 남은 학점(termMax 기준, 초과 신청분 제외)을 max까지. 이월받는 학기가 from 이후이고 앞 학기 신청학점이 min 이상일 때.
  // 이번 학기(p.now)에서 넘어오는 몫은 신청 학점이 정해져 있어 상수로 더한다. 남은 학기끼리의 이월은 정수계획이 같이 정한다(exact의 c·z 변수)
  const carryRule = policy.carry;
  const cOk = (a: Term, b: Term) => !!carryRule && ordOf.has(a) && nextReg(a) === b && termOrd(b) >= termOrd(carryRule.from);
  const carryOf = (a: Term, load: number) => (carryRule && load >= (carryRule.min[(ordOf.get(a) ?? 1) - 1] ?? 0)
    ? Math.min(carryRule.max, Math.max(0, policy.termMax - load)) : 0);
  const pairs = fut.slice(0, -1).map((t, i) => [t, fut[i + 1]] as [Term, Term]).filter(([a, b]) => cOk(a, b));
  const nowWarn = !!(carryRule?.gpaMin != null && nowTermGpa && nowTermGpa.cr > 0 && Math.floor(nowTermGpa.gpa * 100 + 1e-9) / 100 < carryRule.gpaMin);
  const carry0 = p.now && fut[0] && cOk(p.now, fut[0]) && !nowWarn
    ? { from: p.now, to: fut[0], n: carryOf(p.now, nowCr) }
    : null;
  if (carry0?.n) lim[carry0.to] += carry0.n;
  const terms = [...fut, ...sea], order = (t: Term) => terms.indexOf(t);
  const minOf = (t: Term) => policy.termMin[(ordOf.get(t) ?? 1) - 1] ?? 0;

  // 후보: 프로그램 카탈로그의 최신 판 과목. 들은 과목·추천 제외·유학생 전용(내국인)·이미 채운 특정 과목 요건의 과목은 뺀다
  const taken = new Set<string>(), takenK = new Set<string>();
  base.items.filter(it => !it.out).forEach(it => { it.ids.forEach(c => taken.add(c)); it.keys.forEach(k => takenK.add(k)); });
  const rows: Row[] = [], seen = new Set<string>();
  for (const c of cats) {
    const eds = Object.keys(c.editions).sort();
    for (const r of c.editions[eds[eds.length - 1]]) if (!seen.has(r.c)) { seen.add(r.c); rows.push(r); }
  }
  // 다전공·부전공 교육과정 과목 이수구분:
  // - 다전공·부전공에만 있는 과목은 그 종류의 이수구분(2전선·연선·융선·1부선)으로 추천한다.
  // - 주전공과 다전공·부전공에 모두 있는 공통 과목은 주전공 후보와 다전공 후보(sharedAlt)를 둘 다 두고,
  //   정수계획에서 같은 학수번호는 통틀어 최대 1번만 고르도록 묶는다(한 과목은 한쪽에만 배정, 고유 과목 우선)
  const assignRule = policy.assign;
  const codesOf = (gs: Profile['programs']) => catalogsOf({ ...p, programs: gs }, ctx).flatMap(c => Object.values(c.editions).flat().map(r => r.c));
  const primCodes = new Set(codesOf(p.programs.filter(g => g.role === 'primary'))), planCat = new Map<string, string>();
  const sharedExtras: { code: string; cat: string }[] = [], sharedSeen = new Set<string>();
  if (assignRule) for (const g of p.programs) {
    const b = g.role !== 'primary' && g.role !== 'track' && assignRule.by[ctx.univ.programs[g.id]?.kind ?? g.role];
    if (!b) continue;
    for (const c of codesOf([g])) {
      if (!primCodes.has(c)) { if (!planCat.has(c)) planCat.set(c, b.cat); }
      else {
        const sk = `${c}|${b.cat}`;
        if (!sharedSeen.has(sk)) { sharedSeen.add(sk); sharedExtras.push({ code: c, cat: b.cat }); }
      }
    }
  }
  const asPlan = (code: string, term?: Term, cat?: string) => ({
    code, ...(term ? { term } : {}), planned: true as const, ...(cat ?? planCat.get(code) ? { category: cat ?? planCat.get(code) } : {}),
  });
  // 후보도 평가기의 resolve를 거친다. 태그·이수구분·대응 과목 판정이 실제 판정과 같아야 추천한 과목이 검산에서 그 칸을 채운다
  const rowByCode = new Map(rows.map(r => [r.c, r]));
  const res = resolve(p, rows.map(r => asPlan(r.c)), ctx).items;
  const basePairs = res.map((it, k) => ({ it, row: rows[k], sharedAlt: false }));
  // 공통 과목의 다전공 후보는 같은 학수번호가 한 번의 resolve에 겹치지 않도록 이수구분별로 따로 resolve한다
  const sharedByCat = new Map<string, { code: string; row: Row }[]>();
  for (const { code, cat } of sharedExtras) {
    const row = rowByCode.get(code); if (!row) continue;
    (sharedByCat.get(cat) || sharedByCat.set(cat, []).get(cat)!).push({ code, row });
  }
  const sharedPairs: { it: Item; row: Row; sharedAlt: boolean }[] = [];
  for (const [cat, list] of sharedByCat) {
    const sRes = resolve(p, list.map(x => asPlan(x.code, undefined, cat)), ctx).items;
    sRes.forEach((it, k) => {
      // 교양 과목은 다전공 공통 후보로 넣지 않고, 실제로 다전공·부전공 요건 칸에 쓰이는 과목만 추가한다
      if (!it.tags.has('ge') && L0.some(l => l.program !== progs[0]?.id && l.rem > 0 && fm(it, l.of))) {
        sharedPairs.push({ it, row: list[k].row, sharedAlt: true });
      }
    });
  }
  const excl = [...policy.noPlan, ...(p.student === 'international' ? [] : policy.intlOnly)];
  // 이미 채운 특정 과목 요건(예: 캡스톤 1과목)의 다른 과목은 빼되, 아직 못 채운 다른 칸(졸업학점 칸 제외)에 쓸 수 있으면 남긴다.
  // 예: 마이크로전공 '목록 중 2과목'을 채웠어도 목록의 다른 과목이 주전공 학점 칸에 필요하면 후보다
  const doneIdent = L0.filter(l => l.kind === 'courses' && l.ident && l.rem <= 0);
  const openL = L0.filter(l => !l.total && l.rem > 0 && (!l.group || l.group.rem > 0));
  const eRule = policy.elearning, eSet = new Set(eRule?.codes ?? []);
  const eLimOf = (t: Term) => {
    if (!eRule || isSea(t)) return Infinity;
    if (eRule.exemptFromOrd != null && (ordOf.get(t) ?? 0) >= eRule.exemptFromOrd && p.student !== 'international') return Infinity;
    return eRule.maxCr;
  };
  const eBaseLoad: Record<Term, number> = {};
  for (const t of [...fut, ...sea]) {
    eBaseLoad[t] = base.items.filter(it => !it.out && it.term === t && it.code && eSet.has(it.code)).reduce((a, it) => a + it.cr, 0);
  }
  const cand = [...basePairs, ...sharedPairs]
    .filter(({ it }) => !it.out && ![...it.ids].some(c => taken.has(c)) && !takenK.has(it.key)
      && !excl.some(f => fm(it, f)) && !(doneIdent.some(l => fm(it, l.of)) && !openL.some(l => fm(it, l.of))))
    .map(({ it, row, sharedAlt }) => {
      const hs = row.s ? new Set([row.s, ...String(row.alt || '').split(',').filter(Boolean).map(a => +a.split('-')[1])]) : null;
      const defOrd = row.y && row.s ? (row.y - 1) * 2 + row.s : null;
      return {
        it, row, cr: it.cr, halves: hs, def: defOrd ? termOfOrd.get(defOrd) : undefined, defOrd,
        seaOk: !!policy.season.offered && fm(it, policy.season.offered),
        major: it.tags.has('major'), elearn: eSet.has(row.c),
        M: L0.map(l => fm(it, l.of)), interest: trackL.some(l => l.ident && fm(it, l.of)),
        sharedAlt,
      };
    });
  // 들을 수 있는 학기: 계절학기는 계절 허용 과목(교양)만, 정규학기는 개설 학기(1·2학기, 달력 기준)가 맞아야 하며,
  // 교양 e-러닝은 policy.elearning.minOrd 미만 학기(1~2학년)에는 들을 수 없다
  const canIn = (c: typeof cand[number], t: Term) => {
    if (isSea(t)) return c.seaOk && !c.major;
    if (c.halves && !c.halves.has(half(t))) return false;
    if (c.elearn && !c.major && eRule?.minOrd != null && (ordOf.get(t) ?? 99) < eRule.minOrd) return false;
    return true;
  };

  // 못 채운 칸: 학점·과목 수 칸, 또는 고르기 묶음. 입력값 확인(평점·인증)은 추천으로 못 채우므로 뺀다
  const failing = (a: Audit) => {
    const f: { program: string; r: Result }[] = [];
    const walk = (g: string, r: Result) => {
      if (r.ok !== false || r.kind === 'check') return;
      if (r.kind === 'all' && r.need >= (r.children?.length ?? 0)) return r.children!.forEach(c => walk(g, c));
      f.push({ program: g, r });
    };
    a.programs.filter(x => progs.some(g => g.id === x.id)).forEach(x => walk(x.id, x.result));
    return f;
  };
  const leafIdx = (f: { program: string; r: Result }) => f.r.kind === 'all'
    ? L0.map((l, i) => (l.program === f.program && f.r.children!.some(ch => ch.id === l.id && ch.ok !== true) ? i : -1)).filter(i => i >= 0)
    : L0.map((l, i) => (l.program === f.program && l.id === f.r.id ? i : -1)).filter(i => i >= 0);
  const fKey = (f: { program: string; r: Result }) => `${f.program}.${f.r.id}`;
  const fWeight = (f: { program: string; r: Result }) =>
    (f.r.kind === 'all' ? UNIT.group : UNIT[f.r.kind as 'credits' | 'courses']) * imp(Math.max(0, ...leafIdx(f).map(i => L0[i].w)));
  const shortfall = (fs: ReturnType<typeof failing>) => fs.reduce((a, f) => a + Math.max(0, f.r.need - f.r.have) * fWeight(f), 0);
  const withRows = (rs: { code: string; term: Term; cat?: string }[]) => [...es, ...rs.map(r => asPlan(r.code, r.term, r.cat))];
  return {
    policy, progs, base, L0, fm, fut, sea, terms, order, lim, baseLoad, eLimOf, eBaseLoad, minOf, ordOf, nowOrd, cand, canIn, warnCut, overBlocked,
    failing, leafIdx, fKey, shortfall, withRows, pairs, carryOf, carry0,
  };
}

// 임의의 추천 행(예: 현재 앱 수뭉이 결과)을 같은 척도로 채점한다
export function score(p: Profile, es: Enrollment[], ctx: Ctx, opts: PlanOpts, rows: { code: string; term: Term; cat?: string }[]) {
  const P = prepare(p, es, ctx, opts), after = audit(p, P.withRows(rows), ctx), fails = P.failing(after);
  return { after, fails: fails.map(f => P.fKey(f)), shortfall: P.shortfall(fails) };
}

// ── 6. 추천(plan) ──
export function plan(p: Profile, es: Enrollment[], ctx: Ctx, opts: PlanOpts = {}): Plan {
  const P = prepare(p, es, ctx, opts), { L0, cand, fut, sea, terms, lim, baseLoad, canIn, fm, order, minOf } = P;
  type Cand = typeof cand[number];

  // ── 6-1. 하한·용량(보고용). 서로 겹치지 않는 칸들의 '최소로 더 들어야 할 학점' 합. 필요조건일 뿐 충분조건은 아니다 ──
  const totalOf = (L: Leaf[]) => L.find(l => l.total && l.program === P.progs[0]?.id);
  const total0 = totalOf(L0);
  const lbMin = fut.reduce((a, t) => a + Math.max(0, minOf(t) - baseLoad[t]), 0);
  const pool = [...cand.map(c => c.it), ...P.base.items.filter(it => !it.out)];
  const minCr = (fs: Filter[]) => Math.min(...cand.filter(c => fs.some(f => fm(c.it, f))).map(c => c.cr), Infinity);
  type Need = { fs: Filter[]; cr: number };
  const needs: Need[] = [], groups = new Map<object, Leaf[]>();
  // 졸업 요건 프로그램(주전공·다전공·부전공·마이크로전공 등, 관심 트랙 제외)의 칸을 모두 센다.
  // 들을 과목이 없는 칸(예: 다전공 데이터 없음)은 하한에서 뺀다
  const reqProg = new Set(P.progs.filter(g => g.role !== 'track').map(g => g.id));
  for (const l of L0.filter((l, i) => reqProg.has(l.program) && !l.total && l.need > l.have && cand.some(c => c.M[i]))) {
    if (l.group) { (groups.get(l.group) || groups.set(l.group, []).get(l.group)!).push(l); continue; }
    const cr = l.kind === 'credits' ? l.need - l.have : (l.need - l.have) * minCr([l.of]);
    if (Number.isFinite(cr)) needs.push({ fs: [l.of], cr });
  }
  for (const [g, ls] of groups) {
    const k = (g as { rem: number }).rem, cr = k * Math.min(...ls.map(l => minCr([l.of])));
    if (k > 0 && Number.isFinite(cr)) needs.push({ fs: ls.map(l => l.of), cr });
  }
  // 겹침 표를 한 번만 만든다(칸 × 과목 소속 → 두 칸이 같은 과목을 공유하는지)
  const memb = needs.map(d => pool.map(it => d.fs.some(f => fm(it, f))));
  const apart = needs.map((_, a) => needs.map((_, b) => !memb[a].some((x, j) => x && memb[b][j])));
  // 서로 겹치지 않는 칸 묶음 중 학점 합이 가장 큰 것(최대 가중 독립 집합). 칸이 14개 이하일 때만 전수(2^14 = 16,384)로 구한다
  let lbCat = 0;
  if (needs.length <= 14) for (let m = 1; m < 1 << needs.length; m++) {
    let ok = true, s = 0;
    for (let a = 0; a < needs.length && ok; a++) if (m >> a & 1) {
      s += needs[a].cr;
      for (let b = a + 1; b < needs.length; b++) if (m >> b & 1 && !apart[a][b]) { ok = false; break; }
    }
    if (ok) lbCat = Math.max(lbCat, s);
  }
  else {
    // 칸이 많으면 학점이 큰 칸부터 겹치지 않는 것만 탐욕으로 고른다(최적은 아니어도 겹치지 않는 묶음이라 여전히 하한)
    const chosen: number[] = [];
    for (const a of needs.map((_, i) => i).sort((x, y) => needs[y].cr - needs[x].cr))
      if (chosen.every(b => apart[a][b])) { chosen.push(a); lbCat += needs[a].cr; }
  }
  const lb = Math.max(total0 ? Math.max(0, total0.need - total0.have) : 0, lbMin, lbCat);
  const capacity = terms.reduce((a, t) => a + Math.max(0, lim[t] - baseLoad[t]), 0);

  // ── 6-2. 정확 풀이(정수계획) ──
  function exact(): { out: PlanRow[]; info: Exact } | null {
    if (!highs || opts.exact === false) return null;
    const t0 = performance.now(), obj: string[] = [], cons: string[] = [], bin: string[] = [], ints: string[] = [], bnd: string[] = [];
    const num = (v: number) => (Math.round(v * 1e6) / 1e6).toString();
    const sum = (ts: [number, string][]) => ts.filter(([c]) => c !== 0)
      .map(([c, v], i) => `${c < 0 ? '-' : i ? '+' : ''} ${num(Math.abs(c))} ${v}`).join(' ') || '0 zero';
    // 대칭 제거: 모델에 들어가는 성질(학점·채우는 칸·계절 가능·전공·개설 학기·관심·권장 학기)이 모두 같은 후보는 구별되지 않으므로
    // "그 묶음에서 학기 t에 몇 과목" 정수 변수 하나로 바꾼다. 공통 과목(같은 학수번호가 2개 이상 후보에 등장)은 별도 변수로 분리해 1회 제한을 건다
    // 학수번호가 달라도 이름이 같으면 같은 과목으로 본다(예: 스마트모빌리티 HBRO0068·HBEB0060). 이미 들은 과목을 이름으로 빼는 규칙(takenK)과 같다
    const codeCnt = new Map<string, number>(), same = (c: Cand) => c.row.n.replace(/\s/g, '');
    for (const c of cand) codeCnt.set(same(c), (codeCnt.get(same(c)) ?? 0) + 1);
    const cls = new Map<string, Cand[]>();
    for (const c of cand) {
      const dup = (codeCnt.get(same(c)) ?? 0) > 1 ? same(c) : '';
      const k = [c.cr, c.M.map(b => +b).join(''), +c.seaOk, +c.major, +c.elearn, c.halves ? [...c.halves].sort().join('') : '*', +c.interest, c.defOrd ?? '', +c.sharedAlt, dup].join('|');
      (cls.get(k) || cls.set(k, []).get(k)!).push(c);
    }
    const classes = [...cls.values()], vars: [number, Term, string][] = []; // vars: [묶음 번호, 학기, 변수 이름]
    classes.forEach((g, i) => {
      const c = g[0];
      terms.forEach((t, k) => {
        if (!canIn(c, t)) return;
        const v = `n${i}_${k}`; vars.push([i, t, v]);
        if (g.length === 1) bin.push(v); else { ints.push(v); bnd.push(`0 <= ${v} <= ${g.length}`); }
        // ④ 취향(합쳐도 1학점보다 훨씬 작게): 계절학기 0.0005, 권장 학기에서 떨어진 학기 수 × 0.0001, 관심 트랙 −0.0002, 공통과목 다전공 배정 +0.00002(고유 과목 우선)
        const dev = c.defOrd
          ? Math.abs((P.ordOf.get(t) ?? (P.ordOf.get(t.slice(0, 4) + (t.endsWith('S') ? '-1' : '-2')) ?? 0) + 0.5) - Math.max(c.defOrd, P.nowOrd + 1))
          : 0;
        // ③ 추천 학점(0학점 과목도 아주 작은 비용 0.00001을 둬 불필요한 0학점 과목이 끼지 않게)
        obj.push(`+ ${num(c.cr + (isSea(t) ? 0.0005 : 0) + 0.0001 * dev - (c.interest ? 0.0002 : 0) + (c.sharedAlt ? 0.00002 : 0) + 0.00001)} ${v}`);
      });
    });
    classes.forEach((g, i) => {
      const vs = vars.filter(x => x[0] === i).map(x => x[2]);
      if (vs.length > 1 || g.length > 1) cons.push(`once${i}: ${vs.join(' + ') || '0 zero'} <= ${g.length}`);
    });
    // 공통 과목(주전공·다전공 양쪽 후보가 있는 학수번호)은 이수구분과 상관없이 통틀어 최대 1번만 추천한다
    let ci = 0;
    for (const [code, cnt] of codeCnt) {
      if (cnt <= 1) continue;
      const vs = vars.filter(([i]) => same(classes[i][0]) === code).map(x => x[2]);
      if (vs.length > 1) cons.push(`co${ci++}: ${vs.join(' + ')} <= 1`);
    }
    // 학점 이월: 앞 학기 a의 남은 학점 c(0~max)를 뒤 학기 b 상한에 더한다. z = 앞 학기 신청학점이 최소 이상(이월 자격).
    // 남은 학점 제약은 z = 1일 때만 묶는다(M: 초과 신청 학기는 termMax를 넘을 수 있다). c는 목적함수에 없어 ①~④ 우선순위는 그대로
    const cIn = new Map<Term, string>(), Cp = P.policy.carry;
    if (Cp) P.pairs.forEach(([a, b], k) => {
      const xa = vars.filter(x => x[1] === a && classes[x[0]][0].cr > 0).map(([i, , v]) => [classes[i][0].cr, v] as [number, string]);
      const c = `c${k}`, z = `z${k}`, M = 40, mn = Cp.min[(P.ordOf.get(a) ?? 1) - 1] ?? 0;
      cIn.set(b, c); bin.push(z); bnd.push(`0 <= ${c} <= ${Cp.max}`);
      cons.push(`cr${k}: ${sum(xa)} + ${c} + ${M} ${z} <= ${num(P.policy.termMax - baseLoad[a] + M)}`);
      cons.push(`ce${k}: ${c} - ${Cp.max} ${z} <= 0`);
      cons.push(`cz${k}: ${sum(xa)} - ${num(mn)} ${z} >= ${num(-baseLoad[a])}`);
    });
    terms.forEach((t, k) => {
      const ts = vars.filter(x => x[1] === t && classes[x[0]][0].cr > 0).map(([i, , v]) => [classes[i][0].cr, v] as [number, string]);
      if (!ts.length) return;
      // 이월분은 담아 둔 과목만으로 이미 상한을 채운 학기에는 더하지 않는다(그 학기는 추천을 더 넣지 않는다)
      const cv = cIn.has(t) && baseLoad[t] < lim[t] ? ` - ${cIn.get(t)}` : '';
      cons.push(`cap${k}: ${sum(ts)}${cv} <= ${num(Math.max(0, lim[t] - baseLoad[t]))}`);
      // ② 학기 최소학점(약한 제약): 못 채우면 부족분 m에 10씩 벌점. 강한 제약으로 두면 들을 과목이 모자란 학기에 해가 없어진다
      const mn = isSea(t) ? 0 : minOf(t) - baseLoad[t];
      if (mn > 0) { cons.push(`min${k}: ${sum(ts)} + m${k} >= ${num(mn)}`); obj.push(`+ 10 m${k}`); }
      // 원격수업(e-러닝) 학기당 최대 학점 제약(4학년 내국인은 면제)
      const eLim = P.eLimOf(t);
      if (Number.isFinite(eLim)) {
        const esT = vars.filter(x => x[1] === t && classes[x[0]][0].elearn && classes[x[0]][0].cr > 0).map(([i, , v]) => [classes[i][0].cr, v] as [number, string]);
        if (esT.length) cons.push(`el${k}: ${sum(esT)} <= ${num(Math.max(0, eLim - P.eBaseLoad[t]))}`);
      }
    });
    // ① 요건 부족분: 칸마다 부족분 변수 s를 두고 ×1000(척도 UNIT·가중치 imp 반영) 벌점. 못 채우는 칸이 있어도 해는 나오고 slack으로 보고된다
    const slackName = new Map<string, string>(), coef = (l: Leaf, c: Cand) => (l.kind === 'credits' ? c.cr : 1);
    const terms4 = (i: number) => vars.filter(([g]) => classes[g][0].M[i]).map(([g, , v]) => [coef(L0[i], classes[g][0]), v] as [number, string]);
    const grp = new Map<NonNullable<Leaf['group']>, number[]>();
    L0.forEach((l, i) => {
      if (l.group) {
        if (l.group.rem <= 0) return;
        if (l.rem > 0 || l.group.disjoint) (grp.get(l.group) || grp.set(l.group, []).get(l.group)!).push(i);
        return;
      }
      if (l.rem <= 0) return;
      const s = `s${i}`; slackName.set(`${l.program}.${l.id}`, s);
      cons.push(`r${i}: ${sum(terms4(i))} + ${s} >= ${num(l.rem)}`);
      obj.push(`+ ${num(1000 * UNIT[l.kind] * imp(l.w))} ${s}`);
    });
    // 고르기 묶음(예: 균형 3/5, 마이크로전공 2개): 하위 칸 i를 다 채우면 y_i = 1, y 합 + 부족분 ≥ 남은 개수.
    // disjoint(마이크로전공): 같은 과목을 쓰는 두 하위 칸은 동시에 y = 1이 될 수 없다(audit.ts disjointMax와 일치)
    let gi = 0, dj = 0;
    for (const [g, idx] of grp) {
      const need = g.disjoint ? g.need : g.rem; if (g.rem <= 0) continue; gi++;
      const ys = idx.map(i => {
        const y = `y${i}`; bin.push(y);
        if (L0[i].rem > 0) cons.push(`g${i}: ${sum(terms4(i))} - ${num(L0[i].rem)} ${y} >= 0`);
        return y;
      });
      if (g.disjoint) {
        const seenHit = new Set<string>();
        // 이미 들은 과목이 두 하위 칸에 동시에 걸치면 두 칸을 함께 고를 수 없다
        for (const it of P.base.items) {
          if (it.out || it.lump) continue;
          const hit = idx.filter(i => L0[i].used.includes(it.i));
          if (hit.length < 2) continue;
          const k = hit.join(','); if (seenHit.has(k)) continue; seenHit.add(k);
          cons.push(`djt${++dj}: ${hit.map(i => `y${i}`).join(' + ')} <= 1`);
        }
        // 추천 후보 묶음 q가 두 하위 칸에 동시에 걸치면, q에서 한 과목이라도 들을 때 그중 최대 1개 칸만 고를 수 있다
        classes.forEach((clsG, q) => {
          const hit = idx.filter(i => clsG[0].M[i]);
          if (hit.length < 2) return;
          const vs = vars.filter(x => x[0] === q).map(x => x[2]);
          if (!vs.length) return;
          const m = hit.length - 1;
          if (clsG.length === 1) {
            cons.push(`djc${++dj}: ${hit.map(i => `y${i}`).join(' + ')} + ${m} ${vs.join(` + ${m} `)} <= ${hit.length}`);
          } else {
            const u = `du${++dj}`; bin.push(u);
            cons.push(`dju${dj}: ${vs.join(' + ')} - ${clsG.length} ${u} <= 0`);
            cons.push(`djc${dj}: ${hit.map(i => `y${i}`).join(' + ')} + ${m} ${u} <= ${hit.length}`);
          }
        });
      }
      const s = `sg${gi}`, any = L0[idx[0]], prog = any.program;
      // 묶음 id는 평가기 결과에서 그 하위 칸의 부모 id(예: 'bal')
      const parent = P.base.programs.find(x => x.id === prog)!.result;
      const findParent = (r: Result): Result | undefined => r.children?.some(ch => ch.id === any.id) ? r : r.children?.map(findParent).find(Boolean);
      slackName.set(`${prog}.${findParent(parent)?.id}`, s);
      cons.push(`gs${gi}: ${ys.join(' + ')} + ${s} >= ${need}`);
      obj.push(`+ ${num(1000 * UNIT.group * imp(Math.max(...idx.map(i => L0[i].w))))} ${s}`);
    }
    const lp = `Minimize\n obj: ${obj.join(' ').replace(/^\+ /, '') || '0 zero'}\nSubject To\n${cons.map(c => ' ' + c).join('\n')}\n`
      + (bnd.length ? `Bounds\n${bnd.map(b => ' ' + b).join('\n')}\n` : '')
      + (ints.length ? `Generals\n ${ints.join(' ')}\n` : '')
      + (bin.length ? `Binaries\n ${bin.join(' ')}\n` : '') + 'End';
    let r;
    // 허용 간격 0.5: 부족분(×1000 이상)·최소학점(×10)·학점(×1) 차이는 정수라 더 나은 해는 목적값이 최소 1 − 0.06(취향 합 상한)만큼 작다.
    // 그래서 0.5 간격에서 멈춰도 ①~③은 정확히 최적이고, ④ 취향(동점 처리)만 최선 노력이 된다
    try { r = highs.solve(lp, { output_flag: false, time_limit: opts.timeLimit ?? 3, mip_rel_gap: 0, mip_abs_gap: 0.5 }); } catch { return null; }
    const hasSol = r.Status === 'Optimal' || (r.Status === 'Time limit reached' && Object.values(r.Columns).some((c: any) => c.Primal != null));
    if (!hasSol) return null;
    // 묶음 → 실제 과목: 같은 묶음 안에서는 후보 순서대로(구별되지 않으므로 어느 과목이든 같은 판정)
    const out: PlanRow[] = [], next = new Map<number, number>();
    for (const [i, t, v] of vars) {
      const cnt = Math.round((r.Columns[v] as any)?.Primal ?? 0);
      for (let j = 0; j < cnt; j++) {
        const at = next.get(i) ?? 0, c = classes[i][at]; next.set(i, at + 1);
        out.push({ term: t, code: c.row.c, name: c.it.name, cr: c.cr, why: L0.filter((l, li) => c.M[li] && l.rem > 0 && (!l.group || l.group.rem > 0)).map(l => l.id), ...(c.it.cat ? { cat: c.it.cat } : {}) });
      }
    }
    const slack: Record<string, number> = {};
    for (const [k, s] of slackName) slack[k] = Math.round(((r.Columns[s] as any)?.Primal ?? 0) * 1e6) / 1e6;
    return { out, info: { status: r.Status, optimal: r.Status === 'Optimal', ms: performance.now() - t0, slack } };
  }

  // ── 6-3. 대체: 가중 탐욕(현재 앱 수뭉이 순서) → 1과목 수리 ──
  // 정확성 보장은 없다. 풀이기가 없을 때도 계획이 비지 않게 하는 안전망이고, 결과는 평가기로 다시 판정한다
  function greedy() {
    const L = cloneL(L0), load = { ...baseLoad }, eLoad = { ...P.eBaseLoad }, used = new Set<string>(), out: PlanRow[] = [], totalL = totalOf(L);
    const fits = (c: Cand, t: Term) => load[t] + c.cr <= lim[t] && (!c.elearn || eLoad[t] + c.cr <= P.eLimOf(t)) && canIn(c, t);
    // 학기 고르기(현재 앱 place 순서: 원하는 학기 → 권장 학기 → 가장 덜 찬 정규학기)
    const place = (c: Cand, want?: Term, regOnly = false) => {
      const ok = (regOnly ? fut : terms).filter(t => fits(c, t)); if (!ok.length) return null;
      if (want && ok.includes(want)) return want; if (c.def && ok.includes(c.def)) return c.def;
      const reg = ok.filter(t => !isSea(t)), pl = reg.length ? reg : ok;
      return pl.slice().sort((a, b) => load[a] - load[b] || order(a) - order(b))[0];
    };
    const live = (l: Leaf) => l.rem > 0 && (!l.group || l.group.rem > 0);
    const add = (c: Cand, t: Term, why: string[]) => {
      used.add(c.row.c); load[t] += c.cr; if (c.elearn) eLoad[t] += c.cr; out.push({ term: t, code: c.row.c, name: c.it.name, cr: c.cr, why, ...(c.it.cat ? { cat: c.it.cat } : {}) });
      L.forEach((l, i) => {
        if (!c.M[i]) return;
        const was = l.rem > 0; l.rem -= l.kind === 'credits' ? c.cr : 1;
        if (was && l.rem <= 0 && l.group) l.group.rem--;
      });
    };
    const contrib = (c: Cand) => L.filter((l, i) => c.M[i] && live(l));
    const futDef = (c: Cand) => (c.defOrd ?? 0) > P.nowOrd ? 1 : 0, defK = (c: Cand) => (c.defOrd ? -c.defOrd : -9);
    // ① 특정 과목 요건(예: 캡스톤): 권장 학기에 먼저
    for (const l of L.filter(l => l.kind === 'courses' && l.of.codes && !l.of.names && live(l)))
      for (const c of cand.filter(c => !used.has(c.row.c) && c.M[L.indexOf(l)])) {
        if (!live(l)) break;
        const t = place(c, c.def, true); if (t) add(c, t, contrib(c).map(x => x.id));
      }
    // ② 여러 요건을 함께 채우는 과목부터(가중치 합이 큰 순)
    const gt = (a: number[], b: number[]) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };
    const skipped = new Set<Cand>();
    for (let guard = 0; guard < 400; guard++) {
      let best: Cand | null = null, bk: number[] = [];
      for (const c of cand) {
        if (used.has(c.row.c) || skipped.has(c)) continue;
        const sc = contrib(c).reduce((a, l) => a + l.w, 0); if (!sc) continue;
        const k = [sc, c.interest ? 1 : 0, futDef(c), defK(c), c.cr, c.sharedAlt ? 0 : 1]; if (!best || gt(k, bk)) { best = c; bk = k; }
      }
      if (!best) break;
      const t = place(best); if (!t) { skipped.add(best); continue; }
      add(best, t, contrib(best).map(l => l.id));
    }
    // ③ 남은 졸업학점 ④ 학기 최소 신청학점
    const fit = (cr: number, want: number) => (cr >= want ? 100 - (cr - want) : cr);
    const filler = (want: number) => cand.filter(c => !used.has(c.row.c) && !c.sharedAlt).sort((a, b) =>
      +b.interest - +a.interest || +b.major - +a.major || futDef(b) - futDef(a)
      || fit(b.cr, want || 3) - fit(a.cr, want || 3) || (a.defOrd ?? 9) - (b.defOrd ?? 9));
    for (let guard = 0; guard < 60 && totalL && totalL.rem > 0; guard++) {
      const F = filler(totalL.rem); let hit: [Cand, Term] | null = null;
      for (const t of fut.slice().sort((a, b) => load[a] - load[b] || order(a) - order(b))) {
        const c = F.find(c => fits(c, t)); if (c) { hit = [c, t]; break; }
      }
      if (!hit) for (const c of F) { const t = sea.find(t => fits(c, t)); if (t) { hit = [c, t]; break; } }
      if (!hit) break; add(hit[0], hit[1], ['total']);
    }
    for (const t of fut) for (let g = 0; g < 12 && load[t] < minOf(t); g++) {
      const c = filler(minOf(t) - load[t]).find(c => fits(c, t)); if (!c) break; add(c, t, ['min']);
    }
    // 검산 → 1과목 수리(평가 40번까지). 평가 횟수를 묶는 이유: 대체 경로도 화면이 멈추지 않을 시간 안에 끝나야 한다
    let after = audit(p, P.withRows(out), ctx), fails = P.failing(after), repaired = 0, budget = 40;
    for (let round = 0; round < 6 && fails.length && budget > 0; round++) {
      const idx = P.leafIdx(fails[0]); let fixed = false;
      for (const c of cand.filter(c => !used.has(c.row.c) && idx.some(i => c.M[i])).slice(0, 20)) {
        const t = place(c), rowNew: PlanRow | null = t ? { term: t, code: c.row.c, name: c.it.name, cr: c.cr, why: ['repair'], ...(c.it.cat ? { cat: c.it.cat } : {}) } : null;
        const tries: PlanRow[][] = rowNew ? [[...out, rowNew]] : [];
        for (const r of out) {
          if (tries.length >= 8) break;
          if (load[r.term] - r.cr + c.cr > lim[r.term] || !canIn(c, r.term)) continue;
          tries.push(out.map(x => x === r ? { term: r.term, code: c.row.c, name: c.it.name, cr: c.cr, why: ['repair'], ...(c.it.cat ? { cat: c.it.cat } : {}) } : x));
        }
        for (const rs of tries) {
          if (budget-- <= 0) break;
          const a = audit(p, P.withRows(rs), ctx), fs2 = P.failing(a);
          if (fs2.length < fails.length) {
            out.length = 0; out.push(...rs); after = a; fails = fs2; repaired++; fixed = true;
            used.clear(); rs.forEach(r => used.add(r.code));
            Object.keys(load).forEach(tt => { load[tt] = baseLoad[tt] + rs.filter(r => r.term === tt).reduce((a2, r) => a2 + r.cr, 0); });
            break;
          }
        }
        if (fixed) break;
      }
      if (!fixed) break;
    }
    return { out, repaired };
  }

  // ── 6-4. 결과·이월·바꾸기 후보 ──
  const ex = exact(), g = ex ? null : greedy(), out = ex ? ex.out : g!.out;
  const after = audit(p, P.withRows(out), ctx), fails = P.failing(after);
  const load = { ...baseLoad }; out.forEach(r => { load[r.term] += r.cr; });
  // 최종 신청학점으로 이월분을 다시 센다(정수계획은 이 값 안에서 뒤 학기를 채웠다. 탐욕은 이월 없이 채운다)
  const limOut = { ...lim }, carry: Plan['carry'] = P.carry0?.n ? [P.carry0] : [];
  for (const [a, b] of P.pairs) { const n = P.carryOf(a, load[a]); if (n > 0) { limOut[b] += n; carry.push({ from: a, to: b, n }); } }
  // 미충족 사유. reachable: 들을 수 있는 과목을 모두 들으면(학기 용량 무시, 개설 학기는 고려) 채워지는가. false면 데이터상 불가
  const avail = (i: number) => cand.filter(c => c.M[i] && terms.some(t => canIn(c, t) && c.cr <= lim[t]))
    .reduce((a, c) => a + (L0[i].kind === 'credits' ? c.cr : 1), 0) >= L0[i].need - L0[i].have;
  const unmet: Unmet[] = fails.map(f => {
    const idx = P.leafIdx(f);
    const reachable = f.r.kind === 'all' ? f.r.have + idx.filter(avail).length >= f.r.need : idx.every(avail);
    return { program: f.program, id: f.r.id, label: f.r.label, gap: f.r.need - f.r.have, reachable };
  });
  out.sort((a, b) => order(a.term) - order(b.term));
  // 바꾸기 후보(키 '학기|학수번호'): 추천 과목을 다른 후보로 바꿔도 요건 부족분·학기 최소학점 부족분이 늘지 않고,
  // 이월을 포함한 해당 학기 상한과 다음 학기 이월 상한을 넘지 않는 후보. 이미 여유가 있는 요건 칸(예: 전공심화 초과, 끝난 묶음)은 잠그지 않는다
  const inOut = new Set(out.map(r => r.code)), byKey = new Map(cand.map(c => [`${c.row.c}|${c.it.cat}`, c])), byCode = new Map(cand.map(c => [c.row.c, c])), alts: Record<string, Alt[]> = {};
  const rowCand = (r: PlanRow) => byKey.get(`${r.code}|${r.cat ?? ''}`) ?? byCode.get(r.code);
  const liveL = (l: Leaf) => l.rem > 0 && (!l.group || l.group.rem > 0);
  const got = L0.map((l, i) => out.reduce((s, r) => { const cc = rowCand(r); return s + (cc?.M[i] ? (l.kind === 'credits' ? cc.cr : 1) : 0); }, 0));
  const grpLeaves = new Map<NonNullable<Leaf['group']>, number[]>();
  L0.forEach((l, i) => { if (l.group && l.group.rem > 0) (grpLeaves.get(l.group) || grpLeaves.set(l.group, []).get(l.group)!).push(i); });
  const grpGot = new Map<NonNullable<Leaf['group']>, number>();
  for (const [g, idx] of grpLeaves) grpGot.set(g, idx.filter(i => L0[i].rem > 0 && got[i] >= L0[i].rem).length);
  const donorNext = new Map(P.pairs);
  const eLoadOut = { ...P.eBaseLoad };
  for (const r of out) { const cc = rowCand(r); if (cc?.elearn) eLoadOut[r.term] = (eLoadOut[r.term] ?? 0) + r.cr; }
  for (const r of out) {
    const c = rowCand(r); if (!c) continue;
    r.keys = L0.filter((l, i) => c.M[i] && liveL(l)).map(l => `${l.program}.${l.id}`); if (c.it.cat) r.cat = c.it.cat;
    // 비-묶음 칸: c를 뺐을 때 남은 기여(got[i] - dc)가 l.rem보다 작아지면 x가 그만큼 메워야 한다
    const reqLeaf: { i: number; minAdd: number }[] = [];
    for (let i = 0; i < L0.length; i++) {
      const l = L0[i];
      if (l.group || l.rem <= 0 || !c.M[i]) continue;
      const dc = l.kind === 'credits' ? c.cr : 1, afterDrop = got[i] - dc;
      if (afterDrop < l.rem) reqLeaf.push({ i, minAdd: Math.min(dc, l.rem - afterDrop) });
    }
    // 고르기 묶음: c를 빼서 묶음 충족 개수가 g.rem 아래로 떨어지면 x가 같은 칸이나 다른 미충족 칸을 채워야 한다
    const reqGrp: { g: NonNullable<Leaf['group']>; lost: number[]; needRecover: number; allIdx: number[] }[] = [];
    for (const [g, idx] of grpLeaves) {
      const lost = idx.filter(i => L0[i].rem > 0 && c.M[i] && got[i] >= L0[i].rem && got[i] - (L0[i].kind === 'credits' ? c.cr : 1) < L0[i].rem);
      if (!lost.length) continue;
      const gNow = grpGot.get(g) ?? 0;
      if (gNow - lost.length < g.rem) reqGrp.push({ g, lost, needRecover: Math.min(lost.length, g.rem - (gNow - lost.length)), allIdx: idx });
    }
    const nextT = donorNext.get(r.term), minKeep = isSea(r.term) ? 0 : Math.min(load[r.term], minOf(r.term));
    const okAlt = (x: Cand) => {
      if (x === c || inOut.has(x.row.c) || !canIn(x, r.term)) return false;
      const nl = load[r.term] - c.cr + x.cr;
      if (nl > limOut[r.term] || nl < minKeep) return false;
      if (x.elearn && (eLoadOut[r.term] ?? 0) - (c.elearn ? c.cr : 0) + x.cr > P.eLimOf(r.term)) return false;
      if (nextT && load[nextT] > lim[nextT] + P.carryOf(r.term, nl)) return false;
      for (const { i, minAdd } of reqLeaf) {
        const dx = x.M[i] ? (L0[i].kind === 'credits' ? x.cr : 1) : 0;
        if (dx < minAdd) return false;
      }
      for (const { g, lost, needRecover, allIdx } of reqGrp) {
        if (g.disjoint) {
          // 겹침 금지 묶음은 보수적으로: 빠진 칸을 그대로 채우고 다른 충족 칸과 겹치지 않는 후보만
          if (!lost.every(i => x.M[i] && got[i] - (L0[i].kind === 'credits' ? c.cr : 1) + (L0[i].kind === 'credits' ? x.cr : 1) >= L0[i].rem)) return false;
          if (allIdx.some(j => !lost.includes(j) && (L0[j].rem <= 0 || got[j] >= L0[j].rem) && x.M[j])) return false;
        } else {
          // 일반 고르기 묶음(예: 균형 3/5): 빠진 칸을 다시 채우거나, 아직 못 채운 다른 하위 칸을 새로 채우면 유지된다
          let rec = 0;
          for (const j of allIdx) {
            if (L0[j].rem <= 0 || !x.M[j]) continue;
            const dx = L0[j].kind === 'credits' ? x.cr : 1;
            if (lost.includes(j)) {
              const dc = L0[j].kind === 'credits' ? c.cr : 1;
              if (got[j] - dc + dx >= L0[j].rem) rec++;
            } else if (got[j] < L0[j].rem && got[j] + dx >= L0[j].rem) {
              rec++;
            }
          }
          if (rec < needRecover) return false;
        }
      }
      return true;
    };
    const seenAlt = new Set<string>();
    const xs = cand.filter(okAlt)
      .sort((a, b) => +(a.sharedAlt) - +(b.sharedAlt) || +(b.major === c.major) - +(a.major === c.major) || +b.interest - +a.interest
        || Math.abs(a.cr - c.cr) - Math.abs(b.cr - c.cr) || (a.defOrd ?? 99) - (b.defOrd ?? 99))
      .filter(x => !seenAlt.has(x.row.c) && (seenAlt.add(x.row.c), true))
      .slice(0, 12);
    if (xs.length) alts[`${r.term}|${r.code}`] = xs.map(x => ({ code: x.row.c, name: x.it.name, cr: x.cr, ...(x.it.cat ? { cat: x.it.cat } : {}) }));
  }
  return {
    alts, rows: out, fut, sea, load, lim: limOut, carry, lb, capacity, unmet, shortfall: P.shortfall(fails), after,
    repaired: g?.repaired ?? 0, strategy: ex ? 'milp' : 'greedy', ...(ex ? { exact: ex.info } : {}),
    ...(P.warnCut ? { warnCut: P.warnCut } : {}), ...(P.overBlocked ? { overBlocked: P.overBlocked } : {}),
  };
}
