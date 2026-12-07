// 학점 플래너 > 재수강 관리(ADR 0048): 목표 성적(일괄·과목별), 예상 평점, 바로 재수강·대체 과목 묶음 비교, 과목별 효과, 학점포기.
// 계산은 engine/retake.ts. 대체 과목을 모르는 과목(ask)은 예전 학점으로 계산하지만 화면에는 그렇게 쓰지 않는다(ADR 0018)
import type { ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Retake, RetakeCand } from '../engine/retake.ts';
import type { Univ } from '../engine/types.ts';
import { gpaText, type PageProps, type State } from './state.ts';
import { Box, BoxTitle, DataTable, Loading, Pill, PillToggle, Switch, cn } from './ui.tsx';
import { Opt } from './major.tsx';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';

type Rt = NonNullable<State['retake']>;
const up = (v: number) => (v < 0 ? '−' : '+') + gpaText(Math.abs(v));
const per = (v: number, cr: number) => (cr > 0 ? (v < 0 ? '−' : '+') + (Math.floor(Math.abs(v / cr) * 1000 + 1e-9) / 1000).toFixed(3) : '—');
// 상태 태그: 얇은 테두리 + 옅은 바탕
const SET: Record<RetakeCand['set'], [string, string]> = {
  now: ['바로 재수강', 'border-ok/30 bg-ok-bg text-ok'],
  alt: ['대체 과목', 'border-warn/30 bg-warn-bg text-warn'],
  ask: ['학과 문의', 'border-line bg-muted text-muted-foreground'],
};
const Tag = ({ set }: { set: RetakeCand['set'] }) => <Pill className={cn('border', SET[set][1])}>{SET[set][0]}</Pill>;

// 고를 수 있는 성적: 최고 성적 이하, 0 초과. 평점이 같은 표기(A0·A)는 뒤의 것 하나만
export function gradesOf(u: Univ) {
  const scale = u.policy.gpa?.scale ?? {}, top = scale[u.policy.retake.maxGrade] ?? 0, by = new Map<number, string>();
  for (const [g, v] of Object.entries(scale)) if (v > 0 && v <= top) by.set(v, g);
  return [...by].sort((x, y) => y[0] - x[0]).map(([, g]) => g);
}

export function RetakeBox({ s, dispatch, toast, univ, R, busy, failed, expect }: Pick<PageProps, 's' | 'dispatch' | 'toast'> & { univ: Univ; R?: Retake; busy: boolean; failed: boolean; expect?: number }) {
  const rt: Rt = s.retake ?? { on: false }, set = (v: Partial<Rt>) => dispatch({ t: 'opt', v: { retake: { ...rt, ...v } } });
  const top = univ.policy.retake.maxGrade, all = rt.grade ?? top, scale = univ.policy.gpa?.scale ?? {}, grades = gradesOf(univ);
  // 숫자 칸: 비우면 undefined(엔진 기본값), 척도 밖은 무시
  const max = Math.max(0, ...Object.values(scale));
  const gpaIn = (v: string) => { const n = parseFloat(v); return v.trim() === '' || !(n >= 0 && n <= max) ? undefined : n; };
  const setOne = (code: string, g: string) => { const { [code]: _, ...rest } = rt.grades ?? {}; set({ grades: g ? { ...rest, [code]: g } : rest }); };
  const stale = busy ? 'opacity-55' : '';
  return <>
    <Box className="py-1 max-sm:py-1">
      <Opt label="재수강 성적"><label className="inline-flex items-center gap-2.5 text-[15px]">재수강 과목은 모두
        <NativeSelect size="sm" className="w-auto" aria-label="재수강 성적 일괄" value={all} onChange={e => set({ grade: e.target.value })}>
          {grades.map(g => <option key={g} value={g}>{g} ({scale[g].toFixed(1)})</option>)}</NativeSelect>로 받을게요</label></Opt>
      <Opt label="평점"><div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <label className="grid gap-1 text-[13px] text-muted-foreground">목표 평점<Input className="h-9 w-28" type="number" inputMode="decimal" step="0.01" min="0" max={max} placeholder="선택" defaultValue={rt.target ?? ''} onChange={e => set({ target: gpaIn(e.target.value) })} /></label>
        <label className="grid gap-1 text-[13px] text-muted-foreground">앞으로 예상 평균<Input className="h-9 w-28" type="number" inputMode="decimal" step="0.01" min="0" max={max} placeholder={expect != null ? gpaText(expect) : ''} defaultValue={rt.expect ?? ''} onChange={e => set({ expect: gpaIn(e.target.value) })} /></label>
      </div></Opt>
      <Opt label="학점 추천"><label className="inline-flex items-center gap-2.5 text-[15px]"><Switch on={rt.on} set={v => set({ on: v })} label="학기 계획에 재수강 과목 넣기" />학기 계획에 재수강 과목 넣기</label></Opt>
    </Box>
    {failed ? <Box className="border-l-4 border-l-bad">재수강을 계산하지 못했어요. 새로고침해 주세요.</Box> : !R ? <Loading /> : <>
      <Result R={R} top={top} stale={stale} />
      {R.cands.length > 0 && <Bundles R={R} stale={stale} />}
      {R.cands.length > 0 && <Box className={cn('grid gap-1 transition-opacity', stale)}>
        <BoxTitle>과목별로 보기</BoxTitle>
        <ul className="grid">{R.cands.map(c => <Course key={c.code} c={c} all={all} grades={grades} scale={scale} own={!!rt.grades?.[c.code]} setOne={setOne} year={s.me.year} toast={toast} />)}</ul>
      </Box>}
      {R.skipped.some(x => x.why === 'noTerm') && <Box className="grid gap-1 text-sm text-muted-foreground">
        {R.skipped.filter(x => x.why === 'noTerm').map(x => <p key={x.code}>{x.name}({x.grade}): 남은 학기에 열리지 않아요.</p>)}</Box>}
      {!!R.abandon?.list.length && <Abandon R={R} rt={rt} set={set} stale={stale} />}
      <p className="px-1 text-[13px] text-muted-foreground">개설 학기는 수강신청 때 확인해 주세요. 공식 평점은 샘물에서 확인해 주세요.</p>
    </>}
  </>;
}

function Result({ R, top, stale }: { R: Retake; top: string; stale: string }) {
  const n = R.rows.length + R.held.length, cr = [...R.rows, ...R.held].reduce((x, r) => x + r.cr, 0);
  return <Box className={cn('grid gap-3 p-5 transition-opacity max-sm:p-4', stale)}>
    <div className="grid gap-0.5"><span className="text-sm font-semibold text-muted-foreground">재수강하면 예상 평점</span>
      <b className="text-[28px] leading-tight font-extrabold tracking-[-0.03em] text-retake tabular-nums">{gpaText(R.final)}<small className="ml-2 text-base font-bold">{up(R.final - R.sets.base)}</small></b>
      <span className="text-sm text-muted-foreground tabular-nums">재수강 없이 {gpaText(R.sets.base)} · 재수강 {n}과목 {cr}학점{R.held.length > 0 && ` (담은 ${R.held.length}과목 포함)`}</span>
      {R.cands.length > 0 && <span className="text-sm text-muted-foreground tabular-nums">모두 {top}를 받으면 최대 {gpaText(R.best)}</span>}</div>
    {R.target != null && (R.met ? <p className="flex items-center gap-2 text-sm font-semibold text-ok"><Check className="size-4" />목표 {gpaText(R.target)} 이상이 될 수 있어요.</p>
      : <p className="text-sm font-semibold text-bad">목표 {gpaText(R.target)}까지는 어려워요. 평점을 가장 많이 올리는 과목으로 골랐어요.</p>)}
    {!R.rows.length && <p className="text-sm text-muted-foreground">남은 학기에 넣을 재수강 과목이 없어요.</p>}
  </Box>;
}

// 묶음 비교: 대체 과목 묶음은 바로 재수강 묶음 위에 더했을 때 추가로 오르는 폭
function Bundles({ R, stale }: { R: Retake; stale: string }) {
  const { base, now, both, nowCr, altCr } = R.sets, nN = R.cands.filter(c => c.set === 'now').length, nA = R.cands.length - nN;
  const row = (label: ReactNode, cr: number, v: number) => <tr><td className="!text-left font-semibold">{label}</td><td>{cr}학점</td><td className="font-bold text-retake">{up(v)}</td><td>{per(v, cr)}</td></tr>;
  return <Box className={cn('grid gap-3 transition-opacity', stale)}>
    <BoxTitle className="mb-1">묶음별로 보기</BoxTitle>
    <DataTable head={['', '들을 학점', '오르는 폭', '학점당']}>
      {nN > 0 && row(<>바로 재수강 {nN}과목</>, nowCr, now - base)}
      {nA > 0 && row(<>대체 과목 {nA}과목 <small className="font-normal text-muted-foreground">따로 신청</small></>, altCr, both - now)}
      {nN > 0 && nA > 0 && row('둘 다', nowCr + altCr, both - base)}
    </DataTable>
    {nN > 0 && nA > 0 && both - now <= (now - base) / 2 && <p className="text-sm text-muted-foreground">대체 과목은 오르는 폭이 작아요. 바로 재수강할 수 있는 과목부터 하는 걸 추천해요.</p>}
  </Box>;
}

function Course({ c, all, grades, scale, own, setOne, year, toast }: { c: RetakeCand; all: string; grades: string[]; scale: Record<string, number>; own: boolean; setOne: (code: string, g: string) => void; year: number; toast: (m: string) => void }) {
  const low = (scale[c.want] ?? 0) <= (scale[c.grade] ?? 0);
  const copyAsk = () => {
    const msg = `${year ? `${String(year).slice(-2)}학번 ` : ''}교육과정에서 없어진 과목 '${c.name}(${c.code}, ${c.toCr}학점)'의 재수강 대체 과목을 알고 싶습니다.`;
    if (!navigator.clipboard) { toast('이 환경에서는 자동 복사가 안 돼요. 직접 입력해 주세요.'); return; }
    navigator.clipboard.writeText(msg).then(() => toast('학과 문의 내용을 복사했어요.')).catch(() => toast('복사하지 못했어요. 직접 입력해 주세요.'));
  };
  return <li className="grid gap-1.5 border-t border-line-2 py-3 first:border-t-0">
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3">
      <span className="font-semibold [overflow-wrap:anywhere]">{c.name}{c.set !== 'now' && c.toName && <small className="ml-1.5 font-medium text-muted-foreground">→ {c.toName}</small>}</span>
      <span className="text-sm font-bold text-retake tabular-nums">{up(c.up)}</span></div>
    <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground">
      <Tag set={c.set} />{c.toCr}학점 · {c.grade} →
      <NativeSelect size="sm" className="w-auto" aria-label={`${c.name} 재수강 성적`} value={own ? c.want : ''} onChange={e => setOne(c.code, e.target.value)}>
        <option value="">{all} (일괄)</option>{grades.map(g => <option key={g} value={g}>{g}</option>)}</NativeSelect>
      {own && <Pill className="border border-brand/25 bg-brand-50 text-brand">직접 설정</Pill>}
      <span className="tabular-nums">학점당 {per(c.up, c.toCr)}</span></div>
    {low && <p className="text-[13px] text-warn">이전 성적({c.grade})보다 높지 않아서 평점이 오르지 않아요.</p>}
    {c.dcr < 0 && <p className="text-[13px] text-warn">재수강하면 졸업학점이 {-c.dcr}학점 줄어요.</p>}
    {c.set === 'alt' && <p className="text-[13px] text-muted-foreground">대체 과목 재수강은 정해진 기간에 따로 신청해요.</p>}
    {c.set === 'ask' && <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
      <span>대체 과목은 학과에 문의해 주세요.</span>
      <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={copyAsk}><Copy className="size-3" />문의 내용 복사</Button>
    </div>}
  </li>;
}

// 학점포기: 폐지되어 재수강할 수 없는 과목. 고른 과목을 평점에서 빼고 빠지는 졸업학점을 보인다(졸업요건은 다시 계산하지 않는다)
function Abandon({ R, rt, set, stale }: { R: Retake; rt: Rt; set: (v: Partial<Rt>) => void; stale: string }) {
  const A = R.abandon!, sel = rt.abandon ?? [];
  const toggle = (code: string, v: boolean) => set({ abandon: [...sel.filter(x => x !== code), ...(v ? [code] : [])] });
  return <Box className={cn('grid gap-3 transition-opacity', stale)}>
    <BoxTitle className="mb-1">학점포기<small className="text-sm font-medium text-muted-foreground">재학 중 최대 {A.max}학점</small></BoxTitle>
    <p className="text-sm text-muted-foreground">{A.ok ? '없어져서 재수강할 수 없는 과목이에요. 성적표에 W로 남고, 그 과목은 다시 들을 수 없어요.' : `${A.min}학기 이상 다니면 신청할 수 있어요.`}</p>
    <div className="flex flex-wrap gap-2">{A.list.map(x => <PillToggle key={x.code} on={sel.includes(x.code)} set={v => A.ok && toggle(x.code, v)}
      className={cn(!A.ok && 'pointer-events-none opacity-60')}>{x.name} · {x.grade} · {x.cr}학점</PillToggle>)}</div>
    {A.on.length > 0 && <p className="text-[15px] tabular-nums">학점포기하면 예상 평점 <b className="text-retake">{gpaText(A.gpa)}</b> · 졸업학점 <b className="text-warn">{A.lost}학점</b> 빠져요.</p>}
    {sel.length > A.on.length && A.ok && <p className="text-[13px] text-warn">{A.max}학점까지만 반영했어요.</p>}
  </Box>;
}
