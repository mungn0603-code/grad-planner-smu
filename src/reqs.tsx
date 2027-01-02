// 학점 계산기(샘물 기준 졸업요건)와 졸업요건 요약·카드. 카드는 학점 플래너의 전공제도 계획(가정 반영)도 같이 쓴다
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { pickSet, cmpDiff, resolve, match, catalogsOf, strips, withOf, type Audit, type Ctx, type Gpa, type Item } from '../engine/audit.ts';
import { catNeed } from './student.ts';
import type { Enrollment, Filter, Profile, Result, Row, Rule, Univ } from '../engine/types.ts';
import { nameKey } from '../engine/data.ts';
import { termOrd, termLabel, gpaText, modeOf, progName, roleText, type Me, type PageProps } from './state.ts';
import { runPlan, applySwaps, type PlanMsg } from './run.ts';
import { useChecks, CheckInput } from './checks.tsx';
import { areaHeadText, bucketOf } from './status.ts';
import { Page, Loading, Empty, Caret, Fold, Box, Pill, DataTable, PillToggle, Collapsible, CollapsibleContent, CollapsibleTrigger, cn, type Tone } from './ui.tsx';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { NativeSelect } from '@/components/ui/native-select';
import { Count } from './count.tsx';

// 상태 → 알약 색(부족·수강 중 충족 가정·입력 필요·충족, ADR 0049)
const toneOf = (cls: string): Tone => cls === 'ok' ? 'ok' : cls === 'pending' ? 'brand' : cls === 'bad' ? 'bad' : 'warn';
const unitOf = (r: Result) => (r.kind === 'credits' ? '학점' : r.kind === 'courses' ? '과목' : '개');
function status(r: Result): [string, string] {
  const b = bucketOf(r);
  if (b === 'null') return ['null', r.note ?? '입력 필요'];
  if (b === 'ok') return ['ok', '충족'];
  if (b === 'pending') return ['pending', '수강 중 · 충족 가정'];
  if (r.kind === 'check') return ['bad', '기준 미달'];
  if (r.kind === 'all' && r.need >= (r.children?.length ?? 0)) return ['bad', '부족'];
  return ['bad', `${+(r.need - r.have).toFixed(2)}${unitOf(r)} 부족`];
}
const numText = (r: Result) => r.kind === 'check' ? (r.ok === null ? '' : `${r.have} / ${r.need}`)
  : r.kind === 'all' ? (r.children && r.need < r.children.length ? `${r.children.length}개 중 ${r.need}개` : '')
  : `${r.have}/${r.need}${unitOf(r)}${r.done !== r.have ? ` (이수 ${r.done})` : ''}`;

export function reportHref(x: { univ: string; program: string; year: number; rule: string }) {
  const title = `[졸업 요건 오류] ${x.univ} ${x.program} ${x.year} ${x.rule}`;
  const body = `대학: ${x.univ}\n프로그램: ${x.program}\n요건 연도: ${x.year}\n규칙 id: ${x.rule}\n\n무엇이 다른지(학교 기준 문서 링크가 있으면 함께):\n`;
  const base = import.meta.env.VITE_REPORT_URL as string | undefined;
  return { title, body, href: base ? `${base}${base.includes('?') ? '&' : '?'}title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}` : null };
}

// 요건 트리 한 칸. 전부 닫힌 채로 시작한다. 과목으로 채우는 칸은 펼치면 관련 과목, 입력 항목은 확인 방법이 나온다
function Node({ r, title, x }: { r: Result; title?: string; x: Look }) {
  const [cls, txt] = status(r), pct = r.need > 0 ? Math.min(100, (r.have / r.need) * 100) : 100;
  const name = <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-left"><span className="font-medium">{title ?? r.label ?? r.id}</span> <span className="text-[13px] text-muted-foreground tabular-nums">{numText(r)}</span></span>;
  const tail = <><Progress value={pct} className="max-md:hidden" /><Pill tone={toneOf(cls)}>{txt}</Pill></>;
  const rule = x.rules.get(r), f = rule && ofOf(rule, x.univ);
  const body = r.children?.length
    ? kidsOf(r).map(c => <Node key={c.id} r={c} x={x} />)
    : f && Object.keys(f).length ? <Related r={r} f={f} x={x} />
    : r.kind === 'check' && rule && (rule.hint || 'list' in rule) ? <CheckHelp rule={rule} /> : null;
  const row = 'grid w-full items-center gap-2.5 rounded-lg px-1 py-2.5 text-[15px] md:gap-3';
  if (!body) return <div className={cn(row, 'grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(120px,1fr)_130px_auto] md:pl-7')}>{name}{tail}</div>;
  return <Collapsible className="group/node border-t border-line-2 first:border-t-0">
    <CollapsibleTrigger className={cn(row, 'grid-cols-[18px_minmax(0,1fr)_auto] hover:bg-brand-50/50 md:grid-cols-[18px_minmax(120px,1fr)_130px_auto]')}><Caret className="group-data-[state=open]/node:rotate-90" />{name}{tail}</CollapsibleTrigger>
    <CollapsibleContent className="pb-2 pl-6">{body}</CollapsibleContent></Collapsible>;
}


// 라벨 없는 '전부 충족' 묶음(데이터 구조용)은 한 단계 풀어서 보여 준다
const kidsOf = (r: Result) => (r.children ?? []).flatMap(c => (!c.label && c.kind === 'all' && c.children && c.need >= c.children.length ? c.children : [c]));
const findId = (r: Result | undefined, id: string): Result | undefined => !r ? undefined : r.id === id ? r : r.children?.map(c => findId(c, id)).find(Boolean);
const usedIn = (r: Result, out = new Set<number>()) => { r.used?.forEach(i => out.add(i)); r.children?.forEach(c => usedIn(c, out)); return out; };
// 카드로 보여 줄 요건: 주전공 세트의 묶음(primary·교양 필수 영역·라벨 없는 묶음)을 한 단계 풀고, 졸업 학점(요약 상자)과 기준 0인 항목은 뺀다.
// 다전공·부전공 학점 합계(ext)는 프로그램별 카드가 있으면 뺀다(ADR 0024). 학과 정보 없이 가져온 다전공('ext' 프로그램)만 있으면 합계로 보인다
// ponytail: 묶음 id(primary·gearea·ext)는 상명 천안 데이터 기준. 다른 대학을 열면 데이터에 카드 표시 여부를 둔다
const cardsOf = (r: Result, sumExt: boolean) => (r.children ?? []).flatMap(c => (c.id === 'primary' || c.id === 'gearea' || !c.label) && c.children ? c.children : [c])
  .filter(c => c.id !== 'total' && !(c.kind === 'credits' && c.need === 0) && (sumExt || c.id !== 'ext'));
export type Card = { key: string; title: string; rs: { r: Result; program: string; title?: string }[]; basis?: string; now?: Got };
// 영역별 정렬(docs/decisions/0043): 규칙이 인정하는 이수구분 태그로 나눈다. major2·md → 다전공, ge → 교양, major → 전공, 판정 칸은 기타
const AREAS = ['전공', '교양', '다전공·마이크로전공', '기타'];
const tagsOf = (rule: Rule | undefined, u: Univ): string[] => !rule ? [] : 'use' in rule ? tagsOf(u.blocks[rule.use], u)
  : 'all' in rule ? rule.all.flatMap(r => tagsOf(r, u)) : 'of' in rule ? [...(rule.of.tags ?? []), ...(rule.of.every ?? [])] : [];
function areaOf(c: Card, primary: string | undefined, rules: Map<Result, Rule>, u: Univ) {
  const { r, program } = c.rs[0];
  if (program !== primary) return 2;
  if (r.kind === 'check') return 3;
  const t = tagsOf(rules.get(r), u);
  return t.some(x => x === 'major2' || x === 'md') ? 2 : t.includes('ge') ? 1 : t.some(x => x.startsWith('major')) ? 0 : 3;
}
const SORT_KEY = 'reqSort';
const readSort = () => { try { return localStorage.getItem(SORT_KEY) === 'status' ? 'status' : 'area'; } catch { return 'area'; } };

// 결과 칸 → 규칙. 결과 트리와 규칙 트리를 나란히 따라간다(use는 바깥 규칙을 남긴다: hint가 거기 있을 수 있다)
function mapRules(rule: Rule, res: Result, u: Univ, out: Map<Result, Rule>) {
  if (!out.has(res)) out.set(res, rule);
  if ('use' in rule) return mapRules(u.blocks[rule.use], res, u, out);
  if ('all' in rule) rule.all.forEach((r, k) => { const c = res.children?.[k]; if (c) mapRules(r, c, u, out); });
}
const ofOf = (rule: Rule, u: Univ): Filter | undefined => 'use' in rule ? ofOf(u.blocks[rule.use], u) : 'of' in rule ? rule.of : undefined;

// 요건 칸을 펼쳤을 때 쓰는 조회표: 칸별 규칙, 수강 기록, 아직 안 들은 카탈로그 과목(최신 판)
type Look = { rules: Map<Result, Rule>; items: Item[]; es: Enrollment[]; univ: Univ; todo: (f: Filter) => Item[] };
function lookOf(a: Audit, profile: Profile, ctx: Ctx, es: Enrollment[]): Look {
  const u = ctx.univ, rules = new Map<Result, Rule>();
  for (const g of profile.programs) { try { const st = pickSet(profile, g, u), r = a.programs.find(x => x.id === g.id)?.result; if (st && r) mapRules(st.rule, r, u, rules); } catch { /* 세트 겹침은 화면 위 오류로 보인다 */ } }
  const cats = catalogsOf(profile, ctx), sp = strips(ctx, cats), ns = (f?: Filter) => f?.names && new Set(f.names.map(n => nameKey(n, sp)));
  const codes = new Set<string>(), keys = new Set<string>();
  a.items.filter(it => !it.out).forEach(it => { it.ids.forEach(c => codes.add(c)); keys.add(it.key); });
  // 추천하지 않는 과목(교직·다른 학과 전용 교양, 내국인에게 유학생 전용)은 '들을 과목'에서 뺀다
  const excl = [...u.policy.noPlan, ...(profile.student === 'international' ? [] : u.policy.intlOnly)];
  let cat: Item[] | undefined;
  const todo = (f: Filter) => {
    if (!cat) { const seen = new Set<string>(), rows: Row[] = [];
      for (const c of cats) { const eds = Object.keys(c.editions).sort(); for (const r of c.editions[eds[eds.length - 1]]) if (!seen.has(r.c)) { seen.add(r.c); rows.push(r); } }
      cat = resolve(profile, rows.map(r => ({ code: r.c, planned: true as const })), ctx).items.filter(it => !excl.some(e => match(it, e, ns(e)))); }
    const nf = ns(f), nn = ns(f.not);
    return cat.filter(it => !keys.has(it.key) && ![...it.ids].some(c => codes.has(c)) && match(it, { ...f, not: undefined }, nf) && !(f.not && match(it, f.not, nn)));
  };
  return { rules, items: a.items, es, univ: u, todo };
}
// 요건 칸 하나에서 아직 안 들은 과목. 들은 과목은 '들어간 과목'에만 보인다(같은 표를 두 번 보이지 않는다)
function Related({ r, f, x }: { r: Result; f: Filter; x: Look }) {
  const todo = useMemo(() => x.todo(f), [x, f]), gap = +(r.need - r.have).toFixed(2);
  return <div className="flex flex-col gap-2 px-1 pb-2.5 text-sm">
    {r.ok === false && <p>이 중에서 <b>{gap}{unitOf(r)}</b> 더 들어야 해요.</p>}
    {!todo.length ? <p className="text-muted-foreground">더 들을 수 있는 과목이 없어요.</p> :
      <DataTable head={['과목명', '학점', '이수구분', '학수번호']} className="max-h-[340px]">
        {todo.map(it => <tr key={it.code}><td className="min-w-[9em] !text-left !whitespace-normal">{it.name}</td><td>{it.cr}</td><td>{it.cat || '—'}</td><td className="text-muted-foreground">{it.code}</td></tr>)}
      </DataTable>}
  </div>;
}

// 성적표로 알 수 없는 입력 항목(비교과·인증·평점)의 확인 방법. 규칙에 프로그램 목록(list)이 있으면 보여 준다
const isGpa = (rule: Rule | undefined, u: Univ) => !!rule && 'check' in rule && rule.check === u.policy.gpa?.check;
function CheckHelp({ rule, gpa }: { rule?: Rule; gpa?: Gpa }) {
  const list = rule && 'list' in rule ? rule.list : undefined;
  return <div className="flex flex-col gap-2 px-1 pb-2.5 text-sm">
    {gpa && <p>평점평균 <b className="font-bold text-brand tabular-nums">{gpaText(gpa.gpa)}</b> / 4.5 ({gpa.cr}학점). 공식 평점은 샘물에서 확인해 주세요.</p>}
    {rule?.hint && <p>{rule.hint}</p>}
    {!!list?.length && <><p>인정되는 비교과 프로그램 {list.length}개</p><ul className="list-disc pl-5">{list.map(n => <li key={n}>{n}</li>)}</ul></>}
  </div>;
}

// 펼친 카드 맨 위 안내. 하위 항목이 있으면 몇 개를 채워야 하는지만 적는다(인정 기준 문구는 화면에 쓰지 않는다, 이슈 #42)
function basis(rule: Rule | undefined, r: Result, u: Univ): string | undefined {
  if (!rule) return;
  if (rule.hint) return rule.hint;
  if ('use' in rule) return basis(u.blocks[rule.use], r, u);
  if ('all' in rule) { const n = (r.children ?? []).filter(c => c.label).length; return n ? (r.need < n ? `아래 ${n}개 중 ${r.need}개 충족 필요` : `아래 ${n}개 모두 충족 필요`) : undefined; }
}
const short = (c: string) => c.replace(/^\d/, ''); // 1전선·전선 → 전선(앞 숫자는 뺀다)
// 요건 칸이 세는 이수구분(짧은 이름). 이수구분 태그로 세는 칸만 — 지정 과목·교양 영역 칸은 빈 목록
function catsOf(rule: Rule | undefined, u: Univ): string[] {
  const f = rule && ofOf(rule, u), all = Object.values(u.categories).flat();
  if (!f || f.codes || f.names || f.not || [...(f.tags ?? []), ...(f.every ?? [])].some(t => !all.includes(t))) return [];
  const cats = Object.keys(u.categories).filter(c => (f.every ?? []).every(t => u.categories[c].includes(t)) && (!f.tags || f.tags.some(t => u.categories[c].includes(t))));
  return [...new Set(cats.map(short))];
}
// 이수구분별 들은 학점과 기준학점(샘물 학점이수상황표 졸업기준, need). 아래 두 줄은 카드 합계(들은 / 기준, 남은 학점)
type Got = { rows: { c: string; n: number; need?: number }[]; have: number; done: number; need: number; left: number };
const ORDER = ['전필', '학기', '전심', '전선', '교필', '교선'];
const rank = (c: string) => { const k = ORDER.indexOf(c); return k < 0 ? ORDER.length : k; };
function breakdown(r: Result, items: Item[], es: Enrollment[], cats: string[] = [], need: Record<string, number> = {}): Got | undefined {
  if (r.kind !== 'credits') return;
  const m = new Map<string, number>(cats.length > 1 ? cats.filter(c => need[c] > 0).map(c => [c, 0]) : []);
  for (const i of r.used ?? []) { const it = items[i]; if (!it) continue; const c = short(es[it.i]?.category ?? it.cat ?? '기타'); m.set(c, (m.get(c) ?? 0) + it.cr); }
  return { rows: [...m].map(([c, n]) => ({ c, n: +n.toFixed(1), ...(cats.length > 1 && need[c] > 0 ? { need: need[c] } : {}) })).sort((x, y) => rank(x.c) - rank(y.c) || y.n - x.n),
    have: +r.have.toFixed(1), done: +r.done.toFixed(1), need: r.need, left: +Math.max(0, r.need - r.have).toFixed(1) };
}
// 이수구분 하나에 타일 하나(교필 4 / 14학점), 끝에 합계 두 타일. 학기는 샘물 약칭이라 학부기초로 쓴다
const catName = (c: string) => (c === '학기' ? '학부기초' : c);
const Tile = ({ k, v, brand }: { k: string; v: ReactNode; brand?: boolean }) => <div className={cn('flex flex-col gap-0.5 rounded-xl px-3.5 py-3', brand ? 'bg-brand-50' : 'bg-slate-50')}>
  <dt className={cn('text-[13px]', brand ? 'font-semibold text-brand' : 'text-muted-foreground')}>{k}</dt><dd className="text-[15px] tabular-nums [&_b]:text-lg [&_b]:font-extrabold">{v}</dd></div>;
const GotLine = ({ g }: { g: Got }) => <dl className="mb-4 grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))] gap-2">
  {g.rows.map(x => <Tile key={x.c} k={catName(x.c)} v={<><b>{x.n}</b>{x.need ? ` / ${x.need}` : ''}학점</>} />)}
  <Tile k={g.have > g.done ? '채운 학점 (예정 포함)' : '들은 학점'} v={<><b>{g.have}</b> / {g.need}학점</>} />
  <Tile k="남은 학점" brand v={g.left > 0 ? <><b>{g.left}</b>학점</> : '다 채웠어요'} /></dl>;

const subIds = (program: string, r: Result, out = new Set<string>()) => { out.add(`${program}.${r.id}`); r.children?.forEach(c => subIds(program, c, out)); return out; };

export function ResultPage(props: PageProps) {
  const { s, univ, ctx, profile, a } = props;
  // 카드를 펼쳤을 때 보이는 '채울 추천 과목'은 학점 플래너와 같은 추천을 쓴다(같은 옵션·바꾸기)
  // ponytail: 화면에 들어올 때마다 추천을 다시 푼다(Worker, 수백 ms). 느려지면 학점 플래너와 결과를 나눠 갖는다
  const [plan, setPlan] = useState<PlanMsg | null>(null);
  const ready = !!(univ && ctx && profile && ctx.univ === univ && s.es.length);
  useEffect(() => { if (!ready) return; let off = false;
    runPlan({ profile: profile!, enrollments: s.es, ctx: ctx!, opts: { season: s.season, overload: s.overload, tracks: s.me.tracks, ...(s.early?.on ? { targetSem: s.early.sem } : {}) } }).then(r => { if (!off) setPlan(r); });
    return () => { off = true; }; }, [ready, profile, s.es, s.season, s.overload, s.me.tracks.join(), s.early?.on, s.early?.sem]); // eslint-disable-line
  const prog = univ?.programs[s.me.program];
  const sub = prog && profile ? `${s.me.year}학번 ${prog.name} · ${modeOf(profile, s.me)}` : undefined;
  if (!s.es.length) return <Page title="학점 계산기" narrow><Empty /></Page>;
  if (!univ || !profile || !a || !ready) return <Page title="학점 계산기" sub={sub}><Loading /></Page>;
  return <Page title="학점 계산기" sub={sub}><Reqs props={props} a={a} profile={profile} ctx={ctx!} es={s.es} plan={plan} calc /></Page>;
}

// 끝 모서리만 살짝 둥글린 도넛 조각 경로(반원 round와 직각 butt의 절충). 12시 방향(-π/2)에서 시계 방향
function arcPath(cx: number, cy: number, rIn: number, rOut: number, a0: number, a1: number, cr = 3) {
  const sweep = a1 - a0;
  if (sweep <= 0.002) return '';
  const pt = (r: number, a: number) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
  if (sweep >= Math.PI * 2 - 0.002) { // 100% 꽉 찬 링
    const m = a0 + Math.PI;
    return `M ${pt(rOut, a0)} A ${rOut} ${rOut} 0 1 1 ${pt(rOut, m)} A ${rOut} ${rOut} 0 1 1 ${pt(rOut, a0)} Z `
      + `M ${pt(rIn, a0)} A ${rIn} ${rIn} 0 1 0 ${pt(rIn, m)} A ${rIn} ${rIn} 0 1 0 ${pt(rIn, a0)} Z`;
  }
  const c = Math.min(cr, (rOut - rIn) / 2, (sweep * rIn) / 2.5), ao = c / rOut, ai = c / rIn;
  const lo = (a1 - ao) - (a0 + ao) > Math.PI ? 1 : 0, li = (a1 - ai) - (a0 + ai) > Math.PI ? 1 : 0;
  return `M ${pt(rOut - c, a0)} Q ${pt(rOut, a0)} ${pt(rOut, a0 + ao)} A ${rOut} ${rOut} 0 ${lo} 1 ${pt(rOut, a1 - ao)} `
    + `Q ${pt(rOut, a1)} ${pt(rOut - c, a1)} L ${pt(rIn + c, a1)} Q ${pt(rIn, a1)} ${pt(rIn, a1 - ai)} `
    + `A ${rIn} ${rIn} 0 ${li} 0 ${pt(rIn, a0 + ai)} Q ${pt(rIn, a0)} ${pt(rIn + c, a0)} Z`;
}

// 졸업 학점 도넛 차트(모서리만 살짝 둥글린 일자 끝처리). 이수 완료와 수강 중·이수 예정을 두 색으로 나눠 그린다
function CreditDonut({ done, have, need, pct }: { done: number; have: number; need: number; pct: number }) {
  const TAU = Math.PI * 2, TOP = -Math.PI / 2, rIn = 47, rOut = 61;
  const d = Math.min(need, Math.max(0, done)), h = Math.min(need, Math.max(d, have)), p = Math.max(0, h - d);
  const dAng = need ? (d / need) * TAU : 0, pAng = need ? (p / need) * TAU : 0;
  const gap = dAng > 0.04 && pAng > 0.04 ? Math.min(0.032, pAng * 0.25) : 0;
  const donePath = dAng > 0 ? arcPath(68, 68, rIn, rOut, TOP, TOP + dAng - gap / 2, 3) : '';
  const planPath = pAng > 0 ? arcPath(68, 68, rIn, rOut, TOP + dAng + gap / 2, TOP + dAng + pAng - (h >= need ? gap : 0), 3) : '';
  return <div className="flex max-w-full shrink-0 flex-col items-center">
    <div className="relative size-[136px] shrink-0">
      <svg viewBox="0 0 136 136" width="136" height="136" className="block size-full overflow-visible" role="img" aria-label={`졸업 학점 ${pct}% 달성 (${+have.toFixed(1)} / ${need}학점)`}>
        <circle cx="68" cy="68" r="54" fill="none" stroke="#E8ECF4" strokeWidth="14" />
        {donePath && <path d={donePath} fill="var(--color-brand)" fillRule="evenodd" />}
        {planPath && <path d={planPath} fill="#8FA3F2" fillRule="evenodd" />}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-[26px] leading-tight font-extrabold tracking-[-0.03em] text-brand tabular-nums">{pct}%</span>
        <span className="text-xs font-medium text-muted-foreground tabular-nums">{+have.toFixed(1)} / {need}</span>
      </div>
    </div>
    {done !== have && <div className="mt-2 flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
      <span className="inline-flex items-center gap-1"><i className="inline-block size-2 rounded-[2px] bg-brand" aria-hidden="true" />이수 {+done.toFixed(1)}</span>
      <span className="inline-flex items-center gap-1"><i className="inline-block size-2 rounded-[2px] bg-[#8FA3F2]" aria-hidden="true" />예정 {+(have - done).toFixed(1)}</span>
    </div>}
  </div>;
}

// 상태별 묶음 제목(부족 4)
const GroupHead = ({ children, n }: { children: ReactNode; n: ReactNode }) =>
  <h2 className="mb-3 flex items-center gap-2 px-1 text-base font-bold">{children}<span className="inline-flex h-[22px] items-center rounded-full bg-[#E8ECF4] px-2 text-xs font-bold text-ink">{n}</span></h2>;

// 졸업요건 요약과 상태별 카드. 학점 계산기(샘물 기준, calc)와 학점 플래너(가정 반영)가 같이 쓴다
export function Reqs({ props, a, profile, ctx, es, plan, calc }: { props: PageProps; a: Audit; profile: Profile; ctx: Ctx; es: Enrollment[]; plan: PlanMsg | null; calc?: boolean }) {
  const { s, dispatch, toast } = props, univ = ctx.univ;
  const look = useMemo(() => lookOf(a, profile, ctx, es), [a, profile, ctx, es]);
  const checks = useChecks(props), setMe = (v: Partial<Me>) => dispatch({ t: 'me', v });
  const checkOf = (r: Result) => checks.groups.flatMap(g => g.checks).find(c => c.key === r.id || c.label === r.label);
  const primary = a.programs.find(g => g.role === 'primary'), prim = primary?.result;
  const total = findId(prim, 'total');
  const pct = total && total.need ? Math.min(100, Math.round((total.have / total.need) * 100)) : 0;
  const tracks = calc ? a.programs.filter(g => g.role === 'track') : [];
  const exts = profile.programs.filter(g => g.role === 'second' || g.role === 'minor' || g.role === 'micro');
  const prims = prim ? cardsOf(prim, exts.some(g => g.id === 'ext')) : [];
  const need = catNeed(s.me.base, withOf(profile)); // 샘물 이수구분별 졸업기준(가져오지 않았으면 빈 값)
  const cards: Card[] = [
    ...prims.map(r => ({ key: r.id, title: r.label ?? r.id, rs: [{ r, program: primary!.id }],
      basis: basis(look.rules.get(r), r, univ), now: breakdown(r, a.items, es, catsOf(look.rules.get(r), univ), need) })),
    ...exts.filter(g => g.id !== 'ext').flatMap(g => { const res = a.programs.find(x => x.id === g.id)?.result; return res ? [{ key: g.id,
      title: g.role === 'micro' ? roleText(univ, g) : `${progName(univ, g)} · ${roleText(univ, g)}`, rs: [{ r: top(res), program: g.id }], now: breakdown(top(res), a.items, es) }] : []; }),
  ];
  const report = (program: string) => (rule: string) => {
    const x = reportHref({ univ: univ.id, program, year: s.me.year, rule });
    if (x.href) window.open(x.href, '_blank', 'noopener');
    else navigator.clipboard?.writeText(`${x.title}\n${x.body}`).then(() => toast('신고 내용을 복사했어요. 문의 채널에 붙여 넣어 주세요.'), () => toast(x.title));
  };
  // 샘물 학점 대조는 샘물 기준(학점 계산기)에서만 한다. 엔진 경고(표에 없는 이수구분 등)는 개발용이라 화면에 쓰지 않는다(ADR 0018, 이슈 #89)
  const warns = calc && s.me.cmp ? cmpDiff(a.items, es, s.me.cmp) : [];
  if (a.warnings.length) console.warn('audit', a.warnings);
  // 상태별 4분할(ADR 0049): 부족 → 수강 중 충족 가정 → 입력 필요 → 충족. 부족은 남은 학점이 많은 순으로 먼저(ADR 0015)
  const gap = (c: Card) => { const r = c.rs[0].r; return r.kind === 'credits' ? r.need - r.have : -1; };
  const groups: [string, Card[], Tone, boolean][] = [
    ['부족', cards.filter(c => bucketOf(c.rs[0].r) === 'bad').sort((p, q) => gap(q) - gap(p)), 'bad', true],
    ['수강 중 · 충족 가정', cards.filter(c => bucketOf(c.rs[0].r) === 'pending'), 'brand', false],
    ['입력 필요', cards.filter(c => bucketOf(c.rs[0].r) === 'null'), 'warn', true],
    ['충족', cards.filter(c => bucketOf(c.rs[0].r) === 'ok'), 'ok', true],
  ];
  const pendingN = groups[1][1].length;
  // 보이는 순서는 사용자가 고른다: 영역별(기본, 학교 요건 순서) 또는 부족한 순(docs/decisions/0043)
  const [by, setBy] = useState(readSort);
  const shown: [string, Card[]][] = by === 'status' ? groups.map(([l, cs]) => [l, cs])
    : AREAS.map((l, i) => [l, cards.filter(c => areaOf(c, primary?.id, look.rules, univ) === i)]);
  const head = (cs: Card[]) => (by === 'status' ? cs.length : areaHeadText(cs.map(c => c.rs[0].r)));
  const row = (c: Card) => { const r = c.rs[0].r, ck = r.kind === 'check' ? checkOf(r) : undefined;
    return <ResultCard key={c.key} c={c} input={ck && <CheckInput c={ck} me={s.me} set={setMe} bare />}
      body={r.kind === 'check' ? <CheckHelp rule={look.rules.get(r)} gpa={isGpa(look.rules.get(r), univ) ? a.gpa : undefined} /> : <Detail c={c} x={look} report={report} recs={recsFor(c, plan, s.swaps ?? {})} />} />; };
  return <div className="flex flex-col gap-8">
    <Box className="p-7 max-sm:p-5">
      {total ? <div className="flex flex-col items-center gap-6 sm:flex-row sm:gap-8">
        <CreditDonut done={total.done} have={total.have} need={total.need} pct={pct} />
        <div className="flex w-full min-w-0 flex-1 flex-col gap-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div><span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-muted-foreground">졸업까지
                {!calc && <Pill tone="brand" className="h-[22px] px-2 text-[11.5px]">가상 미리보기</Pill>}</span>
              <div className="text-[32px] leading-tight font-extrabold tracking-[-0.035em] text-brand"><Count value={+Math.max(0, total.need - total.have).toFixed(1)} /><small className="ml-1 text-[17px] font-semibold tracking-normal text-foreground">학점 남음</small></div></div>
            <span className="text-sm font-semibold text-muted-foreground tabular-nums">기준 {total.need}학점</span>
          </div>
          {pendingN > 0 && <p className="-mt-2 text-xs text-muted-foreground">수강 중·이수 예정 과목을 이수한다고 가정한 결과예요. 성적이 달라지면 함께 바뀌어요.</p>}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-2 pt-4">
            <span className="flex flex-wrap gap-2">{groups.filter(([, cs, , always]) => always || cs.length > 0).map(([l, cs, t]) => <Pill key={l} tone={t} className="h-[30px] px-3 text-sm">{l} <b className="font-extrabold">{cs.length}</b></Pill>)}</span>
            {calc && groups[0][1].length > 0 && <Button asChild size="lg" className="shadow-cta max-sm:w-full"><a href="#/plan">학점 플래너에서 채우기</a></Button>}</div>
        </div>
      </div> : <div className="flex flex-col gap-2.5 text-sm">
        <p className="text-base font-bold text-foreground">{s.me.year}학번 {univ.programs[s.me.program]?.name ?? ''} 졸업요건 기준이 아직 없어요.</p>
        <p className="text-muted-foreground">상명대 천안캠퍼스 2022~2026학번 교육과정을 지원해요. 정확한 졸업 사정은 샘물과 학과 사무실에서 확인해 주세요.</p>
        <div><Button variant="outline" size="sm" onClick={() => report(s.me.program)('unsupported')}>학과·학번 추가 요청하기</Button></div>
      </div>}
      {warns.length > 0 && <Fold className="mt-4" title={`샘물과 다른 학점 ${warns.length}개`}><ul className="list-disc pl-5 text-sm text-warn">{warns.map(w => <li key={w}>{w}</li>)}</ul></Fold>}
    </Box>
    {cards.length > 0 && <div className="-mb-5 flex justify-end"><NativeSelect size="sm" className="w-auto" aria-label="정렬" value={by}
      onChange={e => { const v = e.target.value as 'area' | 'status'; setBy(v); try { localStorage.setItem(SORT_KEY, v); } catch { /* 저장 못 해도 이번 화면엔 반영 */ } }}>
      <option value="area">영역별</option><option value="status">부족한 순</option></NativeSelect></div>}
    {shown.map(([l, cs]) => cs.length > 0 && <section key={l}><GroupHead n={head(cs)}>{l}</GroupHead><div className="grid grid-cols-1 gap-2.5">{cs.map(row)}</div></section>)}
    {!!tracks.length && <section><GroupHead n="SM-CDR · 선택">진로 트랙 인증</GroupHead>
      {(() => { const mine = tracks.filter(g => s.me.tracks.includes(g.id)), list = mine.length ? mine : tracks;
        const tc: Card = { key: 'tracks', title: '진로 트랙 인증(SM-CDR)', rs: list.map(g => ({ r: g.result, program: g.id, title: univ.programs[g.id]?.name })) };
        const gs = checks.groups.filter(g => tc.rs.some(x => x.program === g.id));
        return <FoldCard head={<><b className="[grid-area:t] text-base font-bold">트랙 고르기·인증 항목</b>
          <span className="[grid-area:s] justify-self-end"><Pill>{mine.length ? `고른 트랙 ${mine.length}개` : '고른 트랙 없음'}</Pill></span></>} label="진로 트랙 인증(SM-CDR) 펼치기">
          <p className="mb-3 text-sm text-muted-foreground">인증받을 트랙을 골라 주세요.</p>
          <div className="mb-4 flex flex-wrap gap-1.5">{tracks.map(g => { const on = s.me.tracks.includes(g.id);
            return <PillToggle key={g.id} on={on} set={() => setMe({ tracks: on ? s.me.tracks.filter(x => x !== g.id) : [...s.me.tracks, g.id] })}>{univ.programs[g.id]?.name ?? g.id}</PillToggle>; })}</div>
          <h3 className="mb-2 text-[15px] font-bold">{mine.length ? '고른 트랙' : '전체 트랙'}</h3>
          <Detail c={tc} x={look} report={report} recs={recsFor(tc, plan, s.swaps ?? {})}
            extra={gs.length > 0 && <Fold title="인증 항목 입력"><div className="flex flex-col gap-4">{gs.map(g => <div key={g.id}><b className="mb-2 block text-sm">{g.name}</b><div className="grid gap-4">{g.checks.map(checks.input)}</div></div>)}</div></Fold>} />
        </FoldCard>; })()}
    </section>}
  </div>;
}

const top = (r: Result): Result => !r.label && r.children?.length === 1 ? top(r.children[0]) : r; // 이름 없는 세트 껍데기는 벗긴다

// 이 카드 요건을 채우는 학점 플래너 추천(바꾸기 반영). null = 아직 계산 중
function recsFor(c: Card, plan: PlanMsg | null, swaps: Record<string, string>) {
  if (!plan?.plan) return plan?.error ? [] : null;
  const ids = new Set(c.rs.flatMap(x => [...subIds(x.program, x.r)]));
  return applySwaps(plan.plan, swaps).filter(r => (r.orig.keys ?? []).some(k => ids.has(k)));
}

// 접는 카드: 머리(제목·값·막대·상태) + 펼친 본문. 열면 테두리와 그림자가 진해진다. 휴대폰은 제목·상태 한 줄, 값·막대 아래 줄
function FoldCard({ head, label, tone, children }: { head: ReactNode; label: string; tone?: Tone; children: ReactNode }) {
  return <Collapsible className={cn('group/rc rounded-2xl border border-line bg-white shadow-card transition-[border-color,box-shadow] hover:border-slate-300 data-[state=open]:border-brand/30 data-[state=open]:shadow-lift',
    tone === 'bad' && 'border-l-4 border-l-bad', tone === 'ok' && 'border-l-4 border-l-ok')}>
    <CollapsibleTrigger aria-label={label} className="grid w-full grid-cols-[minmax(0,1fr)_auto_16px] items-center gap-x-3 gap-y-2.5 p-5 text-left [grid-template-areas:'t_s_c'_'v_b_b'] lg:grid-cols-[minmax(0,1fr)_132px_110px_112px_16px] lg:gap-x-4 lg:[grid-template-areas:'t_v_b_s_c'] max-sm:px-4.5 max-sm:py-4">
      {head}<Caret className="[grid-area:c] group-data-[state=open]/rc:rotate-90" /></CollapsibleTrigger>
    <CollapsibleContent className="mx-5 border-t border-line-2 pt-4 pb-5 max-sm:mx-4.5">{children}</CollapsibleContent>
  </Collapsible>;
}

// 요건 한 장. 닫힌 채로 시작하고, 펼치면 인정 기준과 입력 칸(평점·인증)이나 요건 트리·들어간 과목·채울 추천 과목이 나온다
function ResultCard({ c, input, body }: { c: Card; input?: ReactNode; body?: ReactNode }) {
  const r = c.rs[0].r, [cls, txt] = status(r), pct = r.need > 0 ? Math.min(100, (r.have / r.need) * 100) : 100;
  const v = r.kind === 'check' ? (r.ok === null ? '미입력' : r.need === 1 ? (r.ok ? '인증 완료' : '미인증') : Number.isInteger(r.have) ? String(r.have) : gpaText(r.have))
    : <>{+r.have.toFixed(1)}<small className="text-[13px] font-medium text-muted-foreground"> / {r.need}{r.kind === 'all' ? '' : unitOf(r)}</small></>;
  return <FoldCard label={`${c.title} 펼치기`} head={<>
    <b className="[grid-area:t] text-base font-bold tracking-tight">{c.title}</b>
    <span className="[grid-area:v] text-[17px] font-extrabold tabular-nums">{v}</span>
    {r.kind !== 'check' ? <Progress value={pct} className="[grid-area:b] h-1.5 self-center" /> : <span className="[grid-area:b]" />}
    <span className="[grid-area:s] justify-self-end">{r.kind === 'check' && r.ok === null ? <Pill tone="warn">펼쳐서 입력</Pill> : <Pill tone={toneOf(cls)}>{txt}</Pill>}</span></>}>
    {c.basis && <p className="mb-3 text-sm text-muted-foreground">{c.basis}</p>}{c.now && <GotLine g={c.now} />}
    {input && <div className="mb-4">{input}</div>}{body}
  </FoldCard>;
}

function Detail({ c, x, report, extra, recs }: { c: Card; x: Look; report: (program: string) => (rule: string) => void; extra?: ReactNode; recs?: { term: string; code: string; name: string; cr: number }[] | null }) {
  const used = [...new Set(c.rs.flatMap(y => [...usedIn(y.r)]))].map(i => x.items[i]).filter(Boolean).sort((p, q) => termOrd(p.term) - termOrd(q.term));
  const lacking = c.rs.filter(y => y.r.ok === false);
  // 행에 이미 이름·값·상태가 있으니 요건 자신은 다시 그리지 않는다. 트랙처럼 여럿이면 트랙마다 한 줄
  const one = c.rs.length === 1 ? c.rs[0] : null, f = one && !one.r.children?.length ? (() => { const rule = x.rules.get(one.r); return rule && ofOf(rule, x.univ); })() : undefined;
  const tree = 'mb-3 rounded-xl border border-line px-3 py-1';
  return <>
    {!one ? <div className={tree}>{c.rs.map(y => <Node key={y.program + y.r.id} r={y.r} title={y.title} x={x} />)}</div>
      : one.r.children?.length ? <div className={tree}>{kidsOf(one.r).map(k => <Node key={k.id} r={k} x={x} />)}</div> : null}
    <Fold title={`들어간 과목 ${used.length}개`}>
      {!used.length ? <p className="text-sm text-muted-foreground">아직 이 요건에 들어간 과목이 없어요.</p> :
        <DataTable head={['학기', '학수번호', '과목명', '이수구분', '학점', '성적', '상태']}>
          {used.map(it => <tr key={it.i}><td>{termLabel(it.term)}</td><td>{it.code ?? '—'}</td><td className="!text-left">{it.name}</td><td>{x.es[it.i]?.category ?? it.cat ?? '—'}</td><td>{it.cr}</td><td>{x.es[it.i]?.grade ?? '—'}</td>
            <td>{it.planned ? <Pill tone="warn">수강 중·이수 예정</Pill> : <Pill tone="ok">이수</Pill>}</td></tr>)}
        </DataTable>}
    </Fold>
    {f && Object.keys(f).length > 0 && <Fold title="아직 안 들은 과목"><Related r={one!.r} f={f} x={x} /></Fold>}
    {extra}
    {lacking.length > 0 && <Fold title={`추천 과목${recs ? ` ${recs.length}개` : ''}`}>
      {recs == null ? <p className="text-sm text-muted-foreground">추천을 계산하는 중…</p>
        : !recs.length ? <p className="text-sm text-muted-foreground">남은 학기에 이 요건을 채울 과목이 없어요.</p>
        : <><div className="flex flex-wrap gap-1.5">{recs.map(r => <span key={r.term + r.code} className="inline-flex items-baseline gap-1.5 rounded-lg border border-line bg-slate-50 px-2.5 py-1.5 text-sm"><b className="text-[13px] font-semibold text-brand">{termLabel(r.term)}</b>{r.name} · {r.cr}</span>)}</div>
          <Button asChild variant="link" className="mt-2 h-auto px-0"><a href="#/plan">학점 플래너에서 담기·바꾸기</a></Button></>}
    </Fold>}
    {one && <Button variant="link" className="mt-1 h-auto px-0 text-[13px] font-medium text-muted-foreground" onClick={() => report(one.program)(one.r.id)}>학교 안내와 다르면 알려 주세요</Button>}
  </>;
}
