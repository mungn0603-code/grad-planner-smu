// 학점 플래너 > 조기졸업·연계: 학·석사연계과정(평점 3.5)과 일반 조기졸업(평점 4.0) 자격 진단, 남은 학기 달성 가능성, 절차 안내.
import { Check, Info, AlertTriangle, XCircle } from 'lucide-react';
import type { Audit } from '../engine/audit.ts';
import { evaluateEarly, type EarlyCheckStatus, type EarlyEval } from '../engine/early.ts';
import type { Plan } from '../engine/plan.ts';
import type { Enrollment, Profile, Univ } from '../engine/types.ts';
import { gpaText, type Early, type PageProps } from './state.ts';
import { Opt } from './major.tsx';
import { Box, BoxTitle, Pill, PillToggle, Switch, cn, type Tone } from './ui.tsx';

export const defaultEarly = (u: Univ): Early => ({
  on: false,
  kind: 'bsms',
  sem: u.policy.early?.sems.includes(7) ? 7 : (u.policy.early?.sems[0] ?? 7),
});

export const earlyLabel = (e: Early) => `${e.kind === 'bsms' ? '학·석사연계' : '일반 조기졸업'} · ${e.sem}학기`;

const STATUS_BADGE: Record<EarlyEval['status'], [string, Tone]> = {
  ready: ['조건 충족', 'ok'],
  possible: ['도전 가능', 'brand'],
  hard: ['보완 필요', 'warn'],
  blocked: ['대상 아님', 'bad'],
};

const CHECK_TONE: Record<EarlyCheckStatus, [string, Tone]> = {
  ok: ['충족', 'ok'],
  warn: ['보완 필요', 'warn'],
  bad: ['미달', 'bad'],
  info: ['안내', 'brand'],
};

export function EarlyBox({
  s, dispatch, univ, profile, es, a, plan, busy,
}: Pick<PageProps, 's' | 'dispatch'> & {
  univ: Univ;
  profile: Profile;
  es: Enrollment[];
  a: Audit;
  plan?: Pick<Plan, 'lb' | 'capacity' | 'unmet' | 'fut' | 'sea'>;
  busy: boolean;
}) {
  const ep = univ.policy.early;
  if (!ep) return <Box className="text-sm text-muted-foreground">이 학교의 조기졸업 기준 정보가 아직 없어요.</Box>;

  const cur: Early = s.early ?? defaultEarly(univ);
  const set = (v: Partial<Early>) => dispatch({ t: 'opt', v: { early: { ...cur, ...v } } });
  const ev = evaluateEarly(profile, es, a, univ.policy, { kind: cur.kind, targetSem: cur.sem }, plan);
  if (!ev) return null;

  const stale = busy ? 'opacity-55' : '';
  const [badgeText, badgeTone] = STATUS_BADGE[ev.status];

  return <>
    <Box className="py-1 max-sm:py-1">
      <Opt label="제도">
        <div className="flex flex-wrap gap-2">
          <PillToggle on={cur.kind === 'bsms'} set={() => set({ kind: 'bsms' })}>
            학·석사연계 ({ep.bsms.earlyGpaMin.toFixed(1)})
          </PillToggle>
          <PillToggle on={cur.kind === 'general'} set={() => set({ kind: 'general' })}>
            일반 조기졸업 ({ep.general.gpaMin.toFixed(1)})
          </PillToggle>
        </div>
        <p className="mt-1.5 text-[13px] text-muted-foreground">
          {cur.kind === 'bsms'
            ? '일반대학원 진학 조건 · 평점 기준이 낮아요.'
            : '대학원 진학 무관 · 평점 기준이 높고 별도 신청 필요해요.'}
        </p>
      </Opt>
      <Opt label="목표 학기">
        <div className="flex flex-wrap gap-2">
          {ep.sems.map(sem => (
            <PillToggle key={sem} on={cur.sem === sem} set={() => set({ sem })}>
              {sem}학기 졸업
            </PillToggle>
          ))}
        </div>
      </Opt>
      <Opt label="학점 추천">
        <label className="inline-flex items-center gap-2.5 text-[15px]">
          <Switch on={cur.on} set={v => set({ on: v })} label="학기 계획에 조기졸업 목표 반영" />
          학기 계획에 조기졸업 목표 반영
        </label>
      </Opt>
    </Box>

    {/* 종합 진단 요약 */}
    <Box className={cn('grid gap-4 p-5 transition-opacity max-sm:p-4', stale)}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={badgeTone}>{badgeText}</Pill>
            <span className="text-sm font-semibold text-muted-foreground">{earlyLabel(cur)}</span>
          </div>
          <p className="text-[17px] font-bold leading-snug text-foreground">{ev.headline}</p>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile k="현재 학기" v={`${ev.nowSem}학기`} />
        <Tile k="평점평균" v={ev.gpa != null ? `${gpaText(ev.gpa)} / ${ev.needGpa.toFixed(1)}` : '—'} highlight={ev.gpa != null && Math.floor(ev.gpa * 100 + 1e-9) / 100 >= ev.needGpa} />
        <Tile k="전공 평점" v={ev.majorGpa != null ? `${gpaText(ev.majorGpa)}${ev.needMajorGpa ? ` / ${ev.needMajorGpa.toFixed(1)}` : ''}` : '—'} />
        <Tile k="취득 학점" v={`${ev.doneCr}학점`} sub={ev.totalCr > ev.doneCr ? `수강·계획 포함 ${ev.totalCr}` : undefined} />
      </dl>
    </Box>

    {/* 요건별 상세 점검 */}
    <Box className={cn('grid gap-1 transition-opacity', stale)}>
      <BoxTitle>요건별 확인</BoxTitle>
      <ul className="grid">
        {ev.checks.map(c => {
          const [txt, tone] = CHECK_TONE[c.status];
          return (
            <li key={c.id} className="grid gap-1 border-t border-line-2 py-3 first:border-t-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <StatusIcon status={c.status} />
                  <span className="font-semibold text-foreground">{c.label}</span>
                </div>
                <Pill tone={tone}>{txt}</Pill>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-0.5 pl-6 text-[13px] text-muted-foreground tabular-nums">
                <span>기준: <b className="font-semibold text-foreground">{c.need}</b></span>
                <span>내 현황: <b className="font-semibold text-foreground">{c.have}</b></span>
              </div>
              {c.detail && <p className="pl-6 text-[13.5px] leading-relaxed text-muted-foreground">{c.detail}</p>}
            </li>
          );
        })}
      </ul>
    </Box>

    {/* 준비 절차 체크리스트 & 주의사항 */}
    <Box className="grid gap-3">
      <BoxTitle>준비 절차</BoxTitle>
      <ol className="grid gap-1.5 pl-5 text-[14.5px] leading-snug list-decimal text-foreground">
        {ev.steps.map((step, i) => <li key={i}>{step}</li>)}
      </ol>
      <ul className="grid gap-1 rounded-xl bg-slate-50 px-4 py-2.5 text-[13px] leading-snug list-disc pl-8 text-muted-foreground">
        {ev.notes.map((n, i) => <li key={i}>{n}</li>)}
      </ul>
    </Box>

    <p className="px-1 text-[13px] text-muted-foreground">
      공식 자격과 일정은 샘물·대학원 공지에서 확인해 주세요.
    </p>
  </>;
}

function Tile({ k, v, sub, highlight }: { k: string; v: string; sub?: string; highlight?: boolean }) {
  return (
    <div className={cn('flex flex-col gap-0.5 rounded-xl px-3.5 py-3', highlight ? 'bg-ok-bg/60' : 'bg-slate-50')}>
      <dt className="text-[12.5px] text-muted-foreground">{k}</dt>
      <dd className="text-[16px] font-extrabold tabular-nums text-foreground">{v}</dd>
      {sub && <span className="text-[11.5px] text-muted-foreground tabular-nums">{sub}</span>}
    </div>
  );
}

function StatusIcon({ status }: { status: EarlyCheckStatus }) {
  if (status === 'ok') return <Check className="size-4 shrink-0 text-ok" strokeWidth={2.4} />;
  if (status === 'bad') return <XCircle className="size-4 shrink-0 text-bad" />;
  if (status === 'warn') return <AlertTriangle className="size-4 shrink-0 text-warn" />;
  return <Info className="size-4 shrink-0 text-brand" />;
}
