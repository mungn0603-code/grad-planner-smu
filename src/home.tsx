// 홈(시작 화면)과 이용안내(샘물 가져오기 동의 내용과 같음). 홈은 왼쪽 소개 판 + 오른쪽 시작 카드(넓은 화면), 휴대폰은 한 화면에 들어오게 줄인다
import type { ReactNode } from 'react';
import { ArrowRight, CalendarRange, Calculator, Loader2, ShieldCheck } from 'lucide-react';
import { Page, AppMark, Box, BoxTitle } from './ui.tsx';

// 체험 계정(README '체험하기'와 같은 시연용 기록). 누르면 샘물 가져오기 화면에서 바로 불러온다(join.tsx demo)
export const DEMOS = [['1001', '22학번', '마이크로전공'], ['1002', '26학번', '일반편입'], ['1003', '22학번', '제2전공'], ['1004', '24학번', '유학생']] as const;
export const demo = (id: string) => { try { sessionStorage.setItem('demo', id); } catch { /* 저장 불가 */ } location.hash = '#/join'; };

// 소개 판: 천안캠퍼스 사진 + 남색 막(ADR 0042). full: 기능 목록까지(넓은 화면 홈)
export function BrandPanel({ full }: { full?: boolean }) {
  const feats: [ReactNode, string][] = [[<Calculator className="size-5" />, '졸업까지 남은 학점을 한눈에'], [<CalendarRange className="size-5" />, '남은 학기마다 들을 과목 추천']];
  // 바탕: 천안캠퍼스 사진 위에 남색 막(예전 시작 화면과 같은 농도, 아래 안내 글이 읽히게 아래로 갈수록 진하게). 사진은 public/campus.jpg(0032에서 유지 결정)
  return <div className="relative flex flex-col overflow-hidden rounded-2xl bg-cover bg-[center_40%] p-5 text-white md:p-10"
    style={{ backgroundImage: 'linear-gradient(180deg, rgba(10,24,96,.42) 0%, rgba(10,24,96,.55) 50%, rgba(8,20,79,.88) 100%), url(campus.jpg)' }}>
    <a href="#/" className="hidden items-center gap-2 text-white md:flex"><AppMark className="size-8 rounded-[9px] ring-1 ring-white/25" /><b className="text-lg tracking-tight">학점플래너</b></a>
    <span className="inline-flex w-fit items-center rounded-full bg-white/12 px-3 py-1 text-xs font-semibold text-white/90 ring-1 ring-white/20 md:mt-12">
      상명대 천안캠퍼스 · 2022~2026학번</span>
    <h1 className="mt-3 text-[28px] leading-[1.2] font-extrabold tracking-[-0.03em] md:mt-5 md:text-[44px]">졸업까지,<br />편하게, 생각대로.</h1>
    <p className="mt-2 text-[15px] text-white/75 md:mt-4 md:text-base">남은 학점과 학기 계획을 한 번에 확인해요.</p>
    {full && <ul className="mt-10 hidden flex-col gap-4 md:flex">{feats.map(([ic, t]) => <li key={t} className="flex items-center gap-3 text-[15px] text-white/90">
      <span className="grid size-10 place-items-center rounded-xl bg-white/12 ring-1 ring-white/15">{ic}</span>{t}</li>)}</ul>}
    <div className={'mt-4 flex items-start gap-3 rounded-xl bg-white/10 p-3.5 text-[13px] leading-snug text-white/85 ring-1 ring-white/15 ' + (full ? 'md:mt-auto' : 'md:mt-10')}>
      <ShieldCheck className="mt-px size-5 shrink-0 text-emerald-300" />
      <span><b className="font-semibold text-white">샘물 비밀번호는 저장하지 않아요.</b><br />로그인하지 않으면 기록은 이 기기에만 남아요.</span></div>
  </div>;
}

export function HomePage({ start }: { start: string }) {
  const back = start !== '#/join';
  return <div className="flex min-h-[calc(100dvh-52px-58px)] items-center bg-page px-4 py-3 md:min-h-[calc(100dvh-var(--nav)-56px)] md:py-12">
    <div className="mx-auto grid w-full max-w-5xl gap-3 md:grid-cols-[1.1fr_1fr] md:gap-3 md:rounded-[28px] md:border md:border-line md:bg-white md:p-3 md:shadow-[0_24px_60px_rgba(14,32,127,0.10)]">
      <BrandPanel full />
      <div className="flex flex-col justify-center rounded-2xl border border-line bg-white p-5 shadow-[0_2px_8px_rgba(0,0,0,0.03)] md:border-0 md:p-10 md:shadow-none">
        <h2 className="text-[22px] font-extrabold tracking-[-0.03em] text-gray-900 md:text-[28px]">{back ? '다시 오셨네요' : '시작해 볼까요?'}</h2>
        <p className="mt-1 mb-4 text-[15px] md:mt-1.5 md:mb-6 text-slate-500">{back ? '저장된 기록으로 바로 이어서 볼 수 있어요.' : '샘물 학번과 비밀번호로 수강 기록을 가져와요.'}</p>
        <a href={start} className="group flex h-[52px] items-center justify-center gap-2 rounded-xl bg-brand text-base font-bold text-white shadow-[0_8px_20px_rgba(14,32,127,0.22)] transition hover:bg-brand-d active:scale-[.99]">
          {back ? '내 졸업요건 보기' : '샘물로 시작하기'}<ArrowRight className="size-[18px] transition group-hover:translate-x-0.5" /></a>
        <div className="my-4 flex items-center gap-3 text-xs md:my-6 font-medium text-slate-400"><span className="h-px flex-1 bg-line" />샘물 계정 없이 체험하기<span className="h-px flex-1 bg-line" /></div>
        <DemoGrid />
      </div>
    </div>
  </div>;
}

// 체험 계정 버튼 넷(2×2). onPick이 없으면 샘물 가져오기 화면으로 넘어가 불러온다
export const DemoGrid = ({ onPick, busy }: { onPick?: (id: string) => void; busy?: string }) =>
  <div className="grid grid-cols-2 gap-2">{DEMOS.map(([id, y, k]) =>
    <button key={id} type="button" disabled={!!busy} onClick={() => (onPick ?? demo)(id)}
      className="flex flex-col items-start gap-0.5 rounded-xl border border-line bg-slate-50 px-3.5 py-2.5 text-left transition hover:border-brand/40 hover:bg-brand-50 disabled:opacity-60">
      <span className="flex w-full items-center justify-between text-sm font-bold text-brand tabular-nums">{id}{busy === id && <Loader2 className="size-4 animate-spin" />}</span>
      <span className="w-full truncate text-xs text-slate-500">{y} · {k}</span></button>)}</div>;

// 이용 목적과 처리하는 항목(이용안내·샘물 가져오기 동의). 약관만 격식체
const H = ({ children }: { children: ReactNode }) => <h3 className="mt-4 mb-1 text-sm font-semibold text-foreground first:mt-0">{children}</h3>;
export const TERMS = <div className="rounded-xl border border-line bg-slate-50 px-5 py-4 text-sm leading-relaxed text-[#333B3D] [&_p]:mb-1.5">
  <H>1. 이용 목적</H>
  <p>졸업요건과 SM-CDR 트랙 인증 충족 여부를 확인하고, 남은 학기 계획을 짜는 데만 사용합니다. 수강 기록이 없는 학기는 휴학으로 보고 계산하며, 마이페이지에서 고칠 수 있습니다.</p>
  <H>2. 가져오는 정보</H>
  <ul className="flex list-disc flex-col gap-1 pl-5">
    <li>학번, 이름, 학과, 입학구분, 다전공·부전공·마이크로전공, 유학생 여부</li>
    <li>이수한 과목과 이번 학기 수강 과목(학수번호, 과목명, 이수구분, 교양영역, 학점, 성적, 학기)</li>
    <li>전적대학 인정학점, 이수구분별 취득학점, 졸업 기준학점, 이번 학기 재수강 대상 과목</li>
    <li>SM-CDR 신청 트랙, 이수한 비교과 프로그램</li>
  </ul>
  <H>3. 비밀번호</H>
  <p>샘물 비밀번호는 로그인할 때 한 번만 사용하고 저장하지 않습니다.</p>
  <H>4. 가져오지 않는 정보</H>
  <p>샘물에서 이메일, 연락처, 생년월일 등은 가져오지 않습니다. 반복 로그인을 막기 위해 시도 횟수만 기록하며, 접속 IP와 학번은 알아볼 수 없는 값으로 바꿔 기록합니다. 방문 통계(본 화면, 기기·브라우저 종류, 국가)는 쿠키 없이 개인을 알아볼 수 없게 집계합니다.</p>
  <H>5. 로그인(선택)</H>
  <p>구글·카카오로 로그인하면 내 정보와 기록을 서울에 있는 서버에 저장해 다른 기기에서도 이어서 봅니다. 로그인 계정의 식별값과 이름(카카오는 닉네임)을 저장하며, 구글은 이메일과 프로필 사진 주소도 함께 저장됩니다. 탈퇴하면 서버에 저장한 정보를 바로 지웁니다.</p>
  <H>6. 학사 챗봇(선택)</H>
  <p>질문 내용은 답변을 만들기 위해 Google(미국), OpenRouter 및 AI 모델 제공사(미국), Cloudflare(글로벌)에 전달합니다. 졸업현황 포함에 동의하면 입학년도, 학과, 전공제도, 영역별 학점 요약, 평점도 함께 전달하며, 학번과 이름은 전달 항목에 넣지 않습니다.</p>
  <p>답변 개선을 위해 질문 내용, 학과, 입학년도, 답변 평가를 저장합니다. 학점 요약과 평점은 저장하지 않습니다. 질문에 이름, 연락처 등 개인정보를 적지 않도록 주의해 주세요.</p>
  <p className="mt-3 text-muted-foreground">상명대학교 천안캠퍼스 2022~2026학번 교육과정을 기준으로 합니다.</p>
</div>;

export function TermsPage() {
  return <Page title="이용안내" narrow>
    <Box><BoxTitle>개인정보 수집·이용</BoxTitle>{TERMS}
      <p className="mt-4 text-sm text-muted-foreground">졸업요건 결과는 학교의 공식 판정이 아닙니다. 졸업 사정은 학과 사무실과 샘물에서 확인해 주세요.</p></Box>
  </Page>;
}
