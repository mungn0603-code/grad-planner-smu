// 화면 상태 판정·추천 요건 라벨·챗봇 학적 변경 감지용 순수 함수(ADR 0049).
// 브라우저 DOM 없이 Node 테스트로 직접 검증하기 위해 화면 컴포넌트에서 분리한다.
import type { Result } from '../engine/types.ts';
import type { StudentSummary } from '../server/chatbot/types.ts';

// 졸업요건 4상태: 부족(bad) · 수강 중 충족 가정(pending) · 입력 필요(null) · 충족(ok)
export type ReqBucket = 'bad' | 'pending' | 'null' | 'ok';

export function bucketOf(r: Pick<Result, 'ok' | 'done' | 'need'>): ReqBucket {
  if (r.ok === null) return 'null';
  if (r.ok === false) return 'bad';
  return r.done >= r.need ? 'ok' : 'pending';
}

// 영역별 묶음 헤더 요약. 미입력·수강 중 가정을 '모두 충족'으로 덮지 않는다
export function areaHeadText(rs: Pick<Result, 'ok' | 'done' | 'need'>[]): string {
  if (!rs.length) return '';
  const bs = rs.map(bucketOf);
  const bad = bs.filter(b => b === 'bad').length;
  if (bad) return `${bad}개 부족`;
  const missing = bs.filter(b => b === 'null').length;
  if (missing) return `미입력 ${missing}개`;
  const pending = bs.filter(b => b === 'pending').length;
  if (pending) return '수강 중 포함 충족';
  return '모두 충족';
}

// 추천 과목이 채우는 요건 이름 목록(최대 limit개). 구체 요건이 있으면 뻔한 '졸업 학점(total)'은 빼고 보여 준다
export function reasonTags(
  keys: string[] | undefined,
  why: string[] | undefined,
  labels: Map<string, string>,
  limit = 2,
): { shown: string[]; extra: number } {
  const raw = keys?.length ? keys : (why ?? []);
  const idOf = (k: string) => { const i = k.indexOf('.'); return i >= 0 ? k.slice(i + 1) : k; };
  const uniq = [...new Set(raw)];
  const specific = uniq.filter(k => idOf(k) !== 'total');
  const picked = specific.length ? specific : uniq;
  const names = [...new Set(picked.map(k => labels.get(k) ?? labels.get(idOf(k))).filter((s): s is string => !!s))];
  return { shown: names.slice(0, limit), extra: Math.max(0, names.length - limit) };
}

// 챗봇 익명 학적 요약의 비교용 지문(학번·이름·과목 목록 없음). 과목·전공이 바뀌면 값이 달라진다
export function summaryFingerprint(summary: StudentSummary | null): string | null {
  if (!summary) return null;
  const reqs = summary.requirements
    .map(r => `${r.label}:${+r.have.toFixed(2)}/${+r.done.toFixed(2)}/${+r.need.toFixed(2)}:${r.ok === null ? 'n' : r.ok ? '1' : '0'}`)
    .join('|');
  return [
    summary.catalogYear,
    summary.dept,
    summary.majorSystem,
    summary.extraPrograms.join(','),
    summary.admission,
    summary.gpa != null ? summary.gpa.toFixed(2) : '-',
    reqs,
  ].join('::');
}

// 챗봇 답변이 현재 학적·수강 상태와 다른 시점에 만들어졌는지 판정
export function isStaleTurn(
  turn: { usedSummary?: boolean; summaryKey?: string | null },
  currentSummaryKey: string | null,
): boolean {
  if (!turn.usedSummary || !turn.summaryKey) return false;
  return turn.summaryKey !== currentSummaryKey;
}

// 절대 시각 표기(예: 2026-12-17 12:48). 갱신되지 않는 상대 시간('6분 전') 대신 사용
export function formatStamp(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
