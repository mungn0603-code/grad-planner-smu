// 요건 IR. 대학×프로그램×입학년도 데이터로 졸업요건을 표현한다. 코드는 대학을 모른다.
// 버전 축은 둘: 요건은 학생의 catalogYear, 과목 속성(학점·이수구분)은 수강 학기의 판(policy.edition).

export type Term = string;            // '2025-1' '2025-2' '2025-S'(여름) '2025-W'(겨울)
export type Role = 'primary' | 'second' | 'minor' | 'micro' | 'track'; // micro: 마이크로전공 묶음(2개 이상이면 다·부·심화전공을 대신하는 학교)
// single = 심화전공(옛 단일전공), exempt = 전공제도 이수 의무 제외(편입·외국인특별전형·Profile.exempt). 다전공·부전공·마이크로전공을 고르면 그쪽이 먼저
export type With = 'single' | 'double' | 'minor' | 'micro' | 'exempt';

/* ── 학생 입력 ── */
export interface Enrollment {
  code?: string;                      // 학수번호. 없으면 이름으로만 판정
  name?: string;                      // code가 있으면 카탈로그에서 채운다
  credits?: number;                   // 성적표 학점 우선, 없으면 그 판의 학점
  term?: Term;                        // 없으면 '학기 미정'
  category?: string;                  // 성적표 이수구분 원문. 있으면 카탈로그보다 우선
  area?: string;                      // 교양 영역 원문
  cultArea?: string;                  // 샘물이 기록한 이수 당시 교양영역 이름. Univ.cultAreas로 영역을 정해 카탈로그 영역보다 우선한다(area가 있으면 area)
  grade?: string;                     // 'F'·'NP' → 학점 0
  src?: 'transfer' | 'exchange';      // 편입 인정 · 학점교류/타대 계절 → 태그 'src.transfer'·'src.exchange'
  lump?: true;                        // 과목 내역 없는 일괄 인정: codes·names·courses 조건에 안 잡힌다
  planned?: true;                     // 아직 듣지 않음(계획)
}
export interface Profile {
  univ: string;
  catalogYear: number;                // 요건 연도. 기본 = 입학년도
  programs: { id: string; role: Role; vars?: Record<string, number> }[]; // vars: 이 프로그램 세트의 학생별 기준(샘물 학점이수상황표, 예: 다전공 need). 주전공은 Profile.vars
  admission: 'freshman' | 'transfer' | 'bachelor'; // bachelor: 학사편입
  student: 'domestic' | 'international';
  exempt?: true;                      // 전공제도 이수 의무 제외 대상(공학인증·체육특기자 등). 편입·외국인특별전형은 표시하지 않아도 제외
  waive?: string[];                   // 학생이 표시한 면제 대상(policy.waive의 key, 예: 장애학생지원센터 등록)
  own?: Catalog;                      // 학생이 넣은 교육과정(자기설계융합전공 이수계획표). id가 같은 프로그램의 교육과정에 더한다
  startSemester: number;              // 1, 3학년 편입이면 5
  startTerm?: Term;                   // 첫 학기(기본 catalogYear-1). 편입·복학이면 실제 첫 학기
  now?: Term;                         // 현재 학기(추천이 쓴다. 이 학기는 수강신청이 끝난 것으로 본다)
  leaves: Term[];
  checks: Record<string, number | boolean>; // 'gpa':3.2, 'topik':4, 'port':true, 'cdr.ex.<트랙>':1
  done?: string[];                    // 이수한 비교과 프로그램 이름. list가 있는 check는 이 중 list에 든 개수로 판정한다(모든 트랙에 같이 적용)
  vars?: Record<string, number>;      // 학교가 학생별로 정한 졸업 기준(샘물 학점이수상황표). 주전공 세트가 가진 같은 이름의 숫자를 덮어쓴다
}

/* ── 대학 데이터: 생성(gen/, ETL이 통째로 다시 쓴다) ── */
export interface Row { c: string; n: string; cr: number; t: string; y?: number; s?: number; alt?: string; a?: string }
export interface Equiv { from: string[]; to: string[]; kind?: string; ed?: string[] } // ed 판에서 from 이수 = to 모두 이수. to:[] = 폐지
export interface Catalog {
  id: string; name: string;
  editions: Record<string, Row[]>;    // 연도별 전체 스냅숏
  equiv?: Equiv[];
  nameStrip?: string[];               // 이 카탈로그 과목명에서 지울 정규식(학과명 꼬리표 등)
}

/* ── 대학 데이터: 큐레이션(rules.json + sets.csv) ── */
export interface Univ {
  id: string; name: string;
  portal?: { name: string; url: string; hint?: string }; // 학생이 직접 로그인할 학교 포털(웹앱 '학교 사이트에서 가져오기')
  categories: Record<string, string[]>; // 이수구분 → 태그. 없는 이수구분은 총학점에만 들어간다
  areas: Record<string, string[]>;      // 교양 영역 → 태그
  cultAreas?: { re: string; area: string }[]; // 학교 포털 교양영역 이름(Enrollment.cultArea) → areas 키. 맞는 것이 없으면 카탈로그 영역
  nameStrip: string[];                  // 과목명 비교 전에 지울 정규식
  codeTags?: { re: string; tags: string[] }[]; // 학수번호 모양으로 붙이는 태그(예: 3000·4000단위 → 'level.34'). V2 연세대에서 추가
  equiv: Equiv[];
  programs: Record<string, { name: string; aka?: string[]; college?: string; catalogs: string[]; kind?: string }>; // aka: 바뀌거나 합쳐지기 전·후의 이름(학적에서 찾을 때). // 과목을 찾을 카탈로그(앞이 우선), college: 단과대(화면에서 학과 고르기용), kind: 과목 배정 종류(policy.assign.by 키, 없으면 역할)
  blocks: Record<string, Rule>;
  sets: ReqSet[];
  policy: Policy;
}
// with 'both': 다전공과 부전공을 함께 이수(policy.extra에서 쓴다)
export interface When { role?: Role; with?: With | 'both'; admission?: Profile['admission']; student?: Profile['student'] }
export interface ReqSet { program: string; years: [number, number]; when?: When; rule: Rule; src: string }
export type N = number | `$${string}`;
export type Rule = { id?: string; label?: string; hint?: string; w?: number } & ( // hint: 학생에게 보이는 설명(입력값을 어디서 확인하는지 등)
  | { credits: N; of: Filter; capped?: { of: Filter; max: N }[] }   // 학점 합 ≥. 상한을 넘는 학점은 뺀다
  // courses: 과목 수 ≥ (lump 제외). also: 다른 요건(tags)에 이미 센 과목도 of.every 없이 credits학점까지 겹쳐 센다(마이크로전공 중복 이수)
  | { courses: N; of: Filter; also?: { credits: number; tags: string[] } }
  | { all: Rule[]; need?: N; disjoint?: true }                      // need 없으면 전부, 있으면 n개 이상. disjoint: 충족한 묶음끼리 같은 과목을 쓰지 않는 것만 센다(한 과목은 한 곳에만)
  | { check: string; min?: N; list?: string[] }                     // Profile.checks 값 ≥ min (true = 1). list: 인정되는 프로그램 이름(Profile.done과 맞춰 센다)
  | { use: string; vars?: Record<string, number> }                  // 공유 블록 + 숫자
);
// codes·names는 과목 식별(둘 중 하나만 맞아도 됨, 동등 과목 포함). tags(하나 이상)·every(모두)·not은 추가 조건(AND). 빈 Filter = 전부
export interface Filter { codes?: string[]; names?: string[]; tags?: string[]; every?: string[]; not?: Filter }

export interface Policy {
  termMax: number;
  termMin: number[];                  // 학년-학기 순번별 최소
  overload?: { max: number; prevMin: number; gpaMin: number };
  // 학점 이월: 신청 가능 학점(termMax, 초과 신청분 제외)보다 적게 들으면 남은 학점을 바로 다음 정규학기로 max까지 넘긴다.
  // from: 이월받는 첫 학기, min[학기 순번-1]: 넘길 수 있는 직전 학기 최소 신청학점, gpaMin: 학사경고 기준(직전 학기 평점이 미만이면 이월 제외). 휴학 등으로 정규학기가 이어지지 않으면 없다
  carry?: { max: number; from: Term; min: number[]; gpaMin?: number };
  // 원격수업(e-러닝) 제한: codes 해당 학수번호 목록, minOrd 교양 e-러닝 최소 학기 순번(1~2학년 불가 → 5),
  // maxCr 학기당 최대 학점(6), exemptFromOrd 제한 면제 학기 순번(4학년 내국인 → 7)
  elearning?: { codes: string[]; minOrd?: number; maxCr: number; exemptFromOrd?: number };
  // 학사경고 수강신청 학점 제한: gpaMin 미만이면 학사경고, cut[연속 횟수-1]만큼 다음 학기 상한 차감, exemptFromOrd 이상(4학년)은 예외
  warning?: { gpaMin: number; cut: number[]; exemptFromOrd?: number };
  // 조기졸업·학석사연계과정 기준 (학교 규칙 데이터에만 둔다)
  early?: EarlyPolicy;
  season: { max: number; offered: Filter };
  // 재수강: keep 같은 과목 여러 기록 중 남길 것, maxGrade 재수강 최고 성적(gpa.scale 키), eligible 재수강할 수 있는 성적(gpa.scale 키)
  // alt: 대응표에 없는 대체 과목(예전 학수번호 → 지금 학수번호, 학과 공지로 정한 것. 따로 신청). 졸업요건 판정에는 쓰지 않는다(ADR 0048)
  retake: { keep: 'latest' | 'best'; maxGrade: string; eligible: string[]; alt?: Record<string, string> };
  // 학점포기: minSem 이수한 정규학기 수 이상, maxCr 재학 중 최대 학점, codes 폐지되어 재수강할 수 없는 과목(대상 성적은 retake.eligible)
  abandon?: { minSem: number; maxCr: number; codes: string[] };
  edition: 'term' | 'catalog';        // 지난 과목 속성을 읽을 판: 수강한 해 / 요건 연도
  noPlan: Filter[];                   // 하나라도 맞으면 추천하지 않음(교직, 다른 학과 전용 교양)
  intlOnly: Filter[];                 // 유학생에게만 추천
  transferSkip?: string[];            // 편입생에게 이수 의무가 없는 묶음 id(예: 교양 필수 영역). 요건에서 뺀다
  gpa?: { check: string; scale: Record<string, number> }; // 성적표 성적 → 평점. 성적이 있으면 평점평균을 계산해 checks[check]에 넣는다(P·NP 등 척도에 없는 성적은 뺀다)
  // 다전공·부전공 과목 배정: tag가 붙은 과목을 학생 프로그램 하나에만 배정하고 '@프로그램id' 태그를 붙인다(한 과목은 한 곳에만).
  // by[종류]: 그 종류가 받는 이수구분 태그(tag)와 추천 과목에 붙일 이수구분(cat). 종류 = 프로그램 kind, 없으면 역할
  assign?: { tag: string; by: Record<string, { tag: string; cat: string }> };
  // 주전공 세트에 덧붙이는 블록(use, 예: 외국인특별전형 한국어졸업인증)과 덮어쓰는 숫자(vars, 학생별 기준보다 우선). programs: 이 학과들만
  extra?: { when: When; use?: string; vars?: Record<string, number>; programs?: string[] }[];
  // 이수 기준 면제: ids 묶음을 요건에서 뺀다(고르기 묶음은 필요한 개수도 그만큼 준다). 학점 기준은 줄지 않는다.
  // key가 있으면 학생이 표시했을 때만(Profile.waive, label·hint는 화면 문구), 없으면 when에 맞는 학생에게 자동. from: 적용 시작 학번
  waive?: { key?: string; label?: string; hint?: string; from?: number; when?: When; ids: string[] }[];
}

export interface EarlyPolicy {
  sems: number[]; // 가능한 조기졸업 학기 목록 (예: [6, 7])
  general: {
    gpaMin: number; // 졸업·신청 총 평점 기준
    majorGpaMin?: number; // 전공 평점 기준
    majorGpaFromYear?: number; // 전공 평점 기준 적용 시작 학번
    applySems: [number, number]; // 신청 가능 직전 이수학기 범위
    applyCredits: number; // 신청 시점 최소 이수학점
    applyCreditsBefore?: { year: number; credits: number }; // 구 학번 신청 시점 최소 이수학점
    noTransfer?: boolean; // 편입학자 불가 여부
  };
  bsms: {
    applySems: [number, number]; // 신청 가능 이수학기 범위
    applyGpaMin: number; // 신청 시점 총 평점 기준
    earlyGpaMin: number; // 조기졸업(6·7학기) 시 총 평점 기준
    normalGpaMin: number; // 8학기 졸업 시 총 평점 기준
    gradCredits: [number, number]; // 학부 중 선수강 대학원 학점 범위
  };
}

export interface Result {
  id: string; label?: string; kind?: 'credits' | 'courses' | 'all' | 'check'; ok: boolean | null;
  have: number; done: number; need: number;   // done = 계획 제외
  children?: Result[]; note?: string;
  used?: number[];                              // 셈에 들어간 기록(Audit.items의 i). credits·courses만
}
