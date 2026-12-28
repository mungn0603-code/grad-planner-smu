// 샘물 학적·학점이수상황표(/api/smul 응답의 student·base) → 엔진 학생 정보(Profile의 programs·admission·student·vars).
// 서버 응답 형식은 그대로 두고 여기서 바꾼다(ADR 0025). 값을 못 받은 항목은 비워 두어 부르는 쪽이 이전 값을 쓰게 한다.
import type { Profile, Univ, With } from '../engine/types.ts';
import { withOf } from '../engine/audit.ts';

export type Major = { kind: string; name: string };
export type Student = { name: string; dept: string; entr: string; majors: Major[]; intl?: boolean };
type Prog = Profile['programs'][number];

// 학적 구분(server/smul/parse.ts MAJORS) → 역할. 2~4전공·연계·융합은 다전공, 부전공은 부전공. 마이크로전공은 넣지 않는다(아래)
const ROLE: Record<string, 'second' | 'minor'> = { '2전공': 'second', '3전공': 'second', '4전공': 'second', 연계전공: 'second', 융합전공: 'second', 부전공: 'minor' };
// 학점이수상황표 기준학점 열(dsGrdtBaseInfo, 학교 열 이름) → 주전공 세트 숫자. 이수 형태마다 주전공 학점 열이 다르다.
// 이수 제외(편입·외국인특별전형 등)는 심화전공 열을 쓴다. 마이크로전공 대체 때 주전공 학점 열은 확인 불가라 학과 기준 숫자를 쓴다
const BASE: Record<With, Record<string, string>> = {
  single: { total: 'GRDT_CMP_CDT', ge: 'CULT_CDT', major: 'MJR_CDT', deep: 'MJR_DEEP_CDT' },
  exempt: { total: 'GRDT_CMP_CDT', ge: 'CULT_CDT', major: 'MJR_CDT', deep: 'MJR_DEEP_CDT' },
  double: { total: 'GRDT_CMP_CDT', ge: 'CULT_CDT', major: 'MMJR_MAIN_MJR_CDT', ext: 'MMJR_MJR_CDT' },
  minor: { total: 'GRDT_CMP_CDT', ge: 'CULT_CDT', major: 'MINOR_MAIN_MJR_CDT', ext: 'MINOR_MJR_CDT' },
  micro: { total: 'GRDT_CMP_CDT', ge: 'CULT_CDT' },
};
// 다전공·부전공 프로그램 세트의 need. 학점이수상황표 열이 학생당 하나라 다전공이 둘이면 같은 값을 쓴다(전공별 열은 확인 불가)
const NEED = { second: 'MMJR_MJR_CDT', minor: 'MINOR_MJR_CDT' };

const key = (s: string) => s.replace(/\s/g, '');
const pick = (b: Record<string, number>, cols: Record<string, string>) =>
  Object.fromEntries(Object.entries(cols).filter(([, c]) => typeof b[c] === 'number').map(([k, c]) => [k, b[c]]));

// 이수구분별 기준학점(학점 계산기 카드의 '들은 / 기준' 줄). 키는 앞 숫자를 뺀 이수구분 이름(학기 = 학부기초). 부전공·마이크로는 주전공 세부 열이 없어 교양만
const GE = { 교필: 'CULT_MAND_CDT', 교선: 'OCLT_CDT' };
const CAT: Record<With, Record<string, string>> = {
  single: { ...GE, 학기: 'FCLT_BASS_CDT', 전필: 'MJR_MAND_CDT', 전심: 'MJR_DEEP_CDT', 전선: 'MJR_CHOICE_CDT' },
  exempt: { ...GE, 학기: 'FCLT_BASS_CDT', 전필: 'MJR_MAND_CDT', 전심: 'MJR_DEEP_CDT', 전선: 'MJR_CHOICE_CDT' },
  double: { ...GE, 학기: 'MMJR_MAIN_FCLT_BASS_CDT', 전필: 'MMJR_MAIN_MJR_MAND_CDT', 전선: 'MMJR_MAIN_MJR_CHOICE_CDT' },
  minor: GE, micro: GE,
};
export const catNeed = (base: Record<string, number> | undefined, w: With): Record<string, number> => base ? pick(base, CAT[w]) : {};

// 학적의 학과·전공 이름 → 그 역할 세트가 있는 프로그램 id. 값이 '대학 학과' 꼴일 수 있어 전체와 마지막 낱말을 맞춘다. 못 찾으면(코드 값 등) undefined
// 이름이 바뀌거나 합쳐진 학과(aka)도 찾는다. year(입학년도)를 주면 그 학번 기준이 있는 프로그램만 고른다(예: 2024학번 AI미디어콘텐츠전공 = 디지털콘텐츠전공)
export function programId(u: Univ, name: string, role: 'primary' | 'second' | 'minor', year?: number): string | undefined {
  const ks = [key(name), key(name.trim().split(/\s+/).pop() ?? '')].filter(Boolean);
  const now = year != null && u.sets.some(s => s.years[0] <= year && year <= s.years[1]); // 어느 학과에도 기준이 없는 학번이면 연도를 따지지 않는다
  const ok = (id: string) => u.sets.some(s => s.program === id && s.when?.role === role && (!now || (s.years[0] <= year! && year! <= s.years[1])));
  const by = (names: (id: string) => string[]) => Object.keys(u.programs).find(id => names(id).some(n => ks.includes(key(n))) && ok(id));
  return by(id => [u.programs[id].name]) ?? by(id => u.programs[id].aka ?? []);
}

// 학점이수상황표 기준을 프로그램에 넣는다: 주전공은 이수 형태별 열 → vars, 다전공·부전공은 각자의 need. 화면이 프로그램 목록을 바꿀 때도 쓴다
export function withBase(programs: Prog[], base: Record<string, number> | undefined, who: Pick<Profile, 'admission' | 'student' | 'exempt'>): { programs: Prog[]; vars?: Record<string, number> } {
  if (!base) return { programs };
  const ps = programs.map(g => { const c = (NEED as Record<string, string>)[g.role], need = c ? base[c] : undefined; return typeof need === 'number' ? { ...g, vars: { need } } : g; });
  const vars = pick(base, BASE[withOf({ programs, ...who })]);
  return { programs: ps, ...(Object.keys(vars).length ? { vars } : {}) };
}

// primary: 주전공 프로그램 id(학생이 고른 값, 없으면 학과 이름으로 찾음). 전공제도 이수 제외(공학인증 등)는 샘물에 없어 학생이 따로 표시한다(Profile.exempt)
export function fromSmul(u: Univ, st: Student, base?: Record<string, number>, primary = programId(u, st.dept, 'primary')):
  Pick<Profile, 'programs'> & Partial<Pick<Profile, 'admission' | 'student' | 'vars'>> {
  // 이름으로 못 찾은 다전공·부전공은 과목 데이터 없는 'ext'로 둔다(주전공 기준 45·60은 맞게 잡힌다)
  const ext: Prog[] = st.majors.filter(m => m.kind in ROLE).map(m => ({ id: programId(u, m.name, ROLE[m.kind]) ?? 'ext', role: ROLE[m.kind] }));
  // 학적의 마이크로전공은 '신청'이라 이수 형태를 바꾸지 않는다(2개 이상 '이수'해야 대체, ADR 0017). 대체는 계획 화면에서 고른다
  const admission = !st.entr ? undefined : /학사\s*편입/.test(st.entr) ? 'bachelor' : /편입/.test(st.entr) ? 'transfer' : 'freshman';
  // 외국인특별전형은 입학구분 이름으로, 그 밖에는 국적으로 본다(일반전형 유학생과 구분하지 않음, ADR 0024)
  const student = /외국인/.test(st.entr) || st.intl ? 'international' : st.intl === false ? 'domestic' : undefined;
  const { programs, vars } = withBase([...(primary ? [{ id: primary, role: 'primary' as const }] : []), ...ext], base, { admission: admission ?? 'freshman', student: student ?? 'domestic' });
  return { programs, ...(admission ? { admission } : {}), ...(student ? { student } : {}), ...(vars ? { vars } : {}) };
}

// 요건 연도와 첫 학기. 편입생은 같이 졸업하는 학번(3학년 편입 = 입학년도 - 2)의 기준을 따르고, 학기는 실제 입학한 해의 5학기부터 센다.
// 그 학번 기준이 없는 학과(새 학과, 2021학번 이전)는 가장 이른 학번으로 본다(ADR 0055)
export function entryOf(u: Univ, program: string, year: number, admission: Profile['admission']): Pick<Profile, 'catalogYear' | 'startSemester' | 'startTerm'> {
  if (admission === 'freshman' || !year) return { catalogYear: year, startSemester: admission === 'freshman' ? 1 : 5 };
  const from = u.sets.filter(s => s.program === program && (!s.when?.role || s.when.role === 'primary')).map(s => s.years[0]);
  return { catalogYear: from.length ? Math.max(year - 2, Math.min(...from)) : year - 2, startSemester: 5, startTerm: `${year}-1` };
}
