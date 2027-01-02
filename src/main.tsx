// 앱 뼈대: 상태(useReducer + 기기 저장), 데이터 불러오기, 상단 메뉴·해시 화면 전환. 화면은 화면별 파일(home·join·reqs·plan·record·my). 레이아웃은 docs/wireframe-smu.html.
import { StrictMode, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { audit, type Audit, type Ctx } from '../engine/audit.ts';
import type { Univ } from '../engine/types.ts';
import { loadUniv, loadCtx, primaries, yearsOf } from './data.ts';
import { blank, toProfile, type State, type Action } from './state.ts';
import { Icon, LoginButtons, AppMark, OopsDialog, oopsOf, cn, type Oops } from './ui.tsx';
import { Button } from '@/components/ui/button';
import { HomePage, TermsPage } from './home.tsx';
import { JoinPage } from './join.tsx';
import { ResultPage } from './reqs.tsx';
import { PlanPage } from './plan.tsx';
import { RecordPage } from './record.tsx';
import { MyPage } from './my.tsx';
import { ChatPage, clearChat } from './chat.tsx';
import { AdminPage } from './admin.tsx';
import { start, push, nudge, type Acct } from './account.ts';
import { ErrorBoundary } from '@/components/ErrorBoundary';

const KEY = 'credit-planner.v1';
const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* 저장 불가(사생활 모드 등) */ } } };

// 첫 버전과 같은 주소·같은 키로 배포해서 학생 기기에 첫 버전 저장값이 남아 있다(이슈 #32).
// 이수 형태(mode) 다전공·부전공 → 과목 데이터 없는 'ext' 프로그램(첫 버전과 같은 판정), 옛 모양의 전공제도 계획은 버린다
function migrate(j: any) {
  const { mode, ...me } = j.me;
  if (!me.ext) me.ext = mode === 'double' ? [{ id: 'ext', role: 'second' }] : mode === 'minor' ? [{ id: 'ext', role: 'minor' }] : [];
  return { ...j, me, whatif: Array.isArray(j.whatif?.ext) ? j.whatif : undefined };
}
// 기기 저장값·서버 저장값(ADR 0029)을 지금 모양으로. 모양이 아니면 null
function restore(j: any): State | null {
  if (!j?.me) return null;
  const b = blank(), m = migrate(j); return { ...b, ...m, me: { ...b.me, ...m.me, univ: b.me.univ } };
}
const has = (x: State) => !!x.me.sno || x.es.length > 0; // 가져오거나 넣은 내용이 있는지
function init(): State {
  try { return restore(JSON.parse(store.get(KEY) || 'null')) ?? blank(); } catch { return blank(); } // 깨진 저장값은 버린다
}
function reduce(s: State, a: Action): State {
  switch (a.t) {
    case 'me': return { ...s, me: { ...s.me, ...a.v } };
    case 'add': return { ...s, es: [...s.es, ...a.es] };
    case 'del': return { ...s, es: s.es.filter((_, i) => i !== a.i) };
    case 'edit': return { ...s, es: s.es.map((e, i) => (i === a.i ? Object.fromEntries(Object.entries({ ...e, ...a.v }).filter(([, v]) => v !== undefined)) : e)) };
    case 'opt': return { ...s, ...a.v };
    case 'load': return a.s;
    case 'clear': return { ...s, es: [] };
  }
}

const PAGES = { '': '홈', join: '샘물 가져오기', result: '학점 계산기', plan: '학점 플래너', chat: '학사 챗봇', record: '이수 현황', my: '마이페이지', admin: '학사 문서 관리', terms: '이용안내' } as const;
type Page = keyof typeof PAGES;
const MENU: Page[] = ['plan', 'result', 'chat', 'record', 'my'];
const TAB: Record<string, string> = { result: '계산기', plan: '플래너', chat: '챗봇', record: '이수 현황', my: '내 정보' }; // 탭바 글자(짧게)
const pageOf = (): Page => { const h = location.hash.replace(/^#\/?/, ''); return h in PAGES ? (h as Page) : ''; };

function App() {
  const [s, dispatch] = useReducer(reduce, undefined, init);
  useEffect(() => store.set(KEY, JSON.stringify(s)), [s]);
  // 다른 학번으로 바뀌면(로그아웃·계정 기록·샘물 가져오기) 앞 학생의 챗봇 대화와 공유 동의를 지우고, 열려 있는 챗봇 화면도 새로 그린다
  const prevSno = useRef(s.me.sno), [chatKey, setChatKey] = useState(0);
  useEffect(() => { const was = prevSno.current; prevSno.current = s.me.sno; if (was && was !== s.me.sno) { clearChat(); setChatKey(k => k + 1); } }, [s.me.sno]);

  // ── 계정(구글·카카오, ADR 0029): undefined = 확인 중, null = 로그인 안 함. 로그인돼 있으면 계정 저장값을 불러오고, 바뀌면 1.5초 뒤 올린다 ──
  // 막 로그인했는데 이 기기와 계정 모두에 내용이 있으면 고를 때까지(ask) 올리지 않는다. 그 밖에는 계정 저장값이 이긴다
  const [acct, setAcct] = useState<Acct | null | undefined>(undefined), [skip, setSkip] = useState(false), [ask, setAsk] = useState<{ s: State; at?: string; conflict?: boolean } | null>(null);
  const baseAt = useRef<string | null | undefined>(undefined), forceNext = useRef(false), lastSynced = useRef<string>('');
  useEffect(() => { start().then(r => {
    setAcct(r.acct); if (r.error) toast(r.error);
    baseAt.current = r.at ?? null;
    const d0 = restore(r.data), d = d0 && has(d0) ? d0 : null; // s: 이 기기 값(첫 렌더)
    if (!d) { if (r.fresh) toast(has(s) ? '계정에 저장했어요.' : '저장된 기록이 없어요. 샘물에서 가져오면 이 계정에 저장돼요.'); return; }
    if (r.fresh && has(s) && JSON.stringify(d) !== JSON.stringify(s)) { setAsk({ s: d, at: r.at }); return; }
    lastSynced.current = JSON.stringify(d);
    dispatch({ t: 'load', s: d });
    if (r.fresh && pageOf() === 'join') location.hash = '#/result'; // 시작 화면에서 불러오기를 눌렀으면 바로 결과로
  }); }, []);
  // 오류 창(원인·해결·바로 해결 버튼). retry: 다시 시도 버튼이 할 일(없으면 새로고침)
  const [oops, setOops] = useState<{ o: Oops; retry?: () => void } | null>(null);
  const save = (v: State, force = false) => {
    const serialized = JSON.stringify(v);
    const useForce = force || forceNext.current;
    if (!useForce && serialized === lastSynced.current) return;
    forceNext.current = false;
    push(v, baseAt.current, useForce).then(
      r => { lastSynced.current = serialized; if (r && 'at' in r) baseAt.current = r.at ?? null; },
      x => {
        const e = x as { status?: number; data?: unknown; at?: string };
        if (e.status === 409) {
          const remote = restore(e.data);
          if (remote && has(remote)) { setAsk({ s: remote, at: e.at, conflict: true }); return; }
        }
        if (e.status === 401) setAcct(null);
        setOops({ o: oopsOf(x), retry: () => save(v, useForce) });
      },
    );
  };
  useEffect(() => {
    if (!acct || ask || !has(s)) return;
    // 계정에 있던 학생과 다른 학번(체험 계정·다른 사람)을 불러왔으면 묻지 않고 덮어쓰지 않는다
    const saved: State | null = lastSynced.current && !forceNext.current ? JSON.parse(lastSynced.current) : null;
    if (saved?.me.sno && s.me.sno && saved.me.sno !== s.me.sno) { setAsk({ s: saved, at: baseAt.current ?? undefined }); return; }
    const t = setTimeout(() => save(s), 1500);
    return () => clearTimeout(t);
  }, [s, acct, ask]);

  // ── 데이터: 대학(상명 천안 고정) → 프로그램 카탈로그 ──
  const [univ, setUniv] = useState<Univ | null>(null), [ctx, setCtx] = useState<Ctx | null>(null), [err, setErr] = useState('');
  const failed = (e: unknown) => { console.error(e); setErr(String(e)); setOops({ o: oopsOf(e) }); };
  useEffect(() => { let off = false; setUniv(null); setCtx(null); setErr('');
    if (s.me.univ) loadUniv(s.me.univ).then(u => { if (!off) setUniv(u); }, failed);
    return () => { off = true; }; }, [s.me.univ]);
  useEffect(() => { // 학과·연도 기본값(데이터에 있는 값으로)
    if (!univ) return;
    const ps = primaries(univ), program = ps.some(p => p.id === s.me.program) ? s.me.program : ps[0]?.id ?? '';
    const year = s.me.year || yearsOf(univ, program)[0] || new Date().getFullYear();
    if (program !== s.me.program || year !== s.me.year) dispatch({ t: 'me', v: { program, year } });
  }, [univ, s.me.program, s.me.year]);
  const profile = useMemo(() => (univ && s.me.program && univ.programs[s.me.program] ? toProfile(s.me, univ) : null), [univ, s.me]);
  const progKey = profile?.programs.map(p => p.id).join() ?? '';
  useEffect(() => { let off = false;
    if (univ && profile) loadCtx(univ, profile.programs.map(p => p.id)).then(c => { if (!off) setCtx(c); }, failed);
    return () => { off = true; }; }, [univ, progKey]);
  const a = useMemo((): Audit | Error | null => {
    if (!ctx || !profile || ctx.univ !== univ) return null;
    try { return audit(profile, s.es, ctx); } catch (e) { console.error(e); return e as Error; }
  }, [ctx, profile, s.es, univ]);
  const auditOk = a instanceof Error ? null : a;

  // ── 화면 전환 ──
  const [page, setPage] = useState<Page>(pageOf);
  useEffect(() => { const on = () => setPage(pageOf()); on(); /* on(): 로그인에서 돌아오면 start()가 주소의 화면만 되돌리므로 한 번 다시 읽는다 */ addEventListener('hashchange', on); return () => removeEventListener('hashchange', on); }, []);
  useEffect(() => { document.title = page ? `${PAGES[page]} · 학점플래너` : '학점플래너 · 상명대 천안캠퍼스'; scrollTo(0, 0); }, [page]);

  // ── 알림 ──
  const [msg, setMsg] = useState(''), timer = useRef(0);
  const toast = (m: string) => { setMsg(m); clearTimeout(timer.current); timer.current = window.setTimeout(() => setMsg(''), 3200); };

  const props = { s, dispatch, univ, ctx, profile, a: auditOk, toast };
  // 위 알림 줄(오류·계정 기록·로그인 권유): 본문 폭에 맞춘 흰 카드
  const notice = 'relative mx-auto mt-4 flex w-[calc(100%-2rem)] max-w-5xl flex-wrap items-center gap-3 rounded-2xl border border-line bg-white px-4 py-3 text-[15px] shadow-card';
  return <>
    <nav className="sticky top-0 z-30 border-b border-line bg-white/95 backdrop-blur">
      <div className="mx-auto flex h-[52px] max-w-5xl items-center gap-6 px-4 md:h-(--nav) md:px-5">
        <a className="flex items-center gap-2 text-brand" href="#/"><AppMark className="size-7 md:size-8" /><b className="text-base font-extrabold tracking-tight md:text-lg">학점플래너</b></a>
        <ul className="ml-auto flex items-center gap-1 text-[15px]">
          {MENU.map(k => <li key={k} className="max-md:hidden"><a href={`#/${k}`} aria-current={k === page ? 'page' : undefined}
            className="rounded-lg px-3 py-2 text-foreground/80 transition hover:bg-brand-50 hover:text-brand aria-[current=page]:font-bold aria-[current=page]:text-brand">{PAGES[k]}</a></li>)}
          <li className="md:ml-3 md:border-l md:border-line md:pl-4">{s.me.name
            ? <a href="#/my" className="text-sm text-muted-foreground md:text-[15px]"><b className="font-bold text-brand">{s.me.name}</b>님</a>
            : <a href="#/join" aria-current={page === 'join' ? 'page' : undefined} className="text-sm font-semibold text-brand md:text-[15px]">시작하기</a>}</li>
        </ul>
      </div>
    </nav>
    <main
      key={page}
      className={cn(
        'min-h-[60vh] animate-in duration-200 fade-in-0',
        page === 'chat'
          ? 'max-md:flex max-md:h-[calc(100dvh-52px-var(--tab)-env(safe-area-inset-bottom))] max-md:min-h-0 max-md:flex-col max-md:overflow-hidden'
          : 'max-md:pb-[calc(var(--tab)+env(safe-area-inset-bottom))]',
      )}
    >
      {(err || (a instanceof Error && s.es.length > 0)) && <div className={cn(notice, 'border-l-4 border-l-bad')} role="alert">{err ? '정보를 불러오지 못했어요. 새로고침해 주세요.' : '졸업요건을 계산하지 못했어요. 새로고침해 주세요.'}</div>}
      {ask && <div className={notice} role="alert">
        <span className="min-w-[200px] flex-1">{ask.conflict ? '다른 기기에서 더 최신 기록이 저장됐어요' : '계정에 저장된 기록이 있어요'}{ask.at ? `(${new Date(ask.at).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })})` : ''}.</span>
        <span className="flex gap-2"><Button onClick={() => { baseAt.current = ask.at ?? null; lastSynced.current = JSON.stringify(ask.s); dispatch({ t: 'load', s: ask.s }); setAsk(null); }}>계정 기록 불러오기</Button>
          <Button variant="outline" onClick={() => { baseAt.current = ask.at ?? null; forceNext.current = true; setAsk(null); }}>이 기기 내용으로 저장</Button></span></div>}
      {/* 샘물에서 막 가져왔고 로그인 전이면 결과 화면 위에서 한 번 권한다 */}
      {page === 'result' && acct === null && !skip && nudge.shown() && <div className={notice}>
        <span className="min-w-[200px] flex-1 max-sm:pr-8">로그인하면 다른 기기에서도 이어서 볼 수 있어요.</span><LoginButtons className="max-sm:w-full" />
        <Button variant="ghost" size="icon-sm" className="text-muted-foreground max-sm:absolute max-sm:top-2 max-sm:right-2" aria-label="닫기" onClick={() => { nudge.off(); setSkip(true); }}><Icon id="x" className="size-4" /></Button></div>}
      {page === '' ? <HomePage start={s.es.length ? '#/result' : '#/join'} />
        : page === 'join' ? <JoinPage {...props} acct={acct} /> : page === 'result' ? <ResultPage {...props} /> : page === 'plan' ? <PlanPage {...props} /> : page === 'chat' ? <ChatPage key={chatKey} {...props} /> : page === 'record' ? <RecordPage {...props} />
        : page === 'my' ? <MyPage {...props} acct={acct} setAcct={setAcct} /> : page === 'admin' ? <AdminPage toast={toast} /> : <TermsPage />}
    </main>
    {/* 휴대폰: 주 메뉴를 아래 탭바로(Material 내비게이션 바·iOS 탭바, 3~5개 목적지) */}
    <nav className="fixed inset-x-0 bottom-0 z-30 flex h-[calc(var(--tab)+env(safe-area-inset-bottom))] border-t border-line bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden" aria-label="주 메뉴">
      {MENU.map(k => <a key={k} href={`#/${k}`} aria-current={k === page ? 'page' : undefined}
        className="flex flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-[#8b95a1] aria-[current=page]:font-bold aria-[current=page]:text-brand"><Icon id={k} className="size-6" />{TAB[k]}</a>)}</nav>
    <footer
      className={cn(
        'bg-[#2b2f33] px-4 pt-5 pb-5 text-center text-[13px] leading-relaxed text-[#aab0b8] max-md:pb-[calc(1.25rem+var(--tab)+env(safe-area-inset-bottom))]',
        page === 'chat' && 'max-md:hidden',
      )}
    >
      <a href="#/terms" className="underline underline-offset-2">이용안내</a> · 졸업요건 결과는 학교의 공식 판정이 아닙니다. 졸업 사정은 학과 사무실과 샘물에서 확인해 주세요.
      <p className="mt-2 text-xs">© 2026 Gyunam Moon. All rights reserved.<br />캠퍼스 사진과 학사 규정·공지 등 학교 자료의 권리는 상명대학교에 있습니다.</p></footer>
    <div role="status" aria-live="polite" className={cn('pointer-events-none fixed bottom-6 left-1/2 z-50 max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-xl bg-[#333B3D] px-4 py-2.5 text-sm text-white shadow-lift transition duration-300 ease-soft max-md:bottom-[calc(1rem+var(--tab)+env(safe-area-inset-bottom))]',
      msg ? 'translate-y-0 opacity-100' : 'translate-y-3 opacity-0')}>{msg}</div>
    <OopsDialog oops={oops?.o ?? null} retry={oops?.retry} onClose={() => setOops(null)} />
  </>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><ErrorBoundary><App /></ErrorBoundary></StrictMode>);
