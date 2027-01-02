/**
 * 학사 챗봇 "내 과목 성적·학점" 질문을 브라우저에서 바로 답한다 (ADR 0049, 2안).
 *
 * 왜 브라우저에서 답하나:
 * - 서버·외부 AI에는 과목 목록·성적을 보내지 않는다(ADR 0009·0035). 그래서 "내 사표 성적" 같은 질문은
 *   AI가 근거를 받지 못해 거절됐다. 과목 기록은 이 기기에 이미 있으므로 정해진 질문은 여기서 끝낸다.
 * - 나중에 전체 과목 목록을 AI에 보내는 3안으로 바꾸면 이 모듈은 빠른 길(AI 호출 0회)로만 남긴다.
 *
 * 순수 함수만 둔다(React·DOM 없음) → node --test로 검증한다.
 */

/** 이 기기에 있는 내 수강 기록 1건 (화면이 audit 결과와 입력 기록으로 만든다) */
export interface LocalCourse {
  name: string;
  credits: number;
  term?: string;       // '2024-1' · '2024-S'(여름) · '2024-W'(겨울)
  grade?: string;      // 'A+' · 'P' · 'F' 등. 직접 넣은 과목은 없을 수 있다
  category?: string;   // 이수구분 원문(교양필수 등)
  planned: boolean;    // 아직 듣지 않은 계획 과목
  excluded?: 'retake' | 'dup' | 'fail'; // 졸업 학점 셈에서 빠진 이유
}

/**
 * 학생들이 쓰는 과목 줄임말 → 정식 과목명(띄어쓰기 없이, 번호·괄호 제외).
 * "사고와표현 → 사표", "법학의세계 → 법세"처럼 '와·과·의·및'으로 나뉘는 이름은 첫 글자 줄임말을 자동으로 만든다.
 * 자동으로 못 만드는 줄임말만 여기에 적는다(사용자 제공, 2026-12-12).
 */
export const COURSE_ALIASES: Readonly<Record<string, string>> = {
  사표: '사고와표현',
  법세: '법학의세계',
  캡디: '캡스톤디자인',
  캡스톤: '캡스톤디자인',
};

const ROMAN: Record<string, string> = { 'Ⅰ': '1', 'Ⅱ': '2', 'Ⅲ': '3', 'Ⅳ': '4', 'ⅰ': '1', 'ⅱ': '2', 'ⅲ': '3', 'ⅳ': '4' };

/** 비교용 정규화: 소문자, 띄어쓰기 제거, 로마 숫자 → 아라비아 숫자 */
export function normName(s: string): string {
  // 로마 숫자를 먼저 바꾼다(toLowerCase가 Ⅱ를 ⅱ로 바꾸기 때문)
  return s
    .replace(/[ⅠⅡⅢⅣⅰⅱⅲⅳ]/g, m => ROMAN[m] ?? m)
    .toLowerCase()
    .replace(/(?<=[가-힣])iii(?=$|\(|\s)/g, '3')
    .replace(/(?<=[가-힣])ii(?=$|\(|\s)/g, '2')
    .replace(/(?<=[가-힣])i(?=$|\(|\s)/g, '1')
    .replace(/\s+/g, '');
}

/** 괄호(분반·학과 꼬리표)를 뺀 과목 이름 */
const baseOf = (n: string) => normName(n).replace(/\([^)]*\)/g, '');
/** 이름 끝 번호(캡스톤디자인1의 1) */
const numOf = (n: string) => /(\d)$/.exec(baseOf(n))?.[1] ?? null;
/** 번호까지 뺀 줄기 */
const stemOf = (n: string) => baseOf(n).replace(/\d+$/, '');

/** '사고와표현' → '사표'. 조각이 2개 이상이고 각 조각이 2글자 이상일 때만 만든다 */
export function autoInitials(name: string): string | null {
  const parts = stemOf(name).split(/와|과|의|및/).filter(Boolean);
  if (parts.length < 2 || parts.some(p => p.length < 2)) return null;
  return parts.map(p => p[0]).join('');
}

const JOSA = /(이야|이에요|예요|이랑|에서|으로|이나|은|는|이|가|을|를|의|도|만|랑|야|에|로)$/;

interface QueryWord { word: string; num: string | null }

/** 질문을 낱말로 나누고 끝 조사를 뗀다. '캡스톤2' · '캡스톤 2'의 번호도 함께 잡는다 */
function queryWords(question: string): QueryWord[] {
  const raw = question.match(/[\p{L}\p{N}]+/gu) ?? [];
  const out: QueryWord[] = [];
  for (let i = 0; i < raw.length; i++) {
    let w = normName(raw[i]);
    let num: string | null = null;
    const m = /^(.*?[가-힣])(\d)$/.exec(w);
    if (m) {
      w = m[1];
      num = m[2];
    } else {
      w = w.replace(JOSA, '');
      // 조사를 뗀 뒤 남은 번호도 잡는다(캡스톤2를 → 캡스톤2)
      const m2 = /^(.*?[가-힣])(\d)$/.exec(w);
      if (m2) {
        w = m2[1];
        num = m2[2];
      }
    }
    if (!num && /^\d$/.test(raw[i + 1] ?? '')) num = raw[i + 1];
    if (w) out.push({ word: w, num });
  }
  return out;
}

export interface CourseMatch {
  courses: LocalCourse[];
  /** 줄임말·정식 이름으로 짚은 과목인데 내 기록에 없을 때 그 정식 이름 */
  missingName: string | null;
}

/** 질문에서 내 기록 속 과목을 찾는다(정식 이름 포함 · 줄임말 · 3글자 이상 앞부분) */
export function matchCourses(question: string, records: readonly LocalCourse[]): CourseMatch {
  const qn = normName(question);
  const words = queryWords(question);
  const pool = records.filter(r => r.name);
  const hit = new Set<LocalCourse>();
  let wantedNum: string | null = null;
  let missingName: string | null = null;

  // 1) 정식 이름(괄호·번호 제외 줄기)이 질문에 그대로 들어 있음
  for (const r of pool) {
    const stem = stemOf(r.name);
    if (stem.length >= 3 && qn.includes(stem)) hit.add(r);
  }

  for (const { word, num } of words) {
    // 2) 등록된 줄임말 또는 자동 첫 글자 줄임말
    const aliasStem = COURSE_ALIASES[word];
    const byAlias = pool.filter(r =>
      (aliasStem && normName(r.name).includes(aliasStem)) || autoInitials(r.name) === word,
    );
    // 3) 3글자 이상 낱말이 과목 이름의 일부(예: '캡스톤' → 캡스톤디자인1·2)
    const byPart = word.length >= 3 && !/^\d+$/.test(word)
      ? pool.filter(r => normName(r.name).includes(word))
      : [];
    const found = [...byAlias, ...byPart];
    found.forEach(r => hit.add(r));
    if (found.length > 0 && num) wantedNum = num;
    if (aliasStem && byAlias.length === 0 && hit.size === 0) missingName = aliasStem;
  }

  let courses = [...hit];
  if (wantedNum) {
    const sameNum = courses.filter(r => numOf(r.name) === wantedNum);
    if (sameNum.length > 0) courses = sameNum;
  }
  return { courses, missingName: courses.length > 0 ? null : missingName };
}

/** 내 기록을 묻는 말(1인칭) */
const RE_SELF = /(?:^|[\s,])(?:내|나|난|제|저|내가|제가|나는|저는)(?=$|[\s,?!.])|(?:^|\s)(?:내|제)(?=성적|학점|과목|수강)/;
/** 성적·학점·이수 여부를 묻는 말 */
const RE_RECORD = /성적|학점|점수|몇\s*점|등급|받았|받은|들었|들은|이수했|이수한|땄|언제\s*들/;
/** 규정·방법을 묻는 말 → 서버(규정 검색)로 보낸다 */
const RE_RULE = /해야|돼야|되나요|되는\s*거|가능|규정|조건|기준|신청|방법|어떻게\s*해|하면|되면|받으면|필수야|필수인/;

const termLabel = (t?: string) => {
  if (!t) return '학기 미정';
  const [y, s] = t.split('-');
  if (s === 'S') return `${y}년 여름 계절학기`;
  if (s === 'W') return `${y}년 겨울 계절학기`;
  return `${y}년 ${s}학기`;
};

function describe(c: LocalCourse): string {
  const when = termLabel(c.term);
  const cr = `${c.credits}학점`;
  if (c.planned) return `${when} 수강 예정(${cr}), 아직 성적이 없어요`;
  const grade = c.grade?.trim();
  const g = !grade
    ? '성적 기록 없음'
    : /^(F|NP)$/i.test(grade)
      ? `성적 **${grade}**(학점 미인정)`
      : `성적 **${grade}**`;
  const note = c.excluded === 'retake'
    ? ' · 재수강으로 다시 들어 이 기록은 졸업 학점에서 빠짐'
    : c.excluded === 'dup'
      ? ' · 같은 과목 중복이라 졸업 학점에서 빠짐'
      : '';
  return `${when}, **${cr}**, ${g}${note}`;
}

const SOURCE_NOTE = '앱에 저장된 내 수강 기록 기준이에요. 샘물 기록과 다르면 이수 현황에서 다시 가져와 주세요.';

/**
 * 과목별 내 기록 질문이면 답을 만들고, 아니면 null(서버로 보냄).
 * 조건: 내 기록 속 과목을 짚었고(또는 줄임말로 짚었는데 기록에 없음), 성적·학점·이수를 묻거나 1인칭이며, 규정·방법 질문이 아님.
 */
export function answerCourseQuestion(question: string, records: readonly LocalCourse[]): string | null {
  const q = question.trim();
  if (!q || RE_RULE.test(q)) return null;
  if (!RE_SELF.test(q) && !RE_RECORD.test(q)) return null;

  const { courses, missingName } = matchCourses(q, records);
  if (courses.length === 0) {
    if (!missingName) return null;
    return `내 수강 기록에서 **${missingName}** 과목을 찾지 못했어요.\n아직 듣지 않았거나 다른 이름으로 저장됐을 수 있어요. 이수 현황에서 샘물 기록을 다시 가져와 확인해 주세요.`;
  }

  if (courses.length === 1) {
    const c = courses[0];
    return `**${c.name}**: ${describe(c)}.\n${SOURCE_NOTE}`;
  }
  const lines = courses.slice(0, 6).map(c => `- ${c.name}: ${describe(c)}`);
  const more = courses.length > 6 ? `\n그 밖에 ${courses.length - 6}과목이 더 있어요.` : '';
  return `내 기록에서 **${courses.length}과목**을 찾았어요.\n${lines.join('\n')}${more}\n${SOURCE_NOTE}`;
}
