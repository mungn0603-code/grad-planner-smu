// 샘물 전체 차단기(ADR 0013).
//
// 왜 있나: 샘물이 느려지거나 죽었을 때 학생 로그인을 계속 중계하면 (1) 학교 서버를 더 누르고
// (2) 실패가 비밀번호 오류로 오인돼 학생 계정이 잠길 수 있다. 그래서 학교 쪽 장애가 보이면 단계적으로 요청을 줄이고 멈춘다.
//
// 불변식
// - 샘물 시스템 장애(SYS)만 센다. 분모는 성공 + SYS다. 비밀번호 오류·잠김·UNKNOWN·접근 거부는 학생 쪽 사정이라
//   분자·분모 모두에서 뺀다(한 학생이 비밀번호를 여러 번 틀려도 모두가 막히지 않게).
// - 반쯤 열림 시험은 학생 비밀번호를 쓰지 않는다(샘물 첫 화면만 요청).
// - 상태는 store.ts의 기한 있는 카운터(Supabase smul_try)로만 정한다. 함수 메모리에 두면 인스턴스마다 값이 달라진다.
//
// 단계: 닫힘 → (장애 의심) 줄임: 분당 요청·동시 요청 제한 → (심각) 열림: 모두 멈춤
//       → 대기 뒤 반쯤 열림: 비밀번호 없는 시험 요청 + 한 번에 하나 → 성공 n번이면 줄임 단계를 거쳐 닫힘
//
// 파일 구성: 1. 기준값 / 2. 상태 판정 / 3. 상태 바꾸기(열기·닫기) / 4. 반쯤 열림 시험
import { SMUL, T, UA } from './login.ts';
import { inc, del, num, type Counts, type Env } from './store.ts';

// ── 1. 기준값 ──
// 값은 검토용 초기 후보다(실제 이용량은 배포 전이라 확인 불가). 학번·IP 제한 값과 함께 limit.ts LIMIT로 내보낸다
export const BREAKER = {
  win: 600,                                                  // 장애 관측 창(고정 창, 초)
  throttle: { minSys: 5, rate: 0.2, perMin: 20, slots: 2 },  // 장애 의심: SYS 5회·20% 이상이거나 샘물이 429를 주면
  open: { minCalls: 20, rate: 0.5, sec: 300, maxSec: 600, tripSec: 3600 }, // 심각: 20회 이상·50% 이상. 1시간 안에 다시 열리면 대기 두 배(최대 10분)
  half: { ok: 2, sec: 86_400 },                              // 반쯤 열림: 성공 2번이면 닫음. 시험이 끝날 때까지 유지
  rampSec: 600,                                              // 닫은 뒤 10분은 줄임 단계로 재개
};

// ── 2. 상태 판정 ──
export type State = 'closed' | 'throttled' | 'open' | 'half' | 'trip';
// 차단기 상태. b는 관측 창 번호(시각 / win). 'trip'은 지금 열어야 한다는 뜻.
// 판정 순서가 곧 우선순위다: 이미 열림·반쯤 열림이면 관측값과 상관없이 그 상태를 유지한다
export function state(counts: Counts, b: number): State {
  if (counts.has('brk:open')) return 'open';
  if (counts.has('brk:half')) return 'half';
  const sys = num(counts, `all:sys:${b}`), calls = num(counts, `all:ok:${b}`) + sys;
  const { open: openAt, throttle: throttleAt } = BREAKER;
  // 최소 호출 수를 두는 이유: 요청이 몇 건뿐일 때 한두 번 실패로 비율이 튀어 열리지 않게
  if (calls >= openAt.minCalls && sys / calls >= openAt.rate) return 'trip';
  // 닫은 직후(ramp)·샘물 429(rl)·장애 의심 비율이면 줄임 단계로 요청량을 낮춘다
  if (counts.has('brk:ramp') || num(counts, `all:rl:${b}`) > 0 || (sys >= throttleAt.minSys && sys / calls >= throttleAt.rate)) return 'throttled';
  return 'closed';
}

// ── 3. 상태 바꾸기(열기·닫기) ──
// 열기. 열린 동안 쌓인 관측은 지우고, 대기 뒤 반쯤 열림으로 간다. 기한이 새로 잡히게 옛 행부터 지운다(limit.ts record의 대기 키와 같은 이유).
// 1시간 안에 다시 열리면 대기를 두 배로 늘려(최대 maxSec) 장애가 이어질 때 시험 요청도 줄인다
export async function trip(e: Env, b: number) {
  const n = await inc(e, 'brk:trips', BREAKER.open.tripSec);
  const sec = Math.min(BREAKER.open.sec * 2 ** (n - 1), BREAKER.open.maxSec);
  await Promise.all(['brk:open', 'brk:half', 'brk:ok', 'brk:ramp', `all:ok:${b}`, `all:sys:${b}`, `all:rl:${b}`].map(k => del(e, k)));
  await Promise.all([inc(e, 'brk:open', sec), inc(e, 'brk:half', sec + BREAKER.half.sec)]);
  console.error('smul breaker open', `sec=${sec}`, `trips=${n}`);
}
// 닫기. 바로 전량을 풀지 않고 rampSec 동안 줄임 단계를 거친다(회복 직후 몰린 요청으로 다시 쓰러지지 않게)
export async function close(e: Env) {
  await Promise.all(['brk:half', 'brk:ok', 'brk:ramp'].map(k => del(e, k)));
  await inc(e, 'brk:ramp', BREAKER.rampSec);
  console.info('smul breaker closed');
}

// ── 4. 반쯤 열림 시험 ──
// 비밀번호 없이 샘물 첫 화면만 한 번 요청한다(학생 계정으로 로그인하지 않는다). 2xx·3xx면 응답하는 것으로 본다
export const probe = () => fetch(SMUL, { redirect: 'manual', signal: AbortSignal.timeout(T), headers: { 'user-agent': UA } })
  .then(r => { void r.body?.cancel(); return r.status < 400; }, () => false);
