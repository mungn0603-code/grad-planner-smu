// 조기졸업·학석사연계과정 자격 진단 및 달성 분석.
// 학교별 기준 숫자(평점·학기·신청 학점·대학원 선수강 학점)는 policy.early에서만 읽는다.
import { gpaText, replaced, termOrd, type Audit, type Item } from './audit.ts';
import { regTerms, type Plan } from './plan.ts';
import type { EarlyPolicy, Enrollment, Policy, Profile } from './types.ts';

export type EarlyKind = 'bsms' | 'general';
export type EarlyCheckStatus = 'ok' | 'warn' | 'bad' | 'info';

export interface EarlyCheckItem {
  id: string;
  label: string;
  need: string;
  have: string;
  status: EarlyCheckStatus;
  detail?: string;
}

export interface EarlyEval {
  kind: EarlyKind;
  targetSem: number;
  status: 'ready' | 'possible' | 'hard' | 'blocked';
  headline: string;
  nowSem: number;
  gpa?: number;
  gpaCr: number;
  majorGpa?: number;
  majorGpaCr: number;
  doneCr: number;
  totalCr: number;
  needGpa: number;
  needMajorGpa?: number;
  reqAvgGpa?: number;
  remCr: number;
  maxScale: number;
  checks: EarlyCheckItem[];
  steps: string[];
  notes: string[];
}

// 전공 평점 계산: 총 평점(audit.ts gpa)과 동일한 기준(편입·교류·계획·재수강 이전 제외)에 주전공('major') 태그 과목만 모은다
export function majorGpaOf(items: Item[], es: Enrollment[], scale: Record<string, number>): { gpa: number; cr: number } | undefined {
  const rep = replaced(items, es);
  let sum = 0, cr = 0;
  for (const it of items) {
    if (!it.tags.has('major')) continue;
    if (it.out && it.out !== 'fail' && it.out !== 'retake') continue;
    if (rep(it) || it.planned || it.cr <= 0) continue;
    const e = es[it.i];
    if (e?.src === 'transfer' || e?.src === 'exchange') continue;
    const g = e?.grade?.trim().toUpperCase();
    if (g == null || !(g in scale)) continue;
    sum += scale[g] * it.cr;
    cr += it.cr;
  }
  return cr > 0 ? { gpa: sum / cr, cr } : undefined;
}

// 현재 정규학기 순번(1~8+). 휴학 학기는 세지 않는다
function currentSemOrd(p: Profile): number {
  const seq = regTerms(p, 12);
  if (!p.now) return p.startSemester;
  const exact = seq.find(x => x.term === p.now);
  if (exact) return exact.ord;
  const past = seq.filter(x => termOrd(x.term) <= termOrd(p.now));
  return past.length ? past[past.length - 1].ord : p.startSemester;
}

// 목표 평점을 맞추기 위해 남은 학점에서 필요한 평균 평점
function requiredAvgGpa(curGpa: number, curCr: number, targetGpa: number, remCr: number): number | undefined {
  if (remCr <= 0) return undefined;
  return (targetGpa * (curCr + remCr) - curGpa * curCr) / remCr;
}

// 소수 둘째 자리 절사 비교(상명대 평점 표시 기준과 일치)
const floor2 = (v: number) => Math.floor(v * 100 + 1e-9) / 100;

export function evaluateEarly(
  profile: Profile,
  es: Enrollment[],
  a: Audit,
  policy: Policy,
  opts: { kind: EarlyKind; targetSem: number },
  plan?: Pick<Plan, 'lb' | 'capacity' | 'unmet' | 'fut' | 'sea'>,
): EarlyEval | null {
  const ep: EarlyPolicy | undefined = policy.early;
  if (!ep) return null;
  const scale = policy.gpa?.scale ?? {};
  const maxScale = Math.max(4.5, ...Object.values(scale));
  const nowSem = currentSemOrd(profile);
  const curGpa = a.gpa?.gpa;
  const gpaCr = a.gpa?.cr ?? 0;
  const maj = majorGpaOf(a.items, es, scale);

  // 취득 완료 학점(planned 제외) 및 계획·수강 중 포함 학점
  const validItems = a.items.filter(it => !it.out);
  const doneCr = +validItems.filter(it => !it.planned).reduce((s, it) => s + it.cr, 0).toFixed(1);
  const totalCr = +validItems.reduce((s, it) => s + it.cr, 0).toFixed(1);
  const remCr = plan ? Math.max(0, plan.lb) : Math.max(0, 130 - doneCr);

  const checks: EarlyCheckItem[] = [];
  let blocked = false;
  let hard = false;
  let needMore = false;

  const isBsms = opts.kind === 'bsms';
  const targetSem = opts.targetSem;
  const needGpa = isBsms
    ? (targetSem < 8 ? ep.bsms.earlyGpaMin : ep.bsms.normalGpaMin)
    : ep.general.gpaMin;
  const needMajorGpa = !isBsms && ep.general.majorGpaMin != null
    && (!ep.general.majorGpaFromYear || profile.catalogYear >= ep.general.majorGpaFromYear)
    ? ep.general.majorGpaMin
    : undefined;

  // 1. 입학 구분(일반 조기졸업은 편입 불가)
  if (!isBsms && ep.general.noTransfer && profile.admission !== 'freshman') {
    blocked = true;
    checks.push({
      id: 'admission',
      label: '입학 구분',
      need: '신입학',
      have: profile.admission === 'bachelor' ? '학사편입' : '편입학',
      status: 'bad',
      detail: '편입·재입학자는 신청할 수 없어요.',
    });
  }

  // 2. 목표 학기 및 신청 시기
  if (nowSem > targetSem) {
    blocked = true;
    checks.push({
      id: 'sem',
      label: '목표 학기',
      need: `${targetSem}학기 이내`,
      have: `현재 ${nowSem}학기`,
      status: 'bad',
      detail: `${targetSem}학기를 지났어요.`,
    });
  } else if (isBsms) {
    const [sMin, sMax] = ep.bsms.applySems;
    const inWindow = nowSem >= sMin && nowSem <= sMax;
    checks.push({
      id: 'sem',
      label: '신청 학기',
      need: `${sMin}~${sMax}학기`,
      have: `현재 ${nowSem}학기`,
      status: inWindow ? 'ok' : nowSem < sMin ? 'info' : 'warn',
      detail: nowSem < sMin ? `${sMin}학기부터 지원 가능` : undefined,
    });
  } else {
    const applyAt = targetSem - 1;
    checks.push({
      id: 'sem',
      label: '신청 시기',
      need: `${applyAt}학기 말 충족 → ${targetSem}학기 초 신청`,
      have: `현재 ${nowSem}학기`,
      status: 'info',
    });
  }

  // 3. 총 평점평균
  let reqAvgGpa: number | undefined;
  if (curGpa == null) {
    needMore = true;
    checks.push({
      id: 'gpa',
      label: '총 평점',
      need: `${needGpa.toFixed(1)} 이상`,
      have: '기록 없음',
      status: 'info',
    });
  } else {
    const g2 = floor2(curGpa);
    const okGpa = g2 >= needGpa;
    const okApply = isBsms ? g2 >= ep.bsms.applyGpaMin : okGpa;
    if (!okGpa) {
      needMore = true;
      reqAvgGpa = requiredAvgGpa(curGpa, gpaCr, needGpa, remCr);
      if (reqAvgGpa == null || reqAvgGpa > maxScale) hard = true;
    }
    let detail: string | undefined;
    if (!okGpa) {
      const gap = (needGpa - g2).toFixed(2);
      const tail = reqAvgGpa != null
        ? reqAvgGpa <= maxScale
          ? `남은 ${remCr}학점 평균 ${gpaText(reqAvgGpa)} 이상 필요`
          : '재수강으로 평점 보완 필요'
        : '';
      detail = isBsms && okApply
        ? `신청(${ep.bsms.applyGpaMin.toFixed(1)}) 충족 · 졸업까지 ${gap} 부족${tail ? ` (${tail})` : ''}`
        : `${gap} 부족${tail ? ` · ${tail}` : ''}`;
    }
    checks.push({
      id: 'gpa',
      label: '총 평점',
      need: isBsms ? `${needGpa.toFixed(1)} 이상 (신청 ${ep.bsms.applyGpaMin.toFixed(1)})` : `${needGpa.toFixed(1)} 이상`,
      have: `${gpaText(curGpa)}`,
      status: okGpa ? 'ok' : reqAvgGpa != null && reqAvgGpa <= maxScale ? 'warn' : 'bad',
      detail,
    });
  }

  // 4. 전공 평점평균 (일반 조기졸업 2021학번 이후)
  if (needMajorGpa != null) {
    if (!maj) {
      needMore = true;
      checks.push({
        id: 'majorGpa',
        label: '전공 평점',
        need: `${needMajorGpa.toFixed(1)} 이상`,
        have: '기록 없음',
        status: 'info',
      });
    } else {
      const m2 = floor2(maj.gpa);
      const okMaj = m2 >= needMajorGpa;
      if (!okMaj) {
        needMore = true;
        if (needMajorGpa - m2 > 0.5) hard = true;
      }
      checks.push({
        id: 'majorGpa',
        label: '전공 평점',
        need: `${needMajorGpa.toFixed(1)} 이상`,
        have: `${gpaText(maj.gpa)}`,
        status: okMaj ? 'ok' : 'warn',
        detail: okMaj ? undefined : `${(needMajorGpa - m2).toFixed(2)} 부족`,
      });
    }
  }

  // 5. 신청 시점 이수학점 (일반 조기졸업: 5·6학기 말까지 108학점)
  if (!isBsms) {
    const applyAt = targetSem - 1;
    const applyCr = ep.general.applyCreditsBefore && profile.catalogYear <= ep.general.applyCreditsBefore.year
      ? ep.general.applyCreditsBefore.credits
      : ep.general.applyCredits;
    const okCr = doneCr >= applyCr;
    const okWithPlan = totalCr >= applyCr;
    const remApplySems = Math.max(0, applyAt - nowSem);
    const maxByApply = totalCr + remApplySems * policy.termMax;
    const reachableByApply = okCr || okWithPlan || maxByApply >= applyCr;
    if (!okCr) needMore = true;
    const statusCr: EarlyCheckStatus = okCr ? 'ok' : (okWithPlan || (remApplySems > 0 && reachableByApply)) ? 'info' : 'warn';
    const detailCr = okCr
      ? undefined
      : okWithPlan
        ? '수강·계획 과목 마치면 충족'
        : remApplySems > 0 && reachableByApply
          ? `${applyAt}학기 말까지 ${(applyCr - totalCr).toFixed(1)}학점 더 이수 필요`
          : `${(applyCr - doneCr).toFixed(1)}학점 부족`;
    checks.push({
      id: 'applyCr',
      label: `${applyAt}학기 말 이수학점`,
      need: `${applyCr}학점 이상`,
      have: totalCr > doneCr ? `${doneCr}학점 (예정 포함 ${totalCr})` : `${doneCr}학점`,
      status: statusCr,
      detail: detailCr,
    });
  }

  // 6. 남은 학기 안에 졸업요건 충족 가능 여부 (엔진 계획 결과 반영)
  if (plan) {
    const slack = +(plan.capacity - plan.lb).toFixed(1);
    const fits = plan.unmet.length === 0 && slack >= 0;
    if (!fits) hard = true;
    const termText = `${plan.fut.length}학기${plan.sea.length ? ` (+계절 ${plan.sea.length})` : ''}`;
    checks.push({
      id: 'credits',
      label: `${targetSem}학기 내 학점 여력`,
      need: `${plan.lb}학점`,
      have: `남은 ${termText} · 최대 ${plan.capacity}학점`,
      status: fits ? 'ok' : 'bad',
      detail: fits
        ? `여유 ${slack}학점`
        : slack < 0
          ? `${Math.abs(slack)}학점 모자람 · 계절학기나 초과 신청 필요`
          : `미충족 요건 ${plan.unmet.length}개`,
    });
  }

  // 종합 상태 및 한 줄 요약
  let status: EarlyEval['status'];
  let headline: string;
  const kindName = isBsms ? '학·석사연계' : '일반 조기졸업';
  if (blocked) {
    status = 'blocked';
    headline = `${targetSem}학기 ${kindName} 대상이 아니에요.`;
  } else if (hard) {
    status = 'hard';
    headline = `지금 조건으로는 빡빡해요. 아래 항목을 보완해 주세요.`;
  } else if (needMore) {
    status = 'possible';
    headline = `남은 학기에 기준을 채우면 ${targetSem}학기 졸업이 가능해요.`;
  } else {
    status = 'ready';
    headline = `현재 성적과 학점으로 ${targetSem}학기 졸업 기준을 충족해요.`;
  }

  // 절차 체크리스트 및 주의사항 (짧고 명료하게)
  const applyCrLabel = ep.general.applyCreditsBefore && profile.catalogYear <= ep.general.applyCreditsBefore.year
    ? ep.general.applyCreditsBefore.credits
    : ep.general.applyCredits;
  const steps = isBsms
    ? [
      `${ep.bsms.applySems[0]}~${ep.bsms.applySems[1]}학기 중 일반대학원 모집 시기에 지원 (평점 ${ep.bsms.applyGpaMin.toFixed(1)} 이상)`,
      `학부 중 대학원 과목 ${ep.bsms.gradCredits[0]}~${ep.bsms.gradCredits[1]}학점 미리 이수`,
      `졸업 때까지 총 평점 ${needGpa.toFixed(1)} 이상 유지 (8학기 졸업은 ${ep.bsms.normalGpaMin.toFixed(1)} 이상)`,
      `${targetSem}학기에 포트폴리오 졸업인증 통과`,
    ]
    : [
      `${targetSem - 1}학기 말까지 ${applyCrLabel}학점·평점 ${ep.general.gpaMin.toFixed(1)} 이상 충족`,
      `${targetSem}학기 개강 후 1개월 내 샘물에서 신청`,
      `졸업 때까지 전 과정 이수·평점 ${ep.general.gpaMin.toFixed(1)} 이상 유지`,
      `${targetSem}학기에 포트폴리오 졸업인증 통과`,
    ];

  const notes = isBsms
    ? [
      '합격하면 조기졸업 별도 신청 불필요',
      '졸업유예 신청 불가',
      '연계 취소 시 들은 대학원 과목은 학부 학점 인정 가능',
    ]
    : [
      '편입·재입학·징계자는 신청 불가',
      '자격 상실 시 8학기 등록 필요 · 졸업유예 불가',
    ];

  return {
    kind: opts.kind,
    targetSem,
    status,
    headline,
    nowSem,
    gpa: curGpa,
    gpaCr,
    majorGpa: maj?.gpa,
    majorGpaCr: maj?.cr ?? 0,
    doneCr,
    totalCr,
    needGpa,
    needMajorGpa,
    reqAvgGpa,
    remCr,
    maxScale,
    checks,
    steps,
    notes,
  };
}
