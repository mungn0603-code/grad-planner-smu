// 졸업요건 평가기(ADR 0001·0002·0024).
//
// 왜 있나: 학번·학과·전공제도마다 다른 졸업요건을 학교별 코드 없이 판정한다. 학교 규칙은 데이터(규칙 트리 IR)에만 있고,
// 이 파일은 "수강 기록 → (판 고르기 → 태그 → 재수강·중복 정리) → 프로그램별 규칙 트리 평가"만 한다.
// 첫 앱(V44)을 오라클로 두고 3,700개 사례를 차등 시험한다(ADR 0004). 동작을 바꾸면 오라클 해시가 깨진다.
//
// 불변식
// - 판정 기준은 이 파일 한 곳이다. 추천(plan.ts)·재수강(retake.ts)도 결과를 이 평가기로 다시 판정한다.
// - 엔진은 학교를 모른다. 학과·학점 숫자·이수구분은 Univ·Catalog 데이터에서만 읽는다(ADR 0001).
// - 한 과목은 한 번만 센다: 재수강은 하나만 남기고(out='retake'), 분리·통합 과목 중복은 빼고(out='dup'),
//   다전공·부전공 과목은 학생 프로그램 하나에만 배정한다(ADR 0024).
// - 데이터가 모자라 판정할 수 없으면 ok=null('확인 필요')로 남기고 충족·미충족으로 단정하지 않는다(ADR 0002).
//
// 파일 구성
//   1. 타입·학기 순서 / 2. 카탈로그 색인 / 3. 다전공·부전공 과목 배정 / 4. 수강 기록 정리(resolve)
//   5. 요건 세트 고르기(pickSet) / 6. 규칙 평가(match·evaluate) / 7. 평점·샘물 대조 / 8. 진입점(audit)·가정해 보기
import type { Univ, Catalog, Row, Profile, Enrollment, Rule, Filter, Result, ReqSet, With, When, N } from './types.ts';
import { nameKey } from './data.ts';

// ── 1. 타입·학기 순서 ──
export interface Ctx { univ: Univ; catalogs: Record<string, Catalog> }
export interface Item {
  i: number; code?: string; name: string; cr: number; cat: string; area?: string; term?: string;
  planned: boolean; lump: boolean; ed?: string; cat0?: Catalog;
  tags: Set<string>; ids: Set<string>; key: string;
  keys: Set<string>; // 같은 과목을 가리키는 이름 전부: 기록의 이름, 이름만 바뀐 과목의 교육과정 이름, 샘물 교양영역 괄호 안 이름(이슈 #89). 이름 비교는 모두 이것으로 한다
  same?: string; // 재수강으로 묶이는 같은 과목 표시(resolve가 정한다). 학점과 평점이 같은 기준을 쓴다
  out?: 'retake' | 'dup' | 'fail';    // 셈에서 빠진 이유
}
export interface Gpa { gpa: number; cr: number; terms: Record<string, { gpa: number; cr: number }> } // cr: 평점에 넣은 학점
export interface Audit { items: Item[]; programs: { id: string; role: string; result: Result }[]; warnings: string[]; gpa?: Gpa }

// 학기 순서: 1학기 < 여름 < 2학기 < 겨울. 학기가 없는 기록(예: 일괄 인정)은 맨 뒤로 보낸다
export const termOrd = (t?: string) => {
  if (!t) return 1e9;
  const y = +t.slice(0, 4), h = t.slice(5);
  return y * 4 + ({ '1': 0, S: 1, '2': 2, W: 3 } as Record<string, number>)[h];
};

// ── 2. 카탈로그 색인 ──
// 카탈로그 한 개의 색인(코드 → 판 → 행, 판별 대응표, 역대응 수)
interface Idx {
  cat: Catalog; eds: string[]; byCode: Map<string, Map<string, Row>>;
  map: Map<string, string[]>; rev: Map<string, Map<string, number>>;
}
// 카탈로그 객체를 키로 한 번만 만든다(오라클 3,700건·추천 검산에서 같은 카탈로그를 반복 평가하므로)
const IDX = new WeakMap<Catalog, Idx>();
function index(cat: Catalog, univ: Univ): Idx {
  let x = IDX.get(cat); if (x) return x;
  const eds = Object.keys(cat.editions).sort(), byCode = new Map<string, Map<string, Row>>(), map = new Map<string, string[]>();
  for (const ed of eds) for (const r of cat.editions[ed]) {
    if (!byCode.has(r.c)) byCode.set(r.c, new Map());
    const m = byCode.get(r.c)!; if (!m.has(ed)) m.set(ed, r);
  }
  for (const e of [...(cat.equiv || []), ...univ.equiv]) for (const f of e.from) for (const ed of e.ed || eds) map.set(ed + '|' + f, e.to);
  const rev = new Map<string, Map<string, number>>();
  // 역대응 수: 그 판에서 몇 과목이 같은 대응 과목으로 가는가(1이면 1:1 대응)
  for (const ed of eds) {
    const m = new Map<string, number>();
    for (const r of cat.editions[ed]) for (const t of map.get(ed + '|' + r.c) ?? [r.c]) m.set(t, (m.get(t) || 0) + 1);
    rev.set(ed, m);
  }
  x = { cat, eds, byCode, map, rev }; IDX.set(cat, x); return x;
}
const mapping = (x: Idx, ed: string, code: string) => x.map.get(ed + '|' + code) ?? [code];
// 같은 과목 판정 키: 그 판에서 1:1로만 대응하면 대응 과목 코드, 아니면 자기 코드.
// 1:N 분리·N:1 통합까지 같은 과목으로 묶으면 서로 다른 과목이 재수강으로 지워지므로 1:1만 묶는다
const canon = (x: Idx, ed: string, code: string) => {
  const m = mapping(x, ed, code);
  return m.length === 1 && (x.rev.get(ed)?.get(m[0]) || 0) === 1 ? m[0] : code;
};

export function strips(ctx: Ctx, cats: Catalog[]): RegExp[] {
  return [...ctx.univ.nameStrip, ...cats.flatMap(c => c.nameStrip || [])].map(s => new RegExp(s, 'g'));
}
// 프로그램의 교육과정: 학교 카탈로그 + 학생이 넣은 교육과정(Profile.own, id가 프로그램 id와 같을 때. 예: 자기설계융합전공)
const progCats = (p: Profile, ctx: Ctx, pid: string): Catalog[] =>
  [...(ctx.univ.programs[pid]?.catalogs ?? []).map(c => ctx.catalogs[c]).filter(Boolean), ...(p.own?.id === pid ? [p.own] : [])];
export function catalogsOf(p: Profile, ctx: Ctx): Catalog[] {
  return [...new Set(p.programs.flatMap(g => progCats(p, ctx, g.id)))];
}

// ── 3. 다전공·부전공 과목 배정 ──
// 다전공·부전공 과목 배정(policy.assign): 한 과목은 학생 프로그램 하나에만 들어간다.
// 이수구분이 종류(제2전공·연계·융합·부전공)를 정하고, 같은 종류가 둘 이상이면 교육과정에 그 과목이 있는 쪽, 없으면 먼저 고른 쪽.
// 종류 표시가 없는 이수구분(예: 추가전공)은 어느 프로그램에나 간다. 배정된 과목에 '@프로그램id' 태그를 붙인다
function assign(p: Profile, items: Item[], ctx: Ctx) {
  const A = ctx.univ.policy.assign; if (!A) return;
  const fams = new Set(Object.values(A.by).map(b => b.tag));
  const targets = p.programs.filter(g => g.role !== 'primary' && g.role !== 'track')
    .map(g => ({ id: g.id, fam: A.by[ctx.univ.programs[g.id]?.kind ?? g.role]?.tag })).filter(t => t.fam);
  if (!targets.length) return;
  const has = (id: string, it: Item) => progCats(p, ctx, id).some(cat => [...it.ids].some(x => index(cat, ctx.univ).byCode.has(x)));
  for (const it of items) if (!it.out && it.tags.has(A.tag)) {
    const mine = [...it.tags].filter(t => fams.has(t));
    const pool = mine.length ? targets.filter(t => mine.includes(t.fam!)) : targets;
    const t = pool.find(t => has(t.id, it)) ?? pool[0];
    if (t) it.tags.add('@' + t.id);
  }
}

// ── 4. 수강 기록 정리(resolve) ──
// 수강 기록을 평가할 수 있는 Item으로 바꾼다: 판 고르기 → 이수구분·영역 태그 → 재수강·중복 정리 → 다전공 배정.
// 이수구분·학점은 샘물 값이 우선이다(학생 기록은 샘물이 정답, ADR 0016). 카탈로그는 빈 값을 채울 때만 쓴다
export function resolve(p: Profile, es: Enrollment[], ctx: Ctx): { items: Item[]; warnings: string[] } {
  const { univ } = ctx, cats = catalogsOf(p, ctx), xs = cats.map(c => index(c, univ));
  const st = strips(ctx, cats), warnings: string[] = [];
  const items: Item[] = es.map((e, i) => {
    let row: Row | undefined, ed: string | undefined, x: Idx | undefined;
    if (e.code) {
      x = xs.find(v => v.byCode.has(e.code!));
      if (x) {
        const vers = x.byCode.get(e.code)!, latest = [...vers.keys()].sort().pop()!;
        const cy = String(p.catalogYear);
        if (e.planned) ed = latest;
        else {
          // 판 고르기: 수강한 해의 판(그 해 이하 가장 최근) → 요건 연도 판 → 그 과목이 있는 가장 최근 판
          let ed0 = cy;
          if (univ.policy.edition === 'term' && e.term) { const y = +e.term.slice(0, 4); ed0 = x.eds.filter(v => +v <= y).pop() || x.eds[0]; }
          ed = [ed0, cy].find(v => vers.has(v)) || latest;
        }
        row = vers.get(ed);
      } // 카탈로그에 없는 학수번호도 샘물의 과목명·이수구분·학점으로 그대로 센다(경고하지 않는다)
    }
    const name = e.name ?? row?.n ?? e.code ?? '', cat = e.category ?? row?.t ?? '';
    // 영역: 직접 고친 값(지금 있는 영역일 때) → 샘물 이수 당시 교양영역(없어진 과목·개편된 영역도 학교 기록대로) → 카탈로그
    const area = (e.area && univ.areas[e.area] ? e.area : undefined) ?? (e.cultArea ? univ.cultAreas?.find(m => new RegExp(m.re).test(e.cultArea!))?.area : undefined) ?? row?.a;
    const tags = new Set<string>(univ.categories[cat] ?? []);
    if (!(cat in univ.categories) && cat) warnings.push(`${name}: 이수구분 '${cat}'은 졸업 학점에만 넣었습니다`);
    for (const t of (area && univ.areas[area]) || []) tags.add(t);
    if (e.src) tags.add('src.' + e.src);
    if (e.code) for (const ct of univ.codeTags || []) if (new RegExp(ct.re).test(e.code)) ct.tags.forEach(t => tags.add(t));
    const ids = new Set<string>(); if (e.code) { ids.add(e.code); if (x && ed) for (const t of mapping(x, ed, e.code)) ids.add(t); }
    const key = nameKey(name, st), keys = new Set([key]);
    // 기록의 이름이 교육과정 어느 판에도 없으면 이름만 바뀐 과목으로 보고 교육과정 이름도 쓴다.
    // 교육과정에 있는 이름이면 더하지 않는다: 같은 학수번호를 다른 과목에 다시 쓴 학과가 있다(예: AR·VR HBIT0011 디자인스튜디오Ⅱ → 포트폴리오)
    if (row && row.n !== name && ![...x!.byCode.get(e.code!)!.values()].some(r => nameKey(r.n, st) === key)) keys.add(nameKey(row.n, st));
    const alias = e.cultArea?.match(/\(([^()]+)\)\s*$/)?.[1]; if (alias) keys.add(nameKey(alias, st));
    const it: Item = {
      i, code: e.code, name, cr: e.credits ?? row?.cr ?? 0, cat, area, term: e.term,
      planned: !!e.planned, lump: !!e.lump, ed, cat0: x?.cat, tags, ids, key, keys,
    };
    if (e.grade && /^(F|NP|U)$/i.test(e.grade)) it.out = 'fail';
    return it;
  });
  // 재수강: 같은 과목(1:1 대응, 또는 학수번호와 이름이 같은 기록)은 하나만 남긴다(가장 최근 기록. 재수강이 F여도 이전 기록은 지워진다)
  // 교육과정에 없는 과목(없어진 교양 등)과, 나중에 다른 과목이 된 학수번호도 학수번호와 이름이 같으면 재수강이다
  const groups = new Map<string, Item[]>(), at = new Map<string, string>();
  for (const it of items) if (it.code) {
    const n = it.code + '|' + it.key, k = at.get(n) ?? (it.cat0 && it.ed ? canon(index(it.cat0, univ), it.ed, it.code) : n);
    at.set(n, k); it.same = k;
    (groups.get(k) || groups.set(k, []).get(k)!).push(it);
  }
  for (const g of groups.values()) if (g.length > 1) {
    g.sort((a, b) => termOrd(b.term) - termOrd(a.term)); // ponytail: policy.retake.keep 'best'(성적 우선)는 아직 latest와 같게 처리
    g.slice(1).forEach(it => { if (!it.out) it.out = 'retake'; });
  }
  // 중복: 옛 판 과목이 대응하는 현재 판 과목을 또 들었으면 현재 판 쪽을 셈에서 뺀다(분리·통합 과목)
  const latestOf = (it: Item) => [...index(it.cat0!, univ).byCode.get(it.code!)!.keys()].sort().pop();
  const covered = new Set<string>();
  for (const it of items) if (!it.out && it.code && it.cat0 && it.ed && it.ed !== latestOf(it))
    for (const t of mapping(index(it.cat0, univ), it.ed, it.code)) covered.add(t);
  for (const it of items) if (!it.out && it.code && it.cat0 && it.ed === latestOf(it) && covered.has(it.code)) it.out = 'dup';
  assign(p, items, ctx);
  return { items, warnings };
}

// ── 5. 요건 세트 고르기(pickSet) ──
// 이수 형태: 다전공 > 부전공 > 마이크로전공 > 이수 제외(편입·유학생 등) > 심화전공 순으로 하나를 고른다.
// 주전공 학점이 이수 형태에 따라 달라지므로(예: 75 → 45 + 36) 세트의 when.with로 고른다(ADR 0024)
export const withOf = (p: Pick<Profile, 'programs' | 'admission' | 'student' | 'exempt'>): With =>
  p.programs.some(g => g.role === 'second') ? 'double'
  : p.programs.some(g => g.role === 'minor') ? 'minor'
  : p.programs.some(g => g.role === 'micro') ? 'micro'
  : p.exempt || p.admission !== 'freshman' || p.student === 'international' ? 'exempt' : 'single';
const whenOk = (w: When | undefined, p: Profile, prog: { role: string }, wi: With) => !w || ((!w.role || w.role === prog.role)
  && (!w.with || w.with === wi || (w.with === 'both' && wi === 'double' && p.programs.some(g => g.role === 'minor')))
  && (!w.admission || w.admission === p.admission) && (!w.student || w.student === p.student));
// 묶음 안에서 면제된 칸을 뺀다. 고르기 묶음(need)은 필요한 개수도 뺀 만큼 준다. 뺄 칸이 없으면 같은 규칙을 그대로 돌려준다
function prune(r: Rule, off: Set<string>): Rule {
  if (!('all' in r)) return r;
  const all = r.all.filter(x => !(x.id && off.has(x.id))).map(x => prune(x, off)), cut = r.all.length - all.length;
  if (!cut && all.every((x, i) => x === r.all[i])) return r;
  return { ...r, all, ...(cut && typeof r.need === 'number' ? { need: Math.max(0, r.need - cut) } : {}) };
}
export function pickSet(p: Profile, prog: { id: string; role: string; vars?: Record<string, number> }, univ: Univ): ReqSet | null {
  const w = withOf(p), P = univ.policy, ok = univ.sets.filter(s => s.program === prog.id
    && s.years[0] <= p.catalogYear && p.catalogYear <= s.years[1] && whenOk(s.when, p, prog, w));
  if (!ok.length) return null;
  // 조건이 더 구체적인 세트가 이긴다. 구체성이 같은 세트가 둘이면 데이터 오류라 조용히 고르지 않고 멈춘다
  const spec = (s: ReqSet) => Object.keys(s.when || {}).length;
  ok.sort((a, b) => spec(b) - spec(a));
  if (ok.length > 1 && spec(ok[0]) === spec(ok[1])) throw new Error(`요건 세트 겹침: ${prog.id} ${p.catalogYear}`);
  const s = ok[0]; if (!('all' in s.rule)) return s;
  const ex = prog.role === 'primary' ? (P.extra ?? []).filter(x => (!x.programs || x.programs.includes(prog.id)) && whenOk(x.when, p, prog, w)) : [];
  // 학교 기준 숫자는 세트에 있는 이름만 덮어쓴다
  const v: Record<string, number> = Object.assign({}, prog.role === 'primary' ? p.vars : prog.vars, ...ex.map(x => x.vars));
  const off = new Set([...(p.admission !== 'freshman' ? P.transferSkip ?? [] : []), ...(P.waive ?? [])
    .filter(x => (!x.key || p.waive?.includes(x.key)) && (x.from ?? 0) <= p.catalogYear && whenOk(x.when, p, prog, w)).flatMap(x => x.ids)]);
  const all = s.rule.all.flatMap((r): Rule[] => {
    if (!('use' in r)) return [r];
    const b = univ.blocks[r.use]; if (off.has(b?.id ?? r.use)) return [];
    const cut = b && off.size ? prune(b, off) : b; if (cut !== b) return [cut]; // 면제 칸이 있는 묶음은 $변수를 쓰지 않는다
    return [r.vars ? { ...r, vars: { ...r.vars, ...Object.fromEntries(Object.entries(v).filter(([k]) => k in r.vars!)) } } : r];
  });
  return { ...s, rule: { ...s.rule, all: [...all, ...ex.flatMap(x => (x.use ? [{ use: x.use }] : []))] } };
}

// ── 6. 규칙 평가(match·evaluate) ──
// 과목 하나가 필터에 맞는가. 학수번호·과목명 필터는 일괄 인정(lump) 기록에는 맞지 않는다(어느 과목인지 모르므로)
export function match(it: Item, f: Filter, nameSet?: Set<string>): boolean {
  if (it.out) return false;
  if (f.codes || f.names) {
    if (it.lump) return false;
    const byCode = !!f.codes && f.codes.some(c => it.ids.has(c));
    const byName = !!f.names && !!nameSet && [...it.keys].some(k => nameSet.has(k));
    if (!byCode && !byName) return false;
  }
  if (f.tags && !f.tags.some(t => it.tags.has(t))) return false;
  if (f.every && !f.every.every(t => it.tags.has(t))) return false;
  if (f.not && match(it, f.not, undefined)) return false;
  return true;
}

const NAMES = new WeakMap<Filter, Map<string, Set<string>>>(); // 필터별 정규화한 과목명 집합(평가마다 다시 만들지 않게)
// 규칙 5종(use·credits·courses·all·check)을 재귀로 평가한다(ADR 0002).
// have는 계획 과목까지, done은 성적이 난(계획 아닌) 과목만 센다. 화면이 '들으면 충족'과 '이미 충족'을 나눠 보이게
export function evaluate(rule: Rule, items: Item[], p: Profile, ctx: Ctx, st: RegExp[], vars: Record<string, number> = {}, id = 'root'): Result {
  const num = (n: N) => typeof n === 'number' ? n : (() => { const v = vars[n.slice(1)]; if (v == null) throw new Error(`변수 없음 ${n} (${id})`); return v; })();
  const rid = rule.id ?? id, base = { id: rid, ...(rule.label ? { label: rule.label } : {}) };
  const names = (f: Filter) => {
    if (!f.names) return undefined;
    const sig = st.map(r => r.source).join('|'); // 과목명 정규화 규칙이 다르면 다른 집합(카탈로그마다 nameStrip이 다를 수 있다)
    let m = NAMES.get(f); if (!m) NAMES.set(f, m = new Map());
    let s = m.get(sig); if (!s) m.set(sig, s = new Set(f.names.map(n => nameKey(n, st))));
    return s;
  };
  const pick = (f: Filter) => { const ns = names(f), nn = f.not ? names(f.not) : undefined;
    return items.filter(it => match(it, { ...f, not: undefined }, ns) && !(f.not && match(it, f.not, nn))); };
  if ('use' in rule) {
    const b = ctx.univ.blocks[rule.use]; if (!b) throw new Error(`블록 없음 ${rule.use}`);
    return evaluate(b, items, p, ctx, st, { ...vars, ...(rule.vars || {}) }, rule.id ?? b.id ?? rule.use);
  }
  if ('credits' in rule) {
    const need = num(rule.credits), hit = pick(rule.of);
    let have = hit.reduce((a, it) => a + it.cr, 0), done = hit.filter(it => !it.planned).reduce((a, it) => a + it.cr, 0);
    // 상한(capped): 일부 과목 묶음은 max학점까지만 인정한다. 넘친 학점만 빼서 나머지 과목 학점은 그대로 둔다
    for (const c of rule.capped || []) {
      const m = hit.filter(it => pick(c.of).includes(it)), max = num(c.max);
      have -= Math.max(0, m.reduce((a, it) => a + it.cr, 0) - max);
      done -= Math.max(0, m.filter(it => !it.planned).reduce((a, it) => a + it.cr, 0) - max);
    }
    return { ...base, kind: 'credits', ok: have >= need, have, done, need, used: hit.map(it => it.i) };
  }
  if ('courses' in rule) {
    const need = num(rule.courses), hit = pick(rule.of).filter(it => !it.lump);
    // 중복 이수 인정: 전공·교양 등으로 센 과목도 정해진 학점까지 이 묶음에 겹쳐 센다(총학점은 과목마다 한 번만 세므로 그대로다)
    let left = rule.also?.credits ?? 0;
    if (left) for (const it of pick({ ...rule.of, every: undefined }).filter(it => !it.lump && !hit.includes(it) && rule.also!.tags.some(t => it.tags.has(t))).sort((a, b) => a.cr - b.cr))
      if (it.cr <= left) { left -= it.cr; hit.push(it); }
    return {
      ...base, kind: 'courses', ok: hit.length >= need, have: hit.length,
      done: hit.filter(it => !it.planned).length, need, used: hit.map(it => it.i),
    };
  }
  if ('all' in rule) {
    const children = rule.all.map((r, k) => evaluate(r, items, p, ctx, st, vars, `${rid}.${k}`));
    const need = rule.need == null ? children.length : num(rule.need);
    const met = children.filter(c => c.ok === true), nullN = children.filter(c => c.ok === null).length;
    const okN = rule.disjoint ? disjointMax(met, need) : met.length;
    const doneN = children.filter(c => c.done >= c.need).length;
    // 모르는 칸(null)까지 채워지면 충족할 수 있는 경우는 null(확인 필요). 미충족으로 단정하지 않는다(ADR 0002)
    return { ...base, kind: 'all', ok: okN >= need ? true : okN + nullN >= need ? null : false, have: okN, done: doneN, need, children };
  }
  const v = p.checks[rule.check], need = rule.min == null ? 1 : num(rule.min);
  // 프로그램 목록이 있으면 고른(가져온) 프로그램 중 목록에 든 개수. 예전 직접 입력값이 더 크면 그 값
  const ns = (x: string) => x.replace(/\s/g, ''), done = rule.list && p.done?.length ? rule.list.filter(n => p.done!.some(d => ns(d) === ns(n))).length : null;
  if (v == null && done == null) return { ...base, kind: 'check', ok: null, have: 0, done: 0, need, note: '입력 필요' };
  const have = Math.max(done ?? 0, typeof v === 'boolean' ? (v ? 1 : 0) : v ?? 0);
  return { ...base, kind: 'check', ok: have >= need, have, done: have, need };
}

// 서로 같은 과목을 쓰지 않는 충족 묶음을 cap개까지 고를 수 있는지(가장 많이 고른 수). 충족 묶음은 몇 개라 전부 따져 본다.
// 탐욕으로 고르면 한 과목이 두 묶음을 동시에 채운 것으로 세거나 더 나은 조합을 놓친다(예: 마이크로전공 2개 겹침 금지, ADR 0024)
const usedOf = (r: Result): number[] => r.used ?? (r.children ?? []).flatMap(usedOf);
function disjointMax(rs: Result[], cap: number): number {
  const sets = rs.map(r => new Set(usedOf(r))); let best = 0;
  const go = (i: number, taken: Set<number>, n: number) => {
    best = Math.max(best, n); if (best >= cap || i >= sets.length || n + sets.length - i <= best) return;
    if (![...sets[i]].some(x => taken.has(x))) go(i + 1, new Set([...taken, ...sets[i]]), n + 1);
    go(i + 1, taken, n);
  };
  go(0, new Set(), 0); return best;
}

// ── 7. 평점·샘물 대조 ──
// 재수강으로 지워진 기록인가: 같은 과목(resolve의 same)을 나중에 다시 들어 성적이 나왔으면 지워진다.
// 다시 듣는 중이거나 계획만 한 재수강은 아직 성적이 없으므로 학교 성적표처럼 예전 성적이 평점에 남는다
export const replaced = (items: Item[], es: Enrollment[]) => (it: Item) =>
  items.some(o => o !== it && !o.planned && !!es[o.i]?.grade && termOrd(o.term) > termOrd(it.term)
    && !!it.same && o.same === it.same);

// 평점평균: 척도에 있는 성적(P·NP 등은 빼고)을 학점으로 가중 평균한다. 계획 과목·중복은 빼고,
// 재수강 이전 기록과 F는 나중에 다시 들어 성적이 나왔으면 뺀다(replaced). 학기 평점은 그 학기 성적표 그대로(재수강 여부와 상관없이) 계산한다
// ponytail: 재수강 F 처리와 P/NP 제외는 학칙 원문 미확인(ADR 0014). 학교 기준이 다르면 여기만 고친다

// 평점 표시: 소수 둘째 자리 아래는 절사(학사에 관한 규정 제27조 ②, ADR 0014). 1e-9는 4.0이 3.9999…로 계산될 때 3.99가 되지 않게 하는 여유값
// ponytail: 절사는 상명대 학칙 고정. 다른 대학이 오면 policy.gpa로 옮긴다
export const gpaText = (g: number) => (Math.floor(g * 100 + 1e-9) / 100).toFixed(2);
export function gpa(items: Item[], es: Enrollment[], scale: Record<string, number>): Gpa | undefined {
  const pt = (it: Item) => {
    const e = es[it.i];
    // 편입 전적대학 학점·학점교류 인정학점은 평점평균 산출에서 뺀다(학사에 관한 규정 제33조 ④, 제51조 ③)
    if (e?.src === 'transfer' || e?.src === 'exchange') return undefined;
    const g = e?.grade?.trim().toUpperCase();
    return g != null && g in scale && !it.planned && it.cr > 0 ? scale[g] : undefined;
  };
  const rep = replaced(items, es);
  const avg = (xs: Item[]) => {
    const cr = xs.reduce((a, it) => a + it.cr, 0);
    return { gpa: cr ? xs.reduce((a, it) => a + pt(it)! * it.cr, 0) / cr : 0, cr };
  };
  const graded = items.filter(it => pt(it) != null);
  const all = graded.filter(it => (!it.out || it.out === 'fail' || it.out === 'retake') && !rep(it));
  if (!all.length) return;
  const terms: Gpa['terms'] = {};
  for (const t of new Set(graded.map(it => it.term ?? ''))) terms[t] = avg(graded.filter(it => (it.term ?? '') === t));
  return { ...avg(all), terms };
}

// 학교가 판정한 이수구분별 취득학점(샘물 학점이수상황표)과 앱이 센 값을 견준다. 성적이 나온 기록과 전적대학 등 일괄 인정만 센다(수강 중·계획·F·재수강 이전·중복 제외).
// 다르면 과목 이수구분이 성적표와 졸업 판정에서 다르게 잡힌 것이라(교육과정 개편·이수구분 변경 등) 학생에게 알린다
export function cmpDiff(items: Item[], es: Enrollment[], school: Record<string, number>): string[] {
  const mine: Record<string, number> = {};
  for (const it of items) if (!it.out && !it.planned && (es[it.i]?.grade || it.lump)) mine[it.cat] = (mine[it.cat] ?? 0) + it.cr;
  return [...new Set([...Object.keys(school), ...Object.keys(mine)])]
    .filter(c => Math.abs((school[c] ?? 0) - (mine[c] ?? 0)) > 1e-9)
    .map(c => `${c || '이수구분 없음'}: 샘물 ${school[c] ?? 0}학점, 학점플래너 ${mine[c] ?? 0}학점`);
}

// ── 8. 진입점(audit)·가정해 보기 ──
// 판정 진입점. 화면·추천·재수강·오라클이 모두 이 함수 하나로 판정한다
export function audit(p: Profile, es: Enrollment[], ctx: Ctx): Audit {
  const { items, warnings } = resolve(p, es, ctx), st = strips(ctx, catalogsOf(p, ctx));
  // 성적이 있으면 평점 입력 항목을 계산값으로 채운다(직접 넣은 값보다 우선)
  const g = ctx.univ.policy.gpa, G = g && gpa(items, es, g.scale);
  if (g && G) p = { ...p, checks: { ...p.checks, [g.check]: G.gpa } };
  const programs = p.programs.map(g => {
    const set = pickSet(p, g, ctx.univ);
    const result: Result = set ? { ...evaluate(set.rule, items, p, ctx, st, {}, g.id), id: g.id }
      : { id: g.id, ok: null, have: 0, done: 0, need: 0, note: `${p.catalogYear}학번 미지원` };
    return { id: g.id, role: g.role, result };
  });
  return { items, programs, warnings, ...(G ? { gpa: G } : {}) };
}

// 가정해 보기: 고른 다전공·마이크로전공의 과목을 그 이수구분으로 옮긴다. 앞에 고른 것부터, 한 과목은 한 곳에만 넣는다(학교: 중복 인정 불가).
// keep 태그가 있는 과목은 옮기지 않는다(예: 주전공 학점을 지키려면 'major'). 반환: 수강 기록 순번 → 새 이수구분
// ponytail: 고른 순서대로 넣는다. 주전공·다전공 같은 과목 6학점 중복 인정과 최적 배정은 하지 않는다(필요하면 plan.ts 정수계획으로)
export function reassign(p: Profile, es: Enrollment[], ctx: Ctx, picks: { cat: string; of: Filter; keep?: string[] }[]): Record<number, string> {
  const { items } = resolve(p, es, ctx), st = strips(ctx, catalogsOf(p, ctx)), out: Record<number, string> = {};
  for (const k of picks) {
    const ns = k.of.names && new Set(k.of.names.map(n => nameKey(n, st)));
    for (const it of items) if (!(it.i in out) && !it.lump && !k.keep?.some(t => it.tags.has(t)) && match(it, k.of, ns)) out[it.i] = k.cat;
  }
  return out;
}

// 결과 트리에서 id로 찾기
export function find(r: Result | undefined, id: string): Result | undefined {
  if (!r) return; if (r.id === id) return r;
  for (const c of r.children || []) { const x = find(c, id); if (x) return x; }
}
