// 마이페이지: 내 정보·정보 수정·직접 입력 항목·계정. 과목 목록·추가·삭제는 이수 현황(record.tsx)
import { useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import type { Ctx } from '../engine/audit.ts';
import type { Enrollment, Row, Univ } from '../engine/types.ts';
import { primaries, yearsOf, collegesOf, canExt } from './data.ts';
import { termOrd, termLabel, termOptions, isPlanned, blank, modeOf, progName, roleText, canDeep, type Me, type PageProps } from './state.ts';
import { useChecks } from './checks.tsx';
import { MajorRows } from './join.tsx';
import { clearChat } from './chat.tsx';
import { ExtFields } from './major.tsx';
import { ChevronRight, ClipboardCheck, Cloud, LogOut, Pencil, Shield, UserRound, type LucideIcon } from 'lucide-react';
import { Page, Seg, Switch, Loading, LoginButtons, Modal, Box, InfoTable, Field, PillToggle, Confirm, OopsDialog, oopsOf, cn, type Oops } from './ui.tsx';
import { access, logout, quit, type Acct } from './account.ts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';

type AcctProps = { acct: Acct | null | undefined; setAcct: (a: Acct | null) => void };

// 묶음 제목과 흰 목록 카드(학적·설정·계정)
const GroupTitle = ({ children }: { children: ReactNode }) => <h2 className="mt-7 mb-2.5 px-1 text-sm font-bold text-muted-foreground">{children}</h2>;
const List = ({ children }: { children: ReactNode }) => <Box className="overflow-hidden p-0 max-sm:p-0">{children}</Box>;
// 목록 한 줄: 왼쪽 아이콘 칸, 이름·설명, 오른쪽 화살표(누르는 줄만)
const rowCls = 'flex min-h-[60px] w-full items-center gap-3.5 border-t border-line-2 px-5 py-3 text-left text-[15px] font-semibold first:border-t-0';
const RowIcon = ({ I }: { I: LucideIcon }) => <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-[#F1F4F9] text-ink"><I className="size-5" /></span>;
const RowText = ({ t, sub }: { t: string; sub?: string }) => <span className="flex min-w-0 flex-1 flex-col">{t}{sub && <small className="text-[13px] font-normal text-muted-foreground">{sub}</small>}</span>;
// 나머지 props(ref·aria 등)는 버튼에 그대로 넘긴다(확인 창 Trigger asChild가 쓴다)
const RowButton = ({ I, t, sub, arrow = true, className, ...p }: ComponentProps<'button'> & { I: LucideIcon; t: string; sub?: string; arrow?: boolean }) =>
  <button {...p} className={cn(rowCls, 'transition-colors hover:bg-slate-50', className)}><RowIcon I={I} /><RowText t={t} sub={sub} />{arrow && <ChevronRight className="size-[18px] text-[#9AA3AF]" />}</button>;

// 위: 프로필 카드(이름·학번·학과와 주요 학적 뱃지), 아래: 학적·설정·계정 목록(ADR 0039). 정보 수정·직접 입력 항목은 줄을 누르면 창으로 연다
export function MyPage(p: PageProps & AcctProps) {
  const { s, univ, profile } = p, me = s.me;
  const prog = univ?.programs[me.program];
  const checks = useChecks(p);
  const [edit, setEdit] = useState<'' | 'info' | 'checks'>('');
  const [adminRole, setAdminRole] = useState<string | null>(null);
  useEffect(() => {
    if (!p.acct) { setAdminRole(null); return; }
    let off = false;
    access().then(jwt => jwt ? fetch('/api/admin/chatbot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ op: 'me' }),
    }).then(r => (r.ok ? r.json() : null)) : null)
      .then(j => { if (!off) setAdminRole(j?.role?.role ?? null); })
      .catch(() => { if (!off) setAdminRole(null); });
    return () => { off = true; };
  }, [p.acct]);
  // 샘물에서 가져왔으면 학적의 다전공 이름 그대로, 아니면 직접 고른 다전공·부전공
  const majors = me.majors ?? (univ ? me.ext.map(g => ({ kind: roleText(univ, g), name: progName(univ, g) })) : []);
  const empty = !me.sno && !s.es.length;
  const tags = [profile && modeOf(profile, me), me.year && `${me.year}학번`, me.base?.GRDT_CMP_CDT != null && `졸업 ${me.base.GRDT_CMP_CDT}학점`, me.now ? `${me.now} 재학` : '졸업'].filter(Boolean);
  return <Page title="마이페이지" narrow>
    <Box>
      <div className="flex items-center gap-4"><span className="grid size-14 shrink-0 place-items-center rounded-[18px] bg-[linear-gradient(135deg,#0E207F_0%,#2A3FA8_100%)] text-[17px] font-extrabold text-white" aria-hidden="true">{me.name ? me.name.slice(-2) : <UserRound className="size-6" />}</span>
        <div className="flex min-w-0 flex-col"><b className="text-xl font-extrabold tracking-[-0.03em]">{me.name ?? '내 정보'}</b><span className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{empty ? '아직 가져온 정보가 없어요.' : [me.sno, prog?.name].filter(Boolean).join(' · ')}</span></div></div>
      {empty ? <Button asChild size="lg" className="mt-5 w-full"><a href="#/join">샘물에서 가져오기</a></Button>
        : <ul className="mt-5 flex flex-wrap gap-1.5">{tags.map(t => <li key={String(t)} className="inline-flex h-7 items-center rounded-full bg-brand-50 px-3 text-[13px] font-semibold text-brand">{t}</li>)}</ul>}
    </Box>
    {!empty && <><GroupTitle>학적</GroupTitle>
      <List><InfoTable className="[&_td]:px-5 [&_td]:py-3.5 [&_td:first-child]:w-32 [&_td:first-child]:pr-0">
        <tr><td>입학구분</td><td>{me.entr ?? ({ freshman: '신입', transfer: '편입', bachelor: '학사편입' })[me.admission]}{me.student === 'international' ? ' · 유학생' : ''}</td></tr>
        <MajorRows ms={majors} />
      </InfoTable></List></>}
    <GroupTitle>설정</GroupTitle>
    <List>
      <RowButton I={Pencil} t="정보 수정" sub={me.sno ? '학과·현재 학기·휴학' : '학과·다전공·편입·휴학'} onClick={() => setEdit('info')} />
      {!!checks.count && <RowButton I={ClipboardCheck} t="직접 입력 항목" sub={`인증·비교과 등 ${checks.count}개`} onClick={() => setEdit('checks')} />}
      {adminRole && <RowButton I={Shield} t="학사 문서 관리" sub="챗봇 규정·미해결 질문·권한 관리" onClick={() => { location.hash = '#/admin'; }} />}
    </List>
    <Account {...p} />
    <Modal open={edit === 'info'} onClose={() => setEdit('')} title="정보 수정"><ProfileForm {...p} /></Modal>
    <Modal open={edit === 'checks'} onClose={() => setEdit('')} title="직접 입력 항목">{checks.form}</Modal>
  </Page>;
}

function ProfileForm({ s, dispatch, univ }: PageProps) {
  const me = s.me, set = (v: Partial<Me>) => dispatch({ t: 'me', v });
  const progs = univ ? primaries(univ) : [], dataYears = univ && me.program ? yearsOf(univ, me.program) : [];
  const thisYear = new Date().getFullYear();
  const years = [...new Set([...dataYears, ...Array.from({ length: 8 }, (_, i) => thisYear - i)])].sort((a, b) => b - a);
  const [leaveOn, setLeaveOn] = useState(me.leaves.length > 0);
  const [picked, setCollege] = useState<string | null>(null), college = picked ?? progs.find(p => p.id === me.program)?.college ?? ''; // 학과를 고르기 전 단과대만 바꾼 상태
  const inCollege = progs.filter(p => p.college === college);
  const leaveTerms = termOptions(me.year || thisYear, true).filter(t => !me.now || termOrd(t) <= termOrd(me.now) + 2);
  const setProgram = (program: string) => set({ program, year: 0, tracks: [], ext: me.ext.filter(g => g.id !== program && (!univ || canExt(univ, program, g.role === 'minor' ? 'minor' : 'double'))) });
  const sw = 'flex items-start gap-3 text-[15px]';
  return <div className="flex flex-col gap-5">
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="단과대학"><NativeSelect value={college} disabled={!univ} onChange={e => { const c = e.target.value; setCollege(c); const first = progs.find(p => p.college === c); if (first && first.college !== progs.find(p => p.id === me.program)?.college) setProgram(first.id); }}>
        {collegesOf(progs).map(c => <option key={c} value={c}>{c || '기타'}</option>)}</NativeSelect></Field>
      <Field label="학과·전공"><NativeSelect value={me.program} disabled={!univ} onChange={e => setProgram(e.target.value)}>
        {inCollege.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</NativeSelect></Field>
      <Field label="현재 학기"><NativeSelect value={me.now} onChange={e => set({ now: e.target.value })}>
        {termOptions(me.year || thisYear, true).map(t => <option key={t} value={t}>{t}</option>)}<option value="">졸업(남은 학기 없음)</option></NativeSelect></Field>
      {/* 샘물에서 가져왔으면 입학년도(학번)·다전공·입학구분·유학생 여부는 샘물 학적 값을 쓰고 고치지 않는다 */}
      {!me.sno && <>
        <Field label="입학년도"><NativeSelect value={me.year} onChange={e => set({ year: +e.target.value })}>
          {years.map(y => <option key={y} value={y}>{y}{dataYears.includes(y) ? '' : ' (미지원)'}</option>)}</NativeSelect></Field>
        <Field label="입학 유형"><NativeSelect value={me.admission} onChange={e => set({ admission: e.target.value as Me['admission'] })}>
          <option value="freshman">신입</option><option value="transfer">일반편입</option><option value="bachelor">학사편입</option></NativeSelect></Field>
        <Field label="학생 유형"><NativeSelect value={me.student} onChange={e => set({ student: e.target.value as Me['student'] })}>
          <option value="domestic">내국인</option><option value="international">외국인특별전형</option></NativeSelect></Field>
      </>}
    </div>
    {!me.sno && univ && <div className="flex flex-col gap-1.5 text-sm font-medium text-muted-foreground">전공제도<ExtFields univ={univ} primary={me.program} ext={me.ext} set={ext => set({ ext })} deep={canDeep(me)} /></div>}
    {me.sno ? <p className="text-sm text-muted-foreground">학적이 바뀌었다면 샘물에서 다시 가져와 주세요.</p>
      : me.admission !== 'freshman' && <p className="text-sm text-muted-foreground">편입 인정학점은 과목 추가에서 '편입 인정(일괄)'로 넣어 주세요.</p>}
    <label className={sw}><Switch on={!!me.exempt} set={v => set({ exempt: v ? true : undefined })} label="전공제도 이수 제외 대상" />
      <span className="flex flex-col gap-0.5">전공제도 이수 제외 대상<small className="text-[13px] text-muted-foreground">공학인증·체육특기자·특수교육대상자 등</small></span></label>
    {(univ?.policy.waive ?? []).filter(w => w.key && (w.from ?? 0) <= me.year && (!w.when?.admission || w.when.admission === me.admission)).map(w => { const k = w.key!, on = !!me.waive?.includes(k);
      return <label key={k} className={sw}><Switch on={on} set={v => set({ waive: v ? [...(me.waive ?? []), k] : me.waive?.filter(x => x !== k) })} label={w.label ?? k} />
        <span className="flex flex-col gap-0.5">{w.label}<small className="text-[13px] text-muted-foreground">{w.hint}</small></span></label>; })}
    <div className="flex flex-col gap-3 border-t border-line pt-4">
      <label className={sw}><Switch on={leaveOn} set={v => { setLeaveOn(v); if (!v) set({ leaves: [] }); }} label="휴학한 학기가 있음" />휴학한 학기가 있음</label>
      {leaveOn && <div className="flex flex-wrap gap-1.5" role="group" aria-label="휴학 학기">{leaveTerms.map(t => { const on = me.leaves.includes(t);
        return <PillToggle key={t} on={on} set={() => set({ leaves: on ? me.leaves.filter(x => x !== t) : [...me.leaves, t].sort((a, b) => termOrd(a) - termOrd(b)) })}>{t}</PillToggle>; })}</div>}
    </div>
  </div>;
}

type AddTab = 'search' | 'direct';
export function AddCourse({ s, dispatch, univ, ctx, toast }: PageProps) {
  const [tab, setTab] = useState<AddTab>('search');
  const terms = termOptions(s.me.year || new Date().getFullYear());
  const add = (es: Enrollment[]) => { dispatch({ t: 'add', es: es.map(e => ({ ...e, ...(isPlanned(e.term, s.me.now) ? { planned: true as const } : {}) })) }); toast(`${es.length}과목 추가`); };
  return <div className="flex flex-col gap-5">
    <Seg<AddTab> items={[['search', '과목 검색'], ['direct', '직접 입력']]} value={tab} onChange={setTab} label="입력 방법" />
    {!univ || !ctx ? <Loading /> : tab === 'search' ? <SearchAdd ctx={ctx} terms={terms} now={s.me.now} add={add} /> : <DirectAdd univ={univ} terms={terms} now={s.me.now} add={add} />}
  </div>;
}

function TermSelect({ terms, value, set }: { terms: string[]; value: string; set: (v: string) => void }) {
  return <Field label="학기"><NativeSelect value={value} onChange={e => set(e.target.value)}><option value="">미정</option>{terms.map(t => <option key={t} value={t}>{termLabel(t)}</option>)}</NativeSelect></Field>;
}

function SearchAdd({ ctx, terms, now, add }: { ctx: Ctx; terms: string[]; now: string; add: (es: Enrollment[]) => void }) {
  const list = useMemo(() => { const m = new Map<string, Row>();
    for (const c of Object.values(ctx.catalogs)) for (const ed of Object.keys(c.editions).sort()) for (const r of c.editions[ed]) m.set(r.c, r);
    return [...m.values()]; }, [ctx]);
  const [q, setQ] = useState(''), [term, setTerm] = useState(now);
  const hit = list.find(r => q.startsWith(r.c + ' ') || q === r.c || q === r.n);
  return <form className="grid gap-4 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); if (hit) { add([{ code: hit.c, ...(term ? { term } : {}) }]); setQ(''); } }}>
    <Field label="과목명 또는 학수번호" className="sm:col-span-2"><Input list="catalog" value={q} onChange={e => setQ(e.target.value)} placeholder={`${list.length}과목에서 검색`} />
      <datalist id="catalog">{list.map(r => <option key={r.c} value={`${r.c} ${r.n}`}>{`${r.cr}학점 · ${r.t}`}</option>)}</datalist></Field>
    <TermSelect terms={terms} value={term} set={setTerm} />
    <Button size="lg" className="self-end" disabled={!hit}>{hit ? `${hit.n} 추가` : '추가'}</Button>
  </form>;
}

function DirectAdd({ univ, terms, now, add }: { univ: Univ; terms: string[]; now: string; add: (es: Enrollment[]) => void }) {
  const empty = { name: '', credits: '3', category: '', area: '', grade: '', term: now, kind: '' as '' | 'transfer' | 'exchange' };
  const [f, setF] = useState(empty), up = (v: Partial<typeof f>) => setF({ ...f, ...v });
  return <form className="grid gap-4 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); if (!f.name.trim()) return;
    add([{ name: f.name.trim(), credits: +f.credits || 0, ...(f.category ? { category: f.category } : {}), ...(f.area ? { area: f.area } : {}), ...(f.grade ? { grade: f.grade } : {}),
      ...(f.term ? { term: f.term } : {}), ...(f.kind ? { src: f.kind } : {}), ...(f.kind === 'transfer' ? { lump: true as const } : {}) }]); setF({ ...empty, term: f.term }); }}>
    <Field label="과목명"><Input value={f.name} onChange={e => up({ name: e.target.value })} required /></Field>
    <Field label="학점"><Input type="number" step="0.5" min="0" value={f.credits} onChange={e => up({ credits: e.target.value })} /></Field>
    <Field label="이수구분"><NativeSelect value={f.category} onChange={e => up({ category: e.target.value })}><option value="">(없음)</option>{Object.keys(univ.categories).map(c => <option key={c}>{c}</option>)}</NativeSelect></Field>
    <Field label="교양 영역"><NativeSelect value={f.area} onChange={e => up({ area: e.target.value })}><option value="">(없음)</option>{Object.keys(univ.areas).map(c => <option key={c}>{c}</option>)}</NativeSelect></Field>
    <TermSelect terms={terms} value={f.term} set={term => up({ term })} />
    <Field label="성적"><Input value={f.grade} onChange={e => up({ grade: e.target.value })} placeholder="A+, P, F …" /></Field>
    <Field label="출처"><NativeSelect value={f.kind} onChange={e => up({ kind: e.target.value as typeof f.kind })}><option value="">이 학교</option><option value="exchange">학점교류·타대 계절</option><option value="transfer">편입 인정(일괄)</option></NativeSelect></Field>
    <Button size="lg" className="self-end">추가</Button>
  </form>;
}

// 로그인(구글·카카오, ADR 0029). 로그인하면 이 기기 내용이 그 계정에 저장된다
const NAME: Record<string, string> = { google: '구글', kakao: '카카오' };
// 로그아웃 하나로 이 기기의 정보까지 지운다(초기화 버튼 없음). 로그인 안 했으면 로그인 버튼, 했으면 계정 상태·탈퇴
function Account({ s, dispatch, toast, acct, setAcct }: PageProps & AcctProps) {
  const [oops, setOops] = useState<Oops | null>(null);
  if (acct === undefined) return null;
  const out = () => { if (acct) logout(); clearChat(); dispatch({ t: 'load', s: blank() }); setAcct(null); };
  const del = async () => { try { await quit(); setAcct(null); toast('탈퇴했어요.'); } catch (x) { setOops(oopsOf(x)); } };
  return <>
    <OopsDialog oops={oops} onClose={() => setOops(null)} retry={del} />
    <GroupTitle>계정</GroupTitle>
    <List>
      {acct ? <div className={rowCls}><RowIcon I={Cloud} /><RowText t={`${`${NAME[acct.provider] ?? ''} 계정`.trim()}에 저장 중`} /></div>
        : <div className={cn(rowCls, 'flex-wrap')}><RowIcon I={Cloud} /><RowText t="로그인" sub="다른 기기에서도 이어서 볼 수 있어요." /><LoginButtons className="max-sm:w-full max-sm:pl-[50px] sm:w-[240px]" /></div>}
      {(acct || s.me.sno || s.es.length > 0) && <Confirm title="로그아웃할까요?" action="로그아웃" onAction={out}
        desc={acct ? '로그아웃하면 이 기기에 있는 정보가 지워져요. 다시 로그인하면 불러올 수 있어요.' : '로그아웃하면 이 기기에 있는 내 정보와 수강 기록이 지워져요.'}
        trigger={<RowButton I={LogOut} t="로그아웃" arrow={false} />} />}
    </List>
    {acct && <div className="mt-3 flex justify-end px-1"><Confirm title="탈퇴할까요?" action="탈퇴" danger onAction={del} desc="탈퇴하면 서버에 저장된 정보가 지워져요. 이 기기에 있는 정보는 그대로 남아요."
      trigger={<Button variant="link" size="sm" className="h-auto px-0 text-[13px] font-medium text-muted-foreground">탈퇴</Button>} /></div>}
  </>;
}
