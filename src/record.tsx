// 이수 현황: 요약 카드(평점·학점·학기별 평점 막대) + 학년별 표(학년 열 × 학기 카드, ADR 0039). 과목을 누르면 고치기(이수/이수 예정·학기·삭제)가 열린다.
// 이수 예정 과목은 밀어서 뺄 수 있다. 과목 추가·다시 가져오기도 여기서
import { Fragment, useState } from 'react';
import { Download, Plus } from 'lucide-react';
import type { Item } from '../engine/audit.ts';
import { termOrd, termLabel, termOptions, gpaText, grp, type PageProps, type State, type Action } from './state.ts';
import { Page, Loading, Caret, Modal, Swipe } from './ui.tsx';
import { AddCourse } from './my.tsx';
import { byYear } from './years.ts';

const OUT = { retake: '재수강 제외', dup: '중복 제외', fail: '미취득' } as const;

// 이수 예정 과목의 학기 바꾸기: 이번 학기부터 앞으로의 학기(계절학기는 '계절학기 포함'일 때만). 학점 플래너와 같이 쓴다
// terms: 학점 플래너가 계획하는 학기(그 밖으로 옮기면 플래너에서 안 보인다). 없으면 앞으로 8년
export function TermSelect({ s, i, dispatch, terms }: { s: State; i: number; dispatch: (a: Action) => void; terms?: string[] }) {
  const cur = s.es[i]?.term ?? '', now = s.me.now;
  const opts = terms ? [...terms] : termOptions(+(now || cur).slice(0, 4) || new Date().getFullYear(), !s.season).filter(t => !now || termOrd(t) >= termOrd(now));
  if (cur && !opts.includes(cur)) opts.unshift(cur);
  return <select className="term-sel" aria-label="학기" value={cur} onChange={e => dispatch({ t: 'edit', i, v: { term: e.target.value } })}>
    {opts.map(t => <option key={t} value={t}>{termLabel(t)}</option>)}</select>;
}

export function RecordPage(p: PageProps) {
  const { s, dispatch, a, toast, univ } = p;
  const [openI, setOpenI] = useState(-1), [adding, setAdding] = useState(false);
  const acts = <div className="rec-acts"><a className="btn p" href="#/join"><Download className="size-4" />{s.es.length ? '샘물에서 다시 가져오기' : '샘물에서 가져오기'}</a>
    <button className="btn" onClick={() => setAdding(true)}><Plus className="size-4" />과목 추가</button></div>;
  const modal = <Modal open={adding} onClose={() => setAdding(false)} title="과목 추가"><AddCourse {...p} /></Modal>;
  if (!s.es.length) return <Page title="이수 현황" narrow><div className="box empty"><p>아직 수강 기록이 없어요.</p>{acts}</div>{modal}</Page>;
  if (!a) return <Page title="이수 현황"><Loading /></Page>;
  const stat = (it: Item) => it.out ? ['unv', OUT[it.out]] : !it.planned ? ['ok', '이수'] : it.term && it.term === s.me.now ? ['null', '수강 중'] : ['null', '이수 예정'];
  const terms = [...new Set(a.items.map(it => it.term ?? ''))].sort((x, y) => termOrd(x || undefined) - termOrd(y || undefined));
  const sum = (its: Item[]) => +its.filter(it => !it.out).reduce((n, it) => n + it.cr, 0).toFixed(1);
  const all = a.items.filter(it => !it.out), done = sum(all.filter(it => !it.planned)), ahead = sum(all.filter(it => it.planned));
  const trend = terms.filter(t => a.gpa?.terms[t]).map(t => ({ t, g: a.gpa!.terms[t].gpa }));
  // 넓은 화면은 모든 학기를 펼치고, 휴대폰은 이번 학기와 이수 예정 과목이 있는 학기만 펼친 채로 시작한다
  const wide = typeof matchMedia === 'function' && matchMedia('(min-width: 761px)').matches;
  const cols = byYear(terms, s.me.admission !== 'freshman');

  const course = (it: Item) => { const [cls, txt] = stat(it), open = openI === it.i, e = s.es[it.i];
    const mine = e?.planned && it.term !== s.me.now; // 담은 이수 예정 과목(이번 학기 수강 중은 샘물 기록)
    const del = () => { dispatch({ t: 'del', i: it.i }); setOpenI(-1); toast(`'${it.name}' 뺐어요.`); };
    const row = <div className={'course' + (it.out ? ' kept' : '') + (open ? ' open' : '')}>
      <button className="course-btn" aria-expanded={open} onClick={() => setOpenI(open ? -1 : it.i)}>
        <span className="c-n">{it.name}</span>{e?.grade && <b className="grade">{e.grade}</b>}
        <small>{it.cat && univ && <span className={'cat ' + grp(univ, it.cat)}>{it.cat}</span>}<span>{it.cr}학점</span>{cls !== 'ok' && <span className={'chip ' + cls}>{txt}</span>}</small></button>
      {open && <div className="alts small">
        <span className="muted">학수번호 {it.code ?? '—'}{e?.src ? ` · ${e.src === 'transfer' ? '편입 인정' : '학점교류'}` : ''}{e?.lump ? ' · 일괄' : ''}</span>
        <span className="row">{mine && <TermSelect s={s} i={it.i} dispatch={dispatch} />}
          {!it.out && <button className="btn" onClick={() => dispatch({ t: 'edit', i: it.i, v: { planned: e?.planned ? undefined : true } })}>{e?.planned ? '이수로 바꾸기' : '이수 예정으로 바꾸기'}</button>}
          <button className="btn" onClick={del}>삭제</button></span>
      </div>}</div>;
    // 밀어서 빼기는 이수 예정 과목만(이수한 기록은 실수로 지우지 않게 눌러서 연 칸에서만 삭제)
    return mine ? <Swipe key={it.i} label="빼기" tone="del" onAct={del}>{row}</Swipe> : <Fragment key={it.i}>{row}</Fragment>; };

  return <Page title="이수 현황">
    <section className="box rec-sum">
      <div className="rs-top">
        <dl className="rs-nums">
          {a.gpa && <div><dt>평점평균</dt><dd className="big">{gpaText(a.gpa.gpa)}<small>/ 4.5</small></dd></div>}
          <div><dt>이수</dt><dd className="big">{done}<small>학점</small></dd></div>
          {ahead > 0 && <div><dt>수강 중·이수 예정</dt><dd className="big">{ahead}<small>학점</small></dd></div>}
        </dl>
        {acts}
      </div>
      {trend.length > 1 && <ol className="rs-trend" aria-label="학기별 평점">{trend.map(({ t, g }) =>
        <li key={t}><b>{gpaText(g)}</b><span className="rs-bar" aria-hidden="true"><i style={{ height: g / 4.5 * 100 + '%' }} /></span><small>{termLabel(t).slice(2)}</small></li>)}</ol>}
    </section>
    <div className="yr-grid">{cols.map(c => <section className="yr" key={c.label + c.terms[0]} aria-label={c.label}>
      <h2>{c.label}<small>{[...new Set(c.terms.filter(Boolean).map(t => t.slice(0, 4)))].join('–')}</small></h2>
      {c.terms.map(t => { const its = a.items.filter(it => (it.term ?? '') === t), tg = a.gpa?.terms[t], cur = t === s.me.now;
        return <details className={'term' + (cur ? ' now' : '')} key={t || 'none'} open={wide || cur || its.some(it => it.planned)}>
          <summary><span className="t-h"><b>{termLabel(t || undefined)}</b>{cur && <span className="chip null">수강 중</span>}</span>
            <span className="n">{tg && <b className="gpa">{gpaText(tg.gpa)}</b>}<span>{sum(its)}학점</span><Caret /></span></summary>
          {its.map(course)}
        </details>; })}
    </section>)}</div>
    {modal}
  </Page>;
}
