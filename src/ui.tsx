// 여러 화면이 같이 쓰는 부품(ADR 0040). shadcn/ui(src/components/ui) 위에 이 앱의 모양을 입힌다:
// 카드, 상태·이수구분 뱃지, 입력 칸 묶음, 탭 고르기, 스위치, 아이콘, 불러오는 중, 빈 화면, 접기, 화면 틀, 창, 로그인 버튼, 밀어서 담기·빼기
import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { cn } from 'cn';
import { ArrowLeftRight, Calculator, CalendarRange, Check, ChevronRight, ListChecks, MessageSquare, UserRound, X, type LucideIcon } from 'lucide-react';
import type { Univ } from '../engine/types.ts';
import { grp } from './state.ts';
import { login } from './account.ts';
import { Button } from '@/components/ui/button';
import { Switch as SwitchBase } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Toggle } from '@/components/ui/toggle';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';

export { cn };

// 흰 카드(16~20px 모서리, 옅은 그림자)
export const Box = ({ className, ...p }: ComponentProps<'section'>) =>
  <section className={cn('rounded-2xl border border-line bg-white p-6 shadow-card max-sm:p-5', className)} {...p} />;
// 카드 안 작은 제목
export const BoxTitle = ({ className, ...p }: ComponentProps<'h2'>) =>
  <h2 className={cn('mb-4 flex flex-wrap items-baseline gap-2 text-[17px] font-bold tracking-tight', className)} {...p} />;

// 상태 알약 뱃지: 부족(bad)·입력 필요(warn)·충족(ok)
export type Tone = 'ok' | 'bad' | 'warn' | 'muted' | 'brand';
const TONE: Record<Tone, string> = { ok: 'bg-ok-bg text-ok', bad: 'bg-bad-bg text-bad', warn: 'bg-warn-bg text-warn', muted: 'bg-muted text-muted-foreground', brand: 'bg-brand-50 text-brand' };
export const Pill = ({ tone = 'muted', className, children }: { tone?: Tone; className?: string; children: ReactNode }) =>
  <span className={cn('inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-semibold whitespace-nowrap', TONE[tone], className)}>{children}</span>;

// 이수구분 뱃지. 색은 state.ts grp(주전공 파랑 쪽, 교양 회청 쪽, 일선 회색)
const CAT: Record<string, string> = {
  js: 'bg-cat-js-bg text-cat-js', jd: 'bg-cat-jd-bg text-cat-jd', jp: 'bg-cat-jp-bg text-cat-jp', gp: 'bg-cat-gp-bg text-cat-gp', gs: 'bg-cat-gs-bg text-cat-gs',
  il: 'bg-cat-il-bg text-cat-il', m2: 'bg-cat-m2-bg text-cat-m2', mn: 'bg-cat-mn-bg text-cat-mn', md: 'bg-cat-md-bg text-cat-md', tc: 'bg-cat-tc-bg text-cat-tc', etc: 'bg-cat-etc-bg text-cat-etc',
};
export const Cat = ({ u, c }: { u: Univ; c: string }) =>
  <span className={cn('inline-flex h-[22px] shrink-0 items-center rounded-full px-2 text-xs font-semibold', CAT[grp(u, c)] ?? CAT.etc)}>{c}</span>;
// 학기 카드 과목 줄 왼쪽의 이수구분 색 띠(플래너)
const STRIPE: Record<string, string> = {
  js: 'shadow-[inset_3px_0_0_var(--color-cat-js)]', jd: 'shadow-[inset_3px_0_0_var(--color-cat-jd)]', jp: 'shadow-[inset_3px_0_0_#60A6EB]', gp: 'shadow-[inset_3px_0_0_var(--color-cat-gp)]',
  gs: 'shadow-[inset_3px_0_0_#8C9BB5]', il: 'shadow-[inset_3px_0_0_#B3BAC6]', m2: 'shadow-[inset_3px_0_0_var(--color-cat-m2)]', mn: 'shadow-[inset_3px_0_0_#7FA9DA]',
  md: 'shadow-[inset_3px_0_0_#9DC6F2]', tc: 'shadow-[inset_3px_0_0_#6B747D]', etc: 'shadow-[inset_3px_0_0_#C2C8D0]',
};
export const stripe = (u: Univ | null, c?: string) => (u && c ? STRIPE[grp(u, c)] ?? STRIPE.etc : '');
// 학기 카드 안 과목 줄(플래너·이수 현황): 줄, 누르는 칸, 과목명, 학점, 아래 줄(이수구분·상태), 펼친 고치기 칸
export const CR = {
  row: 'border-t border-line-2 px-5 py-3 transition-colors first:border-t-0 max-sm:px-4',
  open: 'bg-brand-50/60',
  btn: 'grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1.5 text-left',
  name: 'font-semibold [overflow-wrap:anywhere]',
  cr: "text-sm font-bold tabular-nums after:ml-px after:text-xs after:font-medium after:text-muted-foreground after:content-['학점']",
  meta: 'col-span-2 flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground',
  alts: 'mt-3 flex flex-wrap items-center gap-1.5 border-t border-dashed border-line pt-3 animate-in fade-in-0',
};
// 학기 카드(머리 + 과목 줄)
export const TermCard = ({ className, ...p }: ComponentProps<'section'>) =>
  <section className={cn('overflow-hidden rounded-2xl border border-line bg-white shadow-card', className)} {...p} />;

// 이름·값 두 칸 표(가져온 정보 확인·마이페이지 학적)
export const InfoTable = ({ children, className }: { children: ReactNode; className?: string }) =>
  <table className={cn('w-full text-[15px] [&_ol]:list-decimal [&_ol]:pl-5 [&_td]:border-b [&_td]:border-line-2 [&_td]:py-3 [&_td]:align-top [&_td:first-child]:w-28 [&_td:first-child]:pr-3 [&_td:first-child]:whitespace-nowrap [&_td:first-child]:text-muted-foreground [&_tr:last-child_td]:border-0', className)}><tbody>{children}</tbody></table>;
// 데이터 표(과목 목록): 머리 회색(세로로 밀어도 고정), 줄 구분선, 가로·세로로 넘치면 표 안에서 밀기
export const DataTable = ({ head, children, className }: { head: ReactNode[]; children: ReactNode; className?: string }) =>
  <div className={cn('max-h-[60dvh] overflow-auto rounded-xl border border-line', className)}><table className="w-full text-sm tabular-nums [&_td]:border-t [&_td]:border-line-2 [&_td]:px-3 [&_td]:py-2.5 [&_td]:text-center [&_td]:whitespace-nowrap [&_tbody_tr:hover]:bg-brand-50/50">
    <thead className="sticky top-0 z-1 bg-slate-50 text-[13px] text-muted-foreground"><tr>{head.map((h, i) => <th key={i} className="px-3 py-2.5 font-semibold whitespace-nowrap">{h}</th>)}</tr></thead><tbody>{children}</tbody></table></div>;
// 이름 + 입력 칸
export const Field = ({ label, hint, className, children }: { label: ReactNode; hint?: ReactNode; className?: string; children: ReactNode }) =>
  <label className={cn('flex min-w-0 flex-col gap-1.5 text-sm font-medium text-muted-foreground', className)}>{label}{hint && <small className="-mt-1 text-[13px] font-normal">{hint}</small>}{children}</label>;

// 켜고 끄는 알약 버튼(고른 트랙·휴학 학기·비교과 프로그램)
export const PillToggle = ({ on, set, children, className }: { on: boolean; set: (v: boolean) => void; children: ReactNode; className?: string }) =>
  <Toggle variant="pill" pressed={on} onPressedChange={set} className={cn('h-9 px-3.5 text-[14px] font-medium', className)}>{children}</Toggle>;
// 고른 것을 보여 주고 누르면 빼는 알약
export const Chip = ({ children, sub, onRemove, label }: { children: ReactNode; sub?: ReactNode; onRemove: () => void; label: string }) =>
  <button type="button" onClick={onRemove} aria-label={label}
    className="group inline-flex h-9 items-center gap-1.5 rounded-full border border-brand/30 bg-brand-50 pr-2.5 pl-3.5 text-[14px] font-semibold text-brand transition hover:border-brand/60">
    {children}{sub && <small className="text-xs font-medium opacity-70">{sub}</small>}<X className="size-3.5 opacity-60 group-hover:opacity-100" /></button>;

// 밀어서 담기·빼기: 과목 줄을 왼쪽으로 밀면 오른쪽에서 버튼 하나가 들어온다. 줄은 움직이지 않아 짧은 과목명도 가려지지 않는다. 터치에서만 밀리고,
// 같은 동작은 줄을 눌러 여는 칸에도 둔다(밀기만으로 숨기지 않는다, docs/decisions/0034). 세로 스크롤과 겹치지 않게 먼저 움직인 방향으로 정한다
const SW = 76;
export function Swipe({ label, tone, onAct, children }: { label: string; tone: 'add' | 'del'; onAct: () => void; children: ReactNode }) {
  const [x, setX] = useState(0), g = useRef<{ x0: number; y0: number; dx: number; dir?: 'h' | 'v' } | null>(null), moved = useRef(false);
  const end = () => { const s = g.current; g.current = null; if (s?.dir === 'h') setX(s.dx < -SW / 2 ? -SW : 0); };
  return <div className="relative overflow-hidden">
    <button type="button" tabIndex={-1} aria-hidden={!x} onClick={() => { setX(0); onAct(); }}
      className={cn('absolute inset-y-0 right-0 z-1 w-[76px] text-sm font-semibold text-white transition-transform duration-200 ease-soft', tone === 'del' ? 'bg-bad' : 'bg-brand', !x && 'invisible')}
      style={{ transform: `translateX(${SW + x}px)`, transition: g.current?.dir === 'h' ? 'none' : undefined }}>{label}</button>
    <div className="touch-pan-y"
      onPointerDown={e => { if (e.pointerType === 'mouse') return; moved.current = false; g.current = { x0: e.clientX - x, y0: e.clientY, dx: x }; }}
      onPointerMove={e => { const s = g.current; if (!s) return; const dx = e.clientX - s.x0, dy = e.clientY - s.y0;
        if (!s.dir) { if (Math.abs(dx - x) < 8 && Math.abs(dy) < 8) return; s.dir = Math.abs(dx - x) > Math.abs(dy) ? 'h' : 'v'; if (s.dir === 'h') { moved.current = true; e.currentTarget.setPointerCapture(e.pointerId); } }
        if (s.dir === 'h') { s.dx = Math.max(-SW, Math.min(0, dx)); setX(s.dx); } }}
      onPointerUp={end} onPointerCancel={end}
      onClickCapture={e => { if (moved.current || x) { e.stopPropagation(); e.preventDefault(); moved.current = false; if (x) setX(0); } }}>
      {children}
    </div>
  </div>;
}

// 탭 고르기(값 하나)
export function Seg<T extends string>({ items, value, onChange, label }: { items: [T, string][]; value: T; onChange: (v: T) => void; label?: string }) {
  return <Tabs value={value} onValueChange={v => onChange(v as T)}><TabsList aria-label={label} className="w-full">
    {items.map(([v, l]) => <TabsTrigger key={v} value={v}>{l}</TabsTrigger>)}</TabsList></Tabs>;
}
export const Switch = ({ on, set, label }: { on: boolean; set: (v: boolean) => void; label: string }) =>
  <SwitchBase checked={on} onCheckedChange={set} aria-label={label} />;

// 아이콘은 lucide 하나로. 탭바·메뉴는 화면 이름(result·plan·record·my)으로 부른다
const ICONS: Record<string, LucideIcon> = { x: X, check: Check, right: ChevronRight, swap: ArrowLeftRight, result: Calculator, plan: CalendarRange, chat: MessageSquare, record: ListChecks, my: UserRound };
export const Icon = ({ id, className }: { id: string; className?: string }) => { const I = ICONS[id] ?? X; return <I className={className} aria-hidden="true" />; };

// 기다리는 동안 요약 카드 모양(큰 숫자·막대·줄)을 미리 그려 둔다
export const Loading = () => <Box role="status" aria-label="불러오는 중" className="grid gap-3.5">
  <Skeleton className="h-10 w-[28%]" /><Skeleton className="h-2" /><Skeleton className="h-3.5 w-3/5" /><Skeleton className="h-3.5 w-[45%]" /><Skeleton className="h-3.5 w-[70%]" /></Box>;
// 수강 기록이 없을 때의 빈 화면(로그인 전 계산기·플래너·이수 현황 공통)
export const Empty = ({ children }: { children?: ReactNode }) => <Box className="flex flex-col items-center gap-4 py-12 text-center">
  <p className="text-muted-foreground">아직 수강 기록이 없어요.</p>{children ?? <Button asChild size="lg"><a href="#/join">샘물에서 가져오기</a></Button>}</Box>;
export const Caret = ({ className }: { className?: string }) => <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-200', className)} aria-hidden="true" />;

// 닫힌 채로 시작하는 접기. 안의 내용은 열 때 그린다(관련 과목처럼 무거운 목록)
export function Fold({ title, className, children }: { title: ReactNode; className?: string; children: ReactNode }) {
  return <Collapsible className={cn('group/fold border-t border-line-2', className)}>
    <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 py-3 text-left text-[15px] font-semibold hover:text-brand">
      <span className="min-w-0">{title}</span><Caret className="group-data-[state=open]/fold:rotate-90" /></CollapsibleTrigger>
    <CollapsibleContent className="pb-4 data-open:animate-in data-open:fade-in-0">{children}</CollapsibleContent>
  </Collapsible>;
}

// 화면 틀: 큰 제목 + 한 줄 설명 + 본문
export function Page({ title, sub, narrow, children }: { title: string; sub?: ReactNode; narrow?: boolean; children: ReactNode }) {
  return <div className={cn('mx-auto w-full px-4 pt-6 pb-16 md:px-5 md:pt-8', narrow ? 'max-w-2xl' : 'max-w-5xl')}>
    <header className="mb-5 md:mb-6"><h1 className="text-2xl font-extrabold tracking-[-0.03em] md:text-[28px]">{title}</h1>
      {sub && <p className="mt-1 text-[15px] text-muted-foreground">{sub}</p>}</header>
    {children}
  </div>;
}

// 창(휴대폰은 아래에서 올라오는 시트). Esc·바깥 누르기로 닫힘
export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode }) {
  return <Dialog open={open} onOpenChange={o => { if (!o) onClose(); }}>
    <DialogContent><DialogHeader><DialogTitle className="text-lg font-bold">{title}</DialogTitle><DialogDescription className="sr-only">{title}</DialogDescription></DialogHeader>{children}</DialogContent>
  </Dialog>;
}

// 되돌리기 어려운 일(로그아웃·탈퇴) 전에 묻는 창. trigger를 누르면 열린다
export const Confirm = ({ trigger, title, desc, action, onAction, danger }: { trigger: ReactNode; title: string; desc: string; action: string; onAction: () => void; danger?: boolean }) =>
  <AlertDialog><AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
    <AlertDialogContent><AlertDialogHeader><AlertDialogTitle className="text-lg font-bold">{title}</AlertDialogTitle><AlertDialogDescription className="text-[15px]">{desc}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>취소</AlertDialogCancel><AlertDialogAction className={danger ? 'bg-bad hover:bg-bad/90' : undefined} onClick={onAction}>{action}</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
  </AlertDialog>;

// 오류 창(ADR 0048): 숫자 코드·파일 경로 대신 원인 한 줄 + 해결 한 줄 + 바로 해결 버튼. act: login 다시 로그인, reload 새로고침, retry 다시 시도
export type Oops = { why: string; fix: string; act: 'login' | 'reload' | 'retry' };
export function oopsOf(x: unknown): Oops {
  const st = (x as { status?: number } | null)?.status ?? 0;
  if (st === 401) return { why: '로그인 시간이 지나서 작업이 멈췄어요.', fix: '다시 로그인하면 방금 보던 화면으로 돌아갈 수 있어요.', act: 'login' };
  if (st === 403) return { why: '이 계정으로는 할 수 없는 작업이에요.', fix: '다른 계정으로 로그인해 주세요.', act: 'login' };
  if (st === 404) return { why: '찾으려는 정보가 지금 목록에 없어요.', fix: '새로고침한 뒤 다시 찾아 주세요.', act: 'reload' };
  if (x instanceof TypeError || st >= 500) return { why: '일시적인 서버 연결 문제로 작업하지 못했어요.', fix: '인터넷 연결을 확인한 뒤 잠시 후 다시 눌러 주세요.', act: 'retry' };
  return { why: '작업을 끝내지 못했어요.', fix: '잠시 후 다시 시도해 주세요.', act: 'retry' };
}
// retry가 없으면 다시 시도 = 새로고침
export const OopsDialog = ({ oops, onClose, retry }: { oops: Oops | null; onClose: () => void; retry?: () => void }) =>
  <AlertDialog open={!!oops} onOpenChange={o => { if (!o) onClose(); }}>
    <AlertDialogContent>{oops && <>
      <AlertDialogHeader><AlertDialogTitle className="text-lg font-bold">{oops.why}</AlertDialogTitle><AlertDialogDescription className="text-[15px]">{oops.fix}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>닫기</AlertDialogCancel>
        {oops.act === 'login' ? <LoginButtons /> : <AlertDialogAction onClick={() => { onClose(); if (oops.act === 'retry' && retry) retry(); else location.reload(); }}>{oops.act === 'retry' ? '다시 시도' : '새로고침'}</AlertDialogAction>}
      </AlertDialogFooter></>}</AlertDialogContent>
  </AlertDialog>;

// 구글·카카오 로그인 버튼(ADR 0029). 마이페이지 계정 칸·시작 화면·계산기 위 권유에서 같이 쓴다
export const LoginButtons = ({ className }: { className?: string }) => <span className={cn('flex gap-2', className)}>
  <Button variant="outline" className="flex-1 gap-2" onClick={() => login('google')}><GoogleMark />구글</Button>
  <Button className="flex-1 gap-2 bg-[#FEE500] text-black/85 hover:bg-[#F5DC00]" onClick={() => login('kakao')}><KakaoMark />카카오</Button></span>;
// 각 회사의 로그인 버튼 안내에 맞춘 표시(구글 G, 카카오 말풍선)
const GoogleMark = () => <svg viewBox="0 0 48 48" width="16" height="16" aria-hidden="true">
  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" /></svg>;
const KakaoMark = () => <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="#000" d="M12 3C6.48 3 2 6.52 2 10.86c0 2.8 1.86 5.26 4.66 6.65l-.95 3.48c-.08.3.26.54.52.37l4.15-2.75c.53.07 1.07.11 1.62.11 5.52 0 10-3.52 10-7.86S17.52 3 12 3z" /></svg>;

// 앱 아이콘(진행 링 + 학사모, ADR 0041). 원본은 public/icon.svg 하나로 메뉴·소개 판·앱 아이콘이 같은 그림
export const AppMark = ({ className }: { className?: string }) => <img src="icon.svg" alt="" aria-hidden="true" className={cn('shrink-0', className)} />;

// 접고 펴는 카드 머리(요건 카드·학기 카드·후보 전공 비교). 열면 화살표가 아래를 본다
export { Collapsible, CollapsibleContent, CollapsibleTrigger };
