// 학점 플래너: 학점 추천(학기별 추천·바꾸기·담기·재수강 포함), 재수강 관리(retake.tsx), 전공제도 계획(major.tsx). 조건을 바꾸면 바로 저장하고 다시 계산한다(확인 버튼 없음, 이슈 #42)
import { useEffect, useMemo, useState } from 'react';
import { Check, RefreshCw, RotateCcw } from 'lucide-react';
import type { PlanOpts } from '../engine/plan.ts';
import { gpaBaseline } from '../engine/retake.ts';
import type { Result, Univ } from '../engine/types.ts';
import { tracksOf } from './data.ts';
import { termOrd, termLabel, gpaText, OWN, modeOf, progName, semNo, type Early as EarlyState, type PageProps, type Retake as RtState, type State } from './state.ts';
import { RetakeBox, gradesOf } from './retake.tsx';
import { EarlyBox, defaultEarly, earlyLabel } from './early.tsx';
import { runPlan, applySwaps, applyRetakeSwaps, safeSwapAlts, takeCategory, type PlanMsg } from './run.ts';
import { Reqs } from './reqs.tsx';
import { reasonTags } from './status.ts';
import { useWhatIf, wiOf, WhatIfFields, WhatIfBox, OwnBox, CompareBox, Opt, Kinds } from './major.tsx';
import { Page, Loading, Empty, Switch, Swipe, Box, Cat, CR, Pill, TermCard, stripe, cn } from './ui.tsx';
import { TermSelect } from './record.tsx';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Progress } from '@/components/ui/progress';

const upText = (v: number) => (v < 0 ? '−' : '+') + gpaText(Math.abs(v));

// 학점 추천 조건(계절학기·재수강·조기졸업·SM-CDR 트랙·전공제도). 초과 신청은 학기 카드마다 켠다. 바꾸면 바로 반영된다
function RecSettings({ s, univ, dispatch, expect, onMore, onEarly }: PageProps & { univ: Univ; expect?: number; onMore: () => void; onEarly: () => void }) {
  const tracks = tracksOf(univ, s.me.program), wi = s.whatif ?? { ext: s.me.ext, mds: [] };
  const opt = (v: Partial<Pick<State, 'season' | 'whatif' | 'retake' | 'early'>>) => dispatch({ t: 'opt', v });
  const rt: RtState = s.retake ?? { on: false };
  const setRt = (v: Partial<RtState>) => opt({ retake: { ...rt, ...v } });
  const ep = univ.policy.early;
  const er: EarlyState = s.early ?? defaultEarly(univ);
  const setEr = (v: Partial<EarlyState>) => opt({ early: { ...er, ...v } });
  const top = univ.policy.retake.maxGrade, all = rt.grade ?? top, scale = univ.policy.gpa?.scale ?? {}, grades = gradesOf(univ);
  const max = Math.max(0, ...Object.values(scale));
  const gpaIn = (v: string) => { const n = parseFloat(v); return v.trim() === '' || !(n >= 0 && n <= max) ? undefined : n; };
  const tg = 'inline-flex items-center gap-2.5 text-[15px]';
  return <Box className="py-1 max-sm:py-1">
    <Opt label="학기"><div className="flex flex-wrap gap-x-7 gap-y-2.5 pt-1">
      <label className={tg}><Switch on={s.season} set={v => opt({ season: v })} label="계절학기 포함" />계절학기 포함</label>
    </div></Opt>
    <Opt label="재수강">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-1">
        <label className={tg}><Switch on={rt.on} set={v => setRt({ on: v })} label="재수강 포함" />재수강 포함</label>
        <Button type="button" variant="link" className="h-auto px-0 text-[13px]" onClick={onMore}>과목별 설정·학점포기 →</Button>
      </div>
      {rt.on && <div className="mt-1 flex flex-wrap items-end gap-x-5 gap-y-3 rounded-xl bg-slate-50/90 px-3.5 py-3">
        <label className="grid gap-1 text-[13px] text-muted-foreground">재수강 성적
          <NativeSelect size="sm" className="w-auto" aria-label="재수강 성적 일괄" value={all} onChange={e => setRt({ grade: e.target.value })}>
            {grades.map(g => <option key={g} value={g}>{g} ({scale[g].toFixed(1)})</option>)}</NativeSelect></label>
        <label className="grid gap-1 text-[13px] text-muted-foreground">목표 평점
          <Input className="h-9 w-24 bg-white" type="number" inputMode="decimal" step="0.01" min="0" max={max} placeholder="선택" defaultValue={rt.target ?? ''} onChange={e => setRt({ target: gpaIn(e.target.value) })} /></label>
        <label className="grid gap-1 text-[13px] text-muted-foreground">앞으로 예상 평균
          <Input className="h-9 w-24 bg-white" type="number" inputMode="decimal" step="0.01" min="0" max={max} placeholder={expect != null ? gpaText(expect) : ''} defaultValue={rt.expect ?? ''} onChange={e => setRt({ expect: gpaIn(e.target.value) })} /></label>
      </div>}
    </Opt>
    {ep && <Opt label="조기졸업">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-1">
        <label className={tg}><Switch on={er.on} set={v => setEr({ on: v })} label="조기졸업·학석사연계 반영" />조기졸업·학석사연계 반영</label>
        <Button type="button" variant="link" className="h-auto px-0 text-[13px]" onClick={onEarly}>자격 진단·준비 방법 →</Button>
      </div>
      {er.on && <div className="mt-1 flex flex-wrap items-end gap-x-5 gap-y-3 rounded-xl bg-slate-50/90 px-3.5 py-3">
        <label className="grid gap-1 text-[13px] text-muted-foreground">제도
          <NativeSelect size="sm" className="w-auto" aria-label="조기졸업 제도" value={er.kind} onChange={e => setEr({ kind: e.target.value as EarlyState['kind'] })}>
            <option value="bsms">학·석사연계 (평점 {ep.bsms.earlyGpaMin.toFixed(1)})</option>
            <option value="general">일반 조기졸업 (평점 {ep.general.gpaMin.toFixed(1)})</option>
          </NativeSelect></label>
        <label className="grid gap-1 text-[13px] text-muted-foreground">목표 학기
          <NativeSelect size="sm" className="w-auto" aria-label="목표 졸업 학기" value={String(er.sem)} onChange={e => setEr({ sem: +e.target.value })}>
            {ep.sems.map(sem => <option key={sem} value={sem}>{sem}학기 졸업</option>)}
          </NativeSelect></label>
      </div>}
    </Opt>}
    {!!tracks.length && <Opt label="SM-CDR 트랙"><Kinds label="SM-CDR 트랙" items={tracks.map(t => [t.id, t.name])} on={id => s.me.tracks.includes(id)}
      set={id => dispatch({ t: 'me', v: { tracks: s.me.tracks.includes(id) ? s.me.tracks.filter(x => x !== id) : [...s.me.tracks, id] } })} /></Opt>}
    <WhatIfFields s={s} univ={univ} d={wi} set={v => opt({ whatif: wiOf({ ...wi, ...v }, s.me) })} />
  </Box>;
}

export function PlanPage(props: PageProps) {
  const { s, dispatch, univ, ctx, profile, a: a0, toast } = props;
  // 전공제도 계획을 반영했으면 추천·졸업요건을 그 사본으로 계산한다
  const w = useWhatIf(props, s.whatif), pf = w?.profile ?? profile, es = w?.es ?? s.es, cx = w?.ctx ?? ctx, a = w?.a ?? a0;
  const [res, setRes] = useState<PlanMsg | null>(null), [busy, setBusy] = useState(false);
  const [openKey, setOpenKey] = useState(''), [sub, setSub] = useState<'rec' | 'retake' | 'early' | 'whatif'>('rec');
  const er = s.early ?? (univ ? defaultEarly(univ) : { on: false, kind: 'bsms' as const, sem: 7 });
  const targetSem = (sub === 'early' || s.early?.on) && univ?.policy.early ? er.sem : undefined;
  const opts: PlanOpts = { season: s.season, overload: s.overload, tracks: s.me.tracks, ...(targetSem ? { targetSem } : {}) };
  // 재수강은 '재수강 관리'를 열었거나 학기 계획에 넣기를 켰을 때 계산한다
  const rt = s.retake;
  const retake = sub === 'retake' || rt?.on ? { target: rt?.target, expect: rt?.expect, grade: rt?.grade, grades: rt?.grades, sem: semNo(s.me), abandon: rt?.abandon } : undefined;
  const ready = !!(univ && ctx && profile && ctx.univ === univ && s.es.length && (!s.whatif || w));
  useEffect(() => {
    if (!ready) return; let off = false;
    const t = setTimeout(() => { setBusy(true);
      runPlan({ profile: pf!, enrollments: es, ctx: cx!, opts, retake }).then(r => { if (!off) { setRes(r); setBusy(false); } }); }, 250);
    return () => { off = true; clearTimeout(t); };
  }, [ready, pf, es, cx, s.season, JSON.stringify(s.overload), s.me.tracks.join(), targetSem, JSON.stringify(retake)]); // eslint-disable-line
  const labels = useMemo(() => {
    const m = new Map<string, string>([['min', '학기 최소학점'], ['repair', '보완']]);
    const walk = (progId: string, prefix: string | undefined, r: Result) => {
      const name = r.label ? (prefix ? `${prefix} ${r.label}` : r.label) : undefined;
      if (name) {
        m.set(`${progId}.${r.id}`, name);
        if (!m.has(r.id)) m.set(r.id, r.label!);
      }
      r.children?.forEach(c => walk(progId, prefix, c));
    };
    if (!a || !univ) return m;
    a.programs.forEach(g => {
      const prefix = g.role === 'primary' || g.role === 'micro' ? undefined
        : g.role === 'track' ? (univ.programs[g.id]?.name ?? '트랙')
        : (univ.programs[g.id]?.name ?? (g.role === 'minor' ? '부전공' : '다전공'));
      walk(g.id, prefix, g.result);
    });
    return m;
  }, [a, univ]);
  // 과목마다 이수구분만 보인다. 추천이 정한 이수구분(다전공 과목은 그 종류의 이수구분), 없으면 카탈로그 최신 판 값
  const catOf = useMemo(() => { const m = new Map<string, string>();
    for (const c of Object.values(cx?.catalogs ?? {})) for (const ed of Object.keys(c.editions).sort()) for (const r of c.editions[ed]) m.set(r.c, r.t);
    return (code: string) => m.get(code) || ''; }, [cx]);
  const P = res?.plan;
  // 학기 카드의 재수강 과목(재수강 포함을 켰을 때만, 풀이기가 없으면 결과가 오지 않아 숨겨진다)과 학기별 초과 신청(예전 저장값 true는 바로 다음 학기만)
  const R = s.retake?.on ? res?.retake : undefined, ov = univ?.policy.overload;
  const retakeSwaps = rt?.swaps;
  const RR = useMemo(() => (R ? applyRetakeSwaps(R, retakeSwaps ?? {}) : undefined), [R, retakeSwaps]);
  const usedRetake = useMemo(() => new Set(RR?.rows.map(x => x.code) ?? []), [RR]);
  const retakeSwapN = RR ? RR.rows.filter(x => x.swapped).length : 0;
  const setRetakeSwap = (k: string, code: string | null) => {
    const { [k]: _, ...rest } = retakeSwaps ?? {};
    dispatch({ t: 'opt', v: { retake: { ...(rt ?? { on: true }), swaps: code ? { ...rest, [k]: code } : rest } } });
  };
  // 재수강을 껐을 때도 상단 요약에 예상 평점을 보여 준다. 엔진 재수강 계산과 같은 기준(gpaBaseline: 담은 재수강의 새 시도는 분모에서 빼고 목표 성적 이득을 더함)이라
  // 재수강을 켜고 고른 과목이 없을 때의 값(sets.base)과 같다
  const baseGpa = useMemo(() => {
    if (!a || !P || !univ) return undefined;
    return gpaBaseline(a, es, univ.policy, P.rows, { expect: rt?.expect, grade: rt?.grade, grades: rt?.grades })?.base;
  }, [a, P, es, univ, rt?.expect, rt?.grade, JSON.stringify(rt?.grades)]); // eslint-disable-line
  const overOn = (t: string) => (Array.isArray(s.overload) ? s.overload.includes(t) : s.overload && t === P?.fut[0]);
  const setOver = (t: string, v: boolean) => { const cur = (P?.fut ?? []).filter(overOn); dispatch({ t: 'opt', v: { overload: v ? [...cur, t] : cur.filter(x => x !== t) } }); };
  // 추천을 반영한 뒤의 요건 칸(요약 막대의 기준 학점)
  const after = (program: string, id: string) => { const f = (r: Result): Result | undefined => r.id === id ? r : r.children?.map(f).find(Boolean);
    const g = P?.after.programs.find(x => x.id === program); return g && f(g.result); };
  const terms = P ? [...P.fut, ...P.sea].sort((x, y) => termOrd(x) - termOrd(y)) : [];
  const fixed = (t: string) => (a ? a.items.filter(it => !it.out && it.term === t) : []);
  // 담은 과목이 재수강인가(같은 과목의 예전 기록이 재수강으로 빠졌다)
  const isRe = (it: { term?: string; ids: Set<string> }) => !!a?.items.some(o => o.out === 'retake' && termOrd(o.term) < termOrd(it.term) && [...o.ids].some(c => it.ids.has(c)));
  // 바꾸기: 고른 대체 과목을 추천 행에 덮어쓴다(후보는 엔진이 같은 요건을 채우는 과목만 준다). 지금 계획에 없는 바꾸기는 무시한다
  const swaps = s.swaps ?? {};
  const shown = P ? applySwaps(P, swaps) : [];
  const usedCodes = new Set(shown.map(r => r.code));
  const swapN = shown.filter(r => r.swapped).length;
  const totalSwapN = swapN + retakeSwapN;
  const setSwap = (k: string, code: string | null) => { const { [k]: _, ...rest } = swaps; dispatch({ t: 'opt', v: { swaps: code ? { ...rest, [k]: code } : rest } }); };
  const resetSwaps = () => dispatch({ t: 'opt', v: { swaps: {}, ...(rt?.swaps ? { retake: { ...rt, swaps: {} } } : {}) } });
  // 담기: 추천 과목을 수강 기록에 이수 예정으로 넣는다(이수 현황에 보이고, 다음 계산부터 넣어 둔 과목이 된다)
  // 담을 때 추천이 정한 이수구분을 함께 넣는다(takeCategory: 카탈로그 기본값과 다를 때만, 전공제도 계획 중에는 넣지 않음)
  const take = (r: { code: string; name: string; term: string; cat?: string }) => {
    const category = takeCategory(r.cat, catOf(r.code), !!s.whatif);
    dispatch({ t: 'add', es: [{ code: r.code, term: r.term, planned: true, ...(category ? { category } : {}) }] }); setOpenKey(''); toast(`'${r.name}' 담았어요.`);
  };
  // 빼기: 담은 과목을 수강 기록에서 지운다
  const drop = (it: { i: number; name: string }) => { dispatch({ t: 'del', i: it.i }); setOpenKey(''); toast(`'${it.name}' 뺐어요.`); };
  if (!s.es.length) return <Page title="학점 플래너" narrow><Empty /></Page>;
  const SUB = [
    ['rec', '학점 추천'],
    ['retake', '재수강 관리'],
    ...(univ?.policy.early ? [['early', '조기졸업·연계'] as const] : []),
    ['whatif', '전공제도 계획'],
  ] as const;
  const own = [...s.me.ext, ...(s.whatif?.ext ?? [])].some(g => g.id === OWN) || !!s.me.own?.length;
  // 지금 계산 중인 전공제도 한 줄(예: 심화전공 / 다전공 · 경영공학과)
  const now = pf && univ ? [modeOf(pf, s.me), ...pf.programs.filter(g => g.role === 'second' || g.role === 'minor').map(g => progName(univ, g))].join(' · ') : undefined;
  const stale = busy ? 'opacity-55' : '';
  return <Page title="학점 플래너" sub={now}><div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-[200px_minmax(0,1fr)] md:items-start md:gap-8">
    {/* 세 메뉴: 넓은 화면은 왼쪽 세로, 휴대폰은 위 가로 */}
    <nav className="flex gap-1.5 overflow-x-auto md:sticky md:top-[calc(var(--nav)+16px)] md:flex-col" aria-label="학점 플래너 메뉴">{SUB.map(([k, l]) =>
      <button key={k} aria-current={k === sub ? 'page' : undefined} onClick={() => setSub(k)}
        className="h-11 shrink-0 rounded-xl px-4 text-left text-base text-foreground transition hover:bg-white aria-[current=page]:bg-brand-50 aria-[current=page]:font-bold aria-[current=page]:text-brand">{l}</button>)}</nav>
    <div className="flex min-w-0 flex-col gap-4">
    {s.whatif && <div role="status" className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-brand/25 bg-brand-50/75 px-4 py-3 text-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Pill tone="brand" className="h-[22px] px-2 text-[11.5px]">가상 미리보기</Pill>
        <span className="font-semibold text-foreground">{now}</span>
        <span className="text-xs text-muted-foreground">내 실제 학적은 바뀌지 않아요.</span>
      </div>
      <Button type="button" variant="outline" size="sm" className="h-8 bg-white text-xs" onClick={() => { dispatch({ t: 'opt', v: { whatif: undefined } }); toast('내 전공제도로 되돌렸어요.'); }}>
        <RotateCcw className="size-3" />내 전공제도로 되돌리기
      </Button>
    </div>}
    {sub === 'whatif' ? <>
      {univ && <WhatIfBox {...props} univ={univ} moved={w && a0 ? Object.entries(w.moved).map(([i, c]) => `${a0.items[+i]?.name}: ${a0.items[+i]?.cat || '—'} → ${c}`) : []} />}
      {own && univ && <OwnBox {...props} univ={univ} />}
      {!ready || !a || !pf || !cx ? <Loading /> : <Reqs props={props} a={a} profile={pf} ctx={cx} es={es} plan={res} />}
      {univ && <CompareBox {...props} univ={univ} />}
    </> : sub === 'retake' ? (!univ || !ready ? <Loading /> :
      <RetakeBox s={s} dispatch={dispatch} toast={toast} univ={univ} R={res?.retake} busy={busy} failed={!!res && (!!res.error || res.solver === false)} expect={res?.retake?.expect} />)
    : sub === 'early' ? (!univ || !ready || !pf || !a ? <Loading /> :
      <EarlyBox s={s} dispatch={dispatch} univ={univ} profile={pf} es={es} a={a} plan={P} busy={busy} />) : <>
    {univ && <RecSettings {...props} univ={univ} expect={res?.retake?.expect} onMore={() => setSub('retake')} onEarly={() => setSub('early')} />}
    {!ready ? <Loading /> : res?.error ? <Box className="border-l-4 border-l-bad">추천을 계산하지 못했어요. 새로고침해 주세요.</Box> : !P ? <Loading /> : <>
      {/* 요약: 더 들을 학점 + 수강 여력 미니 도넛 + 핵심 KPI(남은 학기·최대 수강 가능·여유 학점·예상 평점), 아래는 부족 요건 막대 */}
      <Box className={cn('grid min-w-0 gap-4 p-5 transition-opacity max-sm:p-4', stale)}>
        {(() => {
          const slack = +(P.capacity - P.lb).toFixed(1), over = slack < 0;
          const capPct = P.capacity > 0 ? Math.min(100, Math.round((P.lb / P.capacity) * 100)) : (P.lb > 0 ? 100 : 0);
          const r = 38, c = 2 * Math.PI * r, arc = (capPct / 100) * c;
          const gpaVal = RR ? RR.final : baseGpa;
          const gpaDelta = R && RR ? RR.final - R.sets.base : 0;
          const retakeN = RR ? RR.rows.length + R!.held.length : 0;
          // 계산기(총학점 차이)와 플래너(전공·교양 필수 반영 하한 lb)가 다를 때 이유를 한 줄 안내한다
          const totalReq = a?.programs.find(g => g.role === 'primary')?.result.children?.find(x => x.id === 'total');
          const totalRem = totalReq ? +Math.max(0, totalReq.need - totalReq.have).toFixed(1) : undefined;
          const extraGap = totalRem != null && P.lb - totalRem >= 0.5 ? +(P.lb - totalRem).toFixed(1) : 0;
          return <div className="flex min-w-0 flex-col gap-4 rounded-xl bg-[linear-gradient(135deg,#0E207F_0%,#2A3FA8_100%)] px-6 py-5 text-white max-sm:px-4 max-sm:py-4">
            <div className="flex items-center justify-between gap-3">
              <div className="grid min-w-0 gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-white/80">{s.early?.on ? '조기졸업까지 더 들을 학점' : '졸업까지 더 들을 학점'}</span>
                  {s.early?.on && <span className="inline-flex h-[22px] items-center rounded-full bg-white/15 px-2.5 text-[11.5px] font-semibold text-white">{earlyLabel(er)}</span>}
                </div>
                <b className="text-[40px] leading-[1.08] font-extrabold tracking-[-0.04em] tabular-nums sm:text-[44px]">{P.lb}<small className="ml-1 text-lg font-bold tracking-tight">학점</small></b>
                {extraGap > 0 && <span className="text-xs text-white/80">총학점은 {totalRem}학점 남았지만, 전공·교양 필수 때문에 {extraGap}학점 더 필요해요</span>}
              </div>
              {P.capacity > 0 && <div className="relative size-[84px] shrink-0 sm:size-[96px]">
                <svg viewBox="0 0 96 96" width="96" height="96" className="block size-full overflow-visible" role="img" aria-label={`최대 수강 가능 학점 대비 ${capPct}% 사용`}>
                  <g transform="rotate(-90 48 48)">
                    <circle cx="48" cy="48" r={r} fill="none" stroke="rgba(255,255,255,0.2)" strokeWidth="10" />
                    {arc > 0 && <circle cx="48" cy="48" r={r} fill="none" stroke={over ? '#FCD34D' : '#FFFFFF'} strokeWidth="10" strokeLinecap="round"
                      strokeDasharray={`${arc} ${c}`} className="transition-[stroke-dasharray] duration-700 ease-soft" />}
                  </g>
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-base leading-tight font-extrabold tabular-nums sm:text-lg">{capPct}%</span>
                  <span className="text-[11px] text-white/80 sm:text-xs">{P.lb === 0 ? '충족' : over ? '초과' : '사용'}</span>
                </div>
              </div>}
            </div>
            <dl className="grid grid-cols-2 gap-x-5 gap-y-2.5 border-t border-white/15 pt-3.5 text-xs sm:flex sm:flex-wrap sm:gap-x-7">
              <div><dt className="text-white/75">남은 학기</dt><dd className="text-[15px] font-bold tabular-nums">{P.fut.length}학기{P.sea.length > 0 && <small className="ml-1 text-xs font-semibold text-white/80">(+계절 {P.sea.length})</small>}</dd></div>
              <div><dt className="text-white/75">최대 수강 가능</dt><dd className="text-[15px] font-bold tabular-nums">{P.capacity}학점</dd></div>
              <div><dt className="text-white/75">{over ? '모자란 학점' : '여유 학점'}</dt><dd className={cn('text-[15px] font-bold tabular-nums', over && 'text-[#FDE68A]')}>{Math.abs(slack)}학점</dd></div>
              {gpaVal != null && <div><dt className="text-white/75">예상 평점평균{retakeN > 0 ? ` · 재수강 ${retakeN}과목` : ''}</dt>
                <dd className="text-[15px] font-bold tabular-nums">{gpaText(gpaVal)}
                  {R && Math.abs(gpaDelta) >= 0.005 && <small className="ml-1.5 text-xs font-semibold text-[#C4B5FD]">{upText(gpaDelta)}</small>}</dd></div>}
            </dl>
          </div>;
        })()}
        {P.unmet.length ? <ul className="grid gap-3">{P.unmet.map(u => { const r = after(u.program, u.id), need = r?.need ?? 0, pct = need ? Math.max(0, Math.min(100, (need - u.gap) / need * 100)) : 0;
          return <li key={u.program + u.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1.5 text-[15px]"><span className="font-semibold">{u.label ?? labels.get(u.id) ?? u.id}</span>
            <span className="text-sm text-bad"><b className="font-extrabold tabular-nums">{+u.gap.toFixed(2)}</b>{r?.kind === 'credits' ? '학점' : r?.kind === 'courses' ? '과목' : ''} 부족</span>
            {need > 0 && <Progress value={pct} aria-hidden="true" className="col-span-2 h-2" />}</li>; })}</ul>
          : <p className="flex items-center gap-2 font-semibold text-ok"><Check className="size-4" />추천대로 들으면 졸업 요건을 모두 채울 수 있어요.</p>}
        {R && RR && R.target != null && (RR.met
          ? <p className="flex items-center gap-2 text-sm font-semibold text-ok"><Check className="size-4" />목표 평점 {gpaText(R.target)} 이상이 될 수 있어요.</p>
          : <p className="text-sm font-semibold text-bad">목표 평점 {gpaText(R.target)}까지는 어려워요. 평점을 가장 많이 올리는 과목으로 골랐어요.</p>)}
      </Box>
      {!terms.length ? <Box className="text-muted-foreground">남은 학기가 없어요. 마이페이지 → 정보 수정에서 현재 학기와 휴학 학기를 확인해 주세요.</Box> :
        <>{totalSwapN > 0 && <Button variant="link" className="h-auto self-start px-1 text-sm" onClick={resetSwaps}><RotateCcw className="size-3.5" />처음 추천으로 되돌리기({totalSwapN}개 바꿈)</Button>}
        <div className={cn('grid gap-4 transition-opacity md:grid-cols-2 md:gap-6', stale)}>{terms.map(t => { const rows = shown.filter(r => r.term === t), fx = fixed(t);
          const rr = RR?.rows.filter(x => x.term === t) ?? [], load = P.load[t] + rows.reduce((x, r) => x + r.cr - r.orig.cr, 0) + rr.reduce((x, r) => x + r.cr, 0), lim = P.lim[t];
          const retakeLoad = RR ? Object.fromEntries(terms.map(tm => [tm, RR.rows.filter(x => x.term === tm).reduce((s2, x) => s2 + x.cr, 0)])) : undefined;
          return <TermCard key={t}>
            <header className="grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-2.5 px-5 pt-[18px] pb-3.5 max-sm:px-4"><b className="text-[17px] font-extrabold">{termLabel(t)}</b>
              <span className="text-[13px] text-muted-foreground tabular-nums"><b className="text-[15px] font-bold text-brand">{load}</b> / {lim}학점{P.carry?.some(c => c.to === t) && ` (이월 ${P.carry.find(c => c.to === t)!.n} 포함)`}{P.warnCut?.term === t && ` (학사경고 −${P.warnCut.cut})`}</span>
              <Progress value={Math.min(100, lim ? load / lim * 100 : 0)} aria-hidden="true" className="col-span-2" />
              {ov && P.fut.includes(t) && <label className="col-span-2 inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground"><Switch on={overOn(t)} set={v => setOver(t, v)} label={`${termLabel(t)} 초과 신청`} />초과 신청
                {P.overBlocked === t
                  ? <span className="font-medium text-warn">· 직전 학기 기준({ov.prevMin}학점 이상·평점 {ov.gpaMin.toFixed(1)} 이상)에 못 미쳐 적용되지 않았어요</span>
                  : overOn(t) && <span>· 직전 학기 {ov.prevMin}학점 이상, 평점 {ov.gpaMin.toFixed(1)} 이상일 때만 가능해요</span>}</label>}</header>
            {/* 담은 과목: 밀거나 눌러서 빼기·학기 바꾸기(같은 화면에서). 이번 학기 수강 중 과목은 샘물 기록이라 고치지 않는다 */}
            {fx.map(it => { const k = 'f' + it.i, open = openKey === k;
              if (it.term === s.me.now) return <div className={cn(CR.row, 'grid grid-cols-[minmax(0,1fr)_auto] gap-1.5 bg-slate-50/70 text-muted-foreground')} key={k}><span className="[overflow-wrap:anywhere]">{it.name}</span><span className={CR.cr}>{it.cr}</span>
                <small className={CR.meta}><Check className="size-3.5 text-ok" strokeWidth={2.4} />수강 중</small></div>;
              return <Swipe key={k} label="빼기" tone="del" onAct={() => drop(it)}><div className={cn(CR.row, 'bg-slate-50/70', open && CR.open, stripe(univ, it.cat))}>
                <button className={CR.btn} aria-expanded={open} onClick={() => setOpenKey(open ? '' : k)}><span className="font-medium [overflow-wrap:anywhere]">{it.name}</span><span className={CR.cr}>{it.cr}</span>
                  <small className={CR.meta}>{it.cat && univ && <Cat u={univ} c={it.cat} />}{isRe(it) && <span className="inline-flex h-[22px] items-center rounded-full bg-retake-bg px-2 text-xs font-semibold text-retake">재수강</span>}<Check className="size-3.5 text-ok" strokeWidth={2.4} />담은 과목</small></button>
                {open && <div className={CR.alts} role="group" aria-label={`${it.name} 빼기·학기 바꾸기`}>
                  <TermSelect s={s} i={it.i} dispatch={dispatch} terms={terms} /><Button variant="outline" size="sm" onClick={() => drop(it)}>빼기</Button></div>}</div></Swipe>; })}
            {rows.map(r => { const open = openKey === r.k, fastAlts = (P.alts[r.k] ?? []).filter(x => !usedCodes.has(x.code) && x.cr <= lim - (load - r.cr));
              const alts = open && pf && cx ? safeSwapAlts(P, shown, r, { profile: pf, es, ctx: cx, tracks: s.me.tracks, retakeLoad }) : fastAlts;
              const can = fastAlts.length > 0 || r.swapped, cat = r.cat ?? catOf(r.code);
              const tags = reasonTags(r.orig.keys, r.orig.why, labels);
              return <Swipe key={r.k} label="담기" tone="add" onAct={() => take({ code: r.code, name: r.name, term: t, cat: r.cat })}><div className={cn(CR.row, open && CR.open, stripe(univ, cat), r.swapped && 'bg-warn-bg/50')}>
                <button className={CR.btn} aria-expanded={open} onClick={() => setOpenKey(open ? '' : r.k)}><span className={CR.name}>{r.name}{r.swapped && <span className="ml-1.5 text-xs font-semibold text-warn">바꾼 과목</span>}</span><span className={CR.cr}>{r.cr}</span>
                  <small className={CR.meta}>{cat && univ && <Cat u={univ} c={cat} />}{tags.shown.map(tag => <span key={tag} className="inline-flex h-[22px] max-w-[140px] items-center truncate rounded-md bg-slate-100 px-1.5 text-[11.5px] font-medium text-ink" title={`채우는 요건: ${tag}`}>{tag}</span>)}{tags.extra > 0 && <span className="text-[11.5px] font-medium text-muted-foreground">+{tags.extra}</span>}{can && <span className="inline-flex size-6 items-center justify-center rounded-lg bg-brand-50 text-brand" role="img" aria-label="다른 과목으로 바꿀 수 있음" title="다른 과목으로 바꿀 수 있어요"><RefreshCw className="size-3.5" /></span>}</small></button>
                {open && <div className={CR.alts} role="group" aria-label={`${r.orig.name} 담기·바꾸기`}>
                  <Button size="sm" onClick={() => take({ code: r.code, name: r.name, term: t, cat: r.cat })}>이수 예정으로 담기</Button>
                  {r.swapped && <Button variant="outline" size="sm" className="h-auto min-h-8 rounded-full py-1 whitespace-normal" onClick={() => setSwap(r.k, null)}><RotateCcw className="size-3" />{r.orig.name} · {r.orig.cr}</Button>}
                  {alts.map(x => <Button key={x.code} variant="outline" size="sm" className="h-auto min-h-8 rounded-full py-1 text-left font-medium whitespace-normal" onClick={() => { setSwap(r.k, x.code); setOpenKey(''); }}>{x.name} · {x.cr}</Button>)}
                  {!alts.length && fastAlts.length > 0 && <span className="text-xs text-muted-foreground">앞선 바꾸기로 요건 여유가 없어 지금은 바꿀 수 없어요.</span>}</div>}</div></Swipe>; })}
            {rr.map(x => { const k = `r${x.k}`, alts = (R?.alts?.[x.k] ?? []).filter(c => !usedRetake.has(c.code) && c.cr <= lim - (load - x.cr)), open = openKey === k, can = alts.length > 0 || x.swapped;
              return <Swipe key={k} label="담기" tone="add" onAct={() => take({ code: x.code, name: x.name, term: t, cat: x.cat })}><div className={cn(CR.row, open && CR.open, 'shadow-[inset_3px_0_0_var(--color-retake)]', x.swapped && 'bg-warn-bg/50')}>
              <button className={CR.btn} aria-expanded={open} onClick={() => setOpenKey(open ? '' : k)}><span className={CR.name}>{x.name}{x.swapped && <span className="ml-1.5 text-xs font-semibold text-warn">바꾼 과목</span>}</span><span className={CR.cr}>{x.cr}</span>
              <small className={CR.meta}><span className="inline-flex h-[22px] items-center rounded-full bg-retake-bg px-2 text-xs font-semibold text-retake">재수강</span>{x.grade} → {x.want}{can && <span className="inline-flex size-6 items-center justify-center rounded-lg bg-retake-bg text-retake" role="img" aria-label="다른 재수강 과목으로 바꿀 수 있음" title="다른 재수강 과목으로 바꿀 수 있어요"><RefreshCw className="size-3.5" /></span>}</small></button>
              {open && <div className={CR.alts} role="group" aria-label={`${x.orig.name} 담기·바꾸기`}>
                <Button size="sm" onClick={() => take({ code: x.code, name: x.name, term: t, cat: x.cat })}>이수 예정으로 담기</Button>
                {x.swapped && <Button variant="outline" size="sm" className="h-auto min-h-8 rounded-full py-1 whitespace-normal" onClick={() => { setRetakeSwap(x.k, null); setOpenKey(''); }}><RotateCcw className="size-3" />{x.orig.name} · {x.orig.cr}</Button>}
                {alts.map(c => <Button key={c.code} variant="outline" size="sm" className="h-auto min-h-8 rounded-full py-1 text-left font-medium whitespace-normal" onClick={() => { setRetakeSwap(x.k, c.code); setOpenKey(''); }}>{c.name} · {c.cr} · {c.grade}→{c.want} ({upText(c.up)})</Button>)}
              </div>}</div></Swipe>; })}
            {!rows.length && !fx.length && !rr.length && <div className="px-5 pb-4 text-sm text-muted-foreground">추천 과목 없음</div>}</TermCard>; })}</div></>}
    </>}
    </>}
    </div></div>
  </Page>;
}
