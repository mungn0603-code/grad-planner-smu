// 이수 현황: 요약 카드(평점·학점·학기별 평점 막대) + 학년별 표(학년 열 × 학기 카드, ADR 0039). 과목을 누르면 고치기(이수/이수 예정·학기·삭제)가 열린다.
// 이수 예정 과목은 밀어서 뺄 수 있다. 과목 추가·다시 가져오기도 여기서
import { Fragment, useState } from 'react';
import { Download, Plus } from 'lucide-react';
import type { Item } from '../engine/audit.ts';
import { termOrd, termLabel, termOptions, gpaText, type PageProps, type State, type Action } from './state.ts';
import { Page, Loading, Caret, Modal, Swipe, Box, Empty, Pill, Cat, CR, TermCard, Collapsible, CollapsibleContent, CollapsibleTrigger, cn, type Tone } from './ui.tsx';
import { AddCourse } from './my.tsx';
import { byYear } from './years.ts';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';

const OUT = { retake: '재수강 제외', dup: '중복 제외', fail: '미취득' } as const;

// 이수 예정 과목의 학기 바꾸기: 이번 학기부터 앞으로의 학기(계절학기는 '계절학기 포함'일 때만). 학점 플래너와 같이 쓴다
// terms: 학점 플래너가 계획하는 학기(그 밖으로 옮기면 플래너에서 안 보인다). 없으면 앞으로 8년
export function TermSelect({ s, i, dispatch, terms }: { s: State; i: number; dispatch: (a: Action) => void; terms?: string[] }) {
  const cur = s.es[i]?.term ?? '', now = s.me.now;
  const opts = terms ? [...terms] : termOptions(+(now || cur).slice(0, 4) || new Date().getFullYear(), !s.season).filter(t => !now || termOrd(t) >= termOrd(now));
  if (cur && !opts.includes(cur)) opts.unshift(cur);
  return <NativeSelect size="sm" className="w-auto" aria-label="학기" value={cur} onChange={e => dispatch({ t: 'edit', i, v: { term: e.target.value } })}>
    {opts.map(t => <option key={t} value={t}>{termLabel(t)}</option>)}</NativeSelect>;
}

// 요약 카드의 숫자 하나(이름 + 큰 숫자)
const Num = ({ k, v, unit, brand }: { k: string; v: string | number; unit: string; brand?: boolean }) =>
  <div><dt className="text-sm font-semibold text-muted-foreground">{k}</dt>
    <dd className={cn('mt-0.5 text-[30px] leading-tight font-extrabold tracking-[-0.035em] tabular-nums', brand ? 'text-brand' : 'text-foreground')}>{v}<small className="ml-1 text-base font-semibold tracking-normal text-foreground">{unit}</small></dd></div>;

export function RecordPage(p: PageProps) {
  const { s, dispatch, a, toast, univ } = p;
  const [openI, setOpenI] = useState(-1), [adding, setAdding] = useState(false);
  const acts = <div className="flex flex-wrap gap-2 max-sm:w-full">
    <Button asChild className="shadow-cta max-sm:flex-1"><a href="#/join"><Download className="size-4" />{s.es.length ? '샘물에서 다시 가져오기' : '샘물에서 가져오기'}</a></Button>
    <Button variant="outline" className="max-sm:flex-1" onClick={() => setAdding(true)}><Plus className="size-4" />과목 추가</Button></div>;
  const modal = <Modal open={adding} onClose={() => setAdding(false)} title="과목 추가"><AddCourse {...p} /></Modal>;
  if (!s.es.length) return <Page title="이수 현황" narrow><Empty>{acts}</Empty>{modal}</Page>;
  if (!a) return <Page title="이수 현황"><Loading /></Page>;
  const stat = (it: Item): [Tone, string] => it.out ? ['muted', OUT[it.out]] : !it.planned ? ['ok', '이수'] : it.term && it.term === s.me.now ? ['warn', '수강 중'] : ['warn', '이수 예정'];
  const terms = [...new Set(a.items.map(it => it.term ?? ''))].sort((x, y) => termOrd(x || undefined) - termOrd(y || undefined));
  const sum = (its: Item[]) => +its.filter(it => !it.out).reduce((n, it) => n + it.cr, 0).toFixed(1);
  const all = a.items.filter(it => !it.out), done = sum(all.filter(it => !it.planned)), ahead = sum(all.filter(it => it.planned));
  const trend = terms.filter(t => a.gpa?.terms[t]).map(t => ({ t, g: a.gpa!.terms[t].gpa }));
  // 넓은 화면은 모든 학기를 펼치고, 휴대폰은 이번 학기와 이수 예정 과목이 있는 학기만 펼친 채로 시작한다
  const wide = typeof matchMedia === 'function' && matchMedia('(min-width: 768px)').matches;
  const cols = byYear(terms, s.me.admission !== 'freshman');

  const course = (it: Item) => { const [tone, txt] = stat(it), open = openI === it.i, e = s.es[it.i];
    const mine = e?.planned && it.term !== s.me.now; // 담은 이수 예정 과목(이번 학기 수강 중은 샘물 기록)
    const del = () => { dispatch({ t: 'del', i: it.i }); setOpenI(-1); toast(`'${it.name}' 뺐어요.`); };
    const row = <div className={cn(CR.row, 'px-4', open && CR.open)}>
      <button className={cn(CR.btn, 'items-start')} aria-expanded={open} onClick={() => setOpenI(open ? -1 : it.i)}>
        <span className={cn(CR.name, it.out && 'font-normal text-muted-foreground line-through decoration-slate-300')}>{it.name}</span>
        {e?.grade ? <b className="inline-flex h-[22px] min-w-8 items-center justify-center rounded-md bg-brand-50 px-1.5 text-xs font-extrabold text-brand">{e.grade}</b> : <span />}
        <small className={CR.meta}>{it.cat && univ && <Cat u={univ} c={it.cat} />}<span>{it.cr}학점</span>{tone !== 'ok' && <Pill tone={tone} className="h-[22px] px-2">{txt}</Pill>}</small></button>
      {open && <div className={cn(CR.alts, 'flex-col items-start text-[13px] md:flex-col')}>
        <span className="text-muted-foreground">학수번호 {it.code ?? '—'}{e?.src ? ` · ${e.src === 'transfer' ? '편입 인정' : '학점교류'}` : ''}{e?.lump ? ' · 일괄' : ''}</span>
        <span className="flex flex-wrap gap-1.5">{mine && <TermSelect s={s} i={it.i} dispatch={dispatch} />}
          {!it.out && <Button variant="outline" size="sm" onClick={() => dispatch({ t: 'edit', i: it.i, v: { planned: e?.planned ? undefined : true } })}>{e?.planned ? '이수로 바꾸기' : '이수 예정으로 바꾸기'}</Button>}
          <Button variant="destructive" size="sm" onClick={del}>삭제</Button></span>
      </div>}</div>;
    // 밀어서 빼기는 이수 예정 과목만(이수한 기록은 실수로 지우지 않게 눌러서 연 칸에서만 삭제)
    return mine ? <Swipe key={it.i} label="빼기" tone="del" onAct={del}>{row}</Swipe> : <Fragment key={it.i}>{row}</Fragment>; };

  return <Page title="이수 현황">
    <Box className="p-7 max-sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <dl className="flex flex-wrap gap-x-10 gap-y-3 max-sm:gap-x-7">
          {a.gpa && <Num k="평점평균" v={gpaText(a.gpa.gpa)} unit="/ 4.5" brand />}
          <Num k="이수" v={done} unit="학점" />
          {ahead > 0 && <Num k="수강 중·이수 예정" v={ahead} unit="학점" />}
        </dl>
        {acts}
      </div>
      {trend.length > 1 && <ol className="no-scrollbar mt-6 flex items-end gap-1.5 overflow-x-auto border-t border-line-2 pt-4" aria-label="학기별 평점">{trend.map(({ t, g }, k) =>
        <li key={t} className="flex flex-[1_0_40px] flex-col items-center gap-1.5">
          <b className="text-xs font-bold text-ink tabular-nums">{gpaText(g)}</b>
          <span className="flex h-[72px] w-full max-w-9 items-end overflow-hidden rounded-lg bg-[#F1F4F9]" aria-hidden="true">
            <i className={cn('block w-full rounded-lg transition-[height] duration-700 ease-soft', k === trend.length - 1 ? 'bg-[linear-gradient(180deg,#5B74E8,#2A3FA8)]' : 'bg-[linear-gradient(180deg,#2A3FA8,#0E207F)]')} style={{ height: g / 4.5 * 100 + '%' }} /></span>
          <small className="text-xs whitespace-nowrap text-muted-foreground">{termLabel(t).slice(2)}</small></li>)}</ol>}
    </Box>
    <div className="mt-6 grid gap-5 md:grid-cols-[repeat(auto-fill,minmax(232px,1fr))] md:items-start md:gap-x-4 md:gap-y-6">{cols.map(c => <section className="flex min-w-0 flex-col gap-3" key={c.label + c.terms[0]} aria-label={c.label}>
      <h2 className="flex items-baseline gap-2 px-1 text-base font-extrabold tracking-tight">{c.label}<small className="text-[13px] font-medium text-muted-foreground">{[...new Set(c.terms.filter(Boolean).map(t => t.slice(0, 4)))].join('–')}</small></h2>
      {c.terms.map(t => { const its = a.items.filter(it => (it.term ?? '') === t), tg = a.gpa?.terms[t], cur = t === s.me.now;
        return <TermCard key={t || 'none'} className={cn(cur && 'border-brand/35 shadow-lift')}>
          <Collapsible defaultOpen={wide || cur || its.some(it => it.planned)} className="group/term">
          <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-4 py-3.5 whitespace-nowrap hover:bg-slate-50">
            <span className="inline-flex items-center gap-1.5"><b className="text-[15px] font-extrabold">{termLabel(t || undefined)}</b>{cur && <Pill tone="warn" className="h-[22px] px-2">수강 중</Pill>}</span>
            <span className="inline-flex items-center gap-2 text-[13px] text-muted-foreground tabular-nums">{tg && <b className="text-sm font-extrabold text-brand">{gpaText(tg.gpa)}</b>}<span>{sum(its)}학점</span><Caret className="group-data-[state=open]/term:rotate-90" /></span></CollapsibleTrigger>
          <CollapsibleContent className="border-t border-line-2">{its.map(course)}</CollapsibleContent>
          </Collapsible>
        </TermCard>; })}
    </section>)}</div>
    {modal}
  </Page>;
}
