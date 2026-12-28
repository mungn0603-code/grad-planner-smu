// 전공제도 데이터(ADR 0024)와 2026-2학기 천안 학사안내 대조 결과(ADR 0054)를 rules.json·sets.csv에 넣는다.
// 다시 돌려도 같은 결과가 나온다: 이 도구가 만든 세트(src에 MARK)는 지우고 다시 만들고, 이수구분·블록·정책은 같은 값으로 덮어쓴다.
// 사용: node etl/smu-cheonan/major-system.ts
import fs from 'node:fs';
import { parseCsv } from '../../engine/data.ts';

const DIR = new URL('../../data/smu-cheonan/', import.meta.url);
const MARK = '[ADR 0024]', GUIDE = '[ADR 0054] 2026-2학기 천안 학사안내(교무팀 767412)';
const rules = JSON.parse(fs.readFileSync(new URL('rules.json', DIR), 'utf8'));
const csv = fs.readFileSync(new URL('sets.csv', DIR), 'utf8');
const [head, ...lines] = csv.split('\n').filter(Boolean);
const keep = lines.filter(l => !l.includes(MARK));
const rows = parseCsv([head, ...keep].join('\n'));

// 1. 다전공·부전공 이수구분의 종류(학교 2026-2 이수구분 정정 안내의 코드 + 샘물 이수구분 코드표). 종류로 학생이 고른 프로그램에 과목을 배정한다
// 샘물 코드표: K-MOOC 학점인정 신청 화면(ugdCStdKmoocSbjAply)의 dsCmpDivRcd 48개, 2026-11-22 사용자 계정으로 확인(이슈 #89). 학기 = 학부기초, 복필·복선 = 옛 복수전공
const FAM: Record<string, string[]> = {
  'm2.dept': ['2학기', '2전필', '2전선', '2전심', '3학기', '3전필', '3전선', '3전심', '4학기', '4전필', '4전선', '4전심', '복필', '복선'],
  'm2.linked': ['연필', '연선', '2연필', '2연선'],
  'm2.fusion': ['융필', '융선', '2융필', '2융선'],
  'm2.minor': ['1부심', '1부선', '2부심', '2부선', '1부필', '2부필', '1부학기', '2부학기'],
};
for (const [tag, cats] of Object.entries(FAM)) for (const c of cats) rules.categories[c] = ['major2', tag];
// 주전공·교양·교직 쪽 코드표 이름. 전적대학이수학점은 이수구분별 인정학점(recg)으로 따로 받으므로 졸업 학점에만
const MORE: Record<string, string[]> = { '1전필': ['major'], '1학기': ['major'], 교기: ['ge'], '2교직': ['teach'], '3교직': ['teach'], '4교직': ['teach'], 부교직: ['teach'], '2부교직': ['teach'], 전적대학이수학점: [] };
Object.assign(rules.categories, MORE);
rules.policy.assign = {
  tag: 'major2',
  by: {
    second: { tag: 'm2.dept', cat: '2전선' },
    minor: { tag: 'm2.minor', cat: '1부선' },
    linked: { tag: 'm2.linked', cat: '연선' },
    fusion: { tag: 'm2.fusion', cat: '융선' },
    ism: { tag: 'm2.dept', cat: '2전선' }, // 자기설계융합전공 과목의 성적표 이수구분은 확인 불가 → 다전공과 같게 둔다
  },
};

// 1-1. 이름이 바뀌거나 합쳐진 학과(학사안내 10쪽 '기존 소속'). 한 이름이 두 학과로 갈린 것(컴퓨터공학과, 2024학번까지의 스포츠융합학부)은 학생이 고른다
const AKA: Record<string, string[]> = {
  smkorean: ['한국언어문화학과', '한국어문학과'], smnihongo: ['일본어문학과'], smuchina: ['중국어문학과'], depenglish: ['영어영문학과'], depfrance: ['프랑스어문학과'], german: ['독일어문학과'],
  smurussia: ['러시아어문학과', '러시아어권지역학전공'], visual: ['시각디자인전공', '시각디자인학과'], fashion: ['패션디자인학과'], textile: ['텍스타일디자인학과'], interior: ['실내디자인전공', '실내디자인학과'],
  ceramic: ['세라믹디자인학과'], industrial: ['산업디자인학과'], movie: ['영화영상학과'], dramatics: ['연극학과'], performance: ['무대미술학과'], cartoonani: ['만화ㆍ애니메이션학과', '만화·애니메이션학과'],
  culturalart: ['문화예술경영학과'], photo: ['사진영상미디어학과', '사진영상콘텐츠학과'], digital: ['디지털콘텐츠학과', 'AI미디어콘텐츠전공'], aimedia: ['디지털콘텐츠학과', '디지털콘텐츠전공'],
  globaladm: ['글로벌금융경영학과', '금융경영학과', '보험경영학과'], plant: ['식물식품공학과'], greensmartcity: ['환경조경학과'], sportindustry: ['스포츠경영전공'], sportforall: ['사회체육전공'],
  sports: ['스포츠산업학과', '사회체육학과', '스포츠경영전공', '사회체육전공'], primeee: ['컴퓨터시스템공학과'], software: ['컴퓨터소프트웨어공학과'], it: ['정보통신공학과'], green: ['의생명공학과', '환경공학과'],
  dis: ['정보보호공학과'], irobot: ['지능형로봇공학과'],
};
for (const [id, aka] of Object.entries(AKA)) rules.programs[id].aka = aka;

// 2. 자기설계융합전공: 학교 카탈로그가 없고 교육과정은 학생이 넣는다(Profile.own, id 'ism')
rules.programs.ism = { name: '자기설계융합전공', catalogs: [], kind: 'ism' };

// 2-1. 연계·융합전공(raw/linked-fusion.json, 천안 교육과정표 PDF 2023~2026에서 추출): 전공마다 카탈로그·프로그램
const LF: Record<string, string> = {
  '디지털경영학연계전공': 'lk-digitalbiz', '스마트웹&앱연계전공': 'lk-smartwebapp', '글로벌커뮤니케이션연계전공': 'lk-globalcomm',
  '글로벌문화콘텐츠연계전공': 'lk-globalculture', '스토리텔링연계전공': 'lk-storytelling', 'AI영상디자인연계전공': 'lk-aivideo',
  '빅데이터융합전공': 'fu-bigdata', '글로벌데이터경영융합전공': 'fu-globaldata', '글로벌마케팅융합전공': 'fu-globalmkt',
  '라이프스타일융합전공': 'fu-lifestyle', '로봇AI융합전공': 'fu-robotai', '스마트게임&콘텐츠융합전공': 'fu-smartgame',
  '스마트리빙디자인융합전공': 'fu-smartliving', '트랜스미디어디자인융합전공': 'fu-transmedia', '미래모빌리티융합시스템융합전공': 'fu-mobility',
  '디스플레이-반도체소부장융합전공': 'fu-display', '에너지융합전공': 'fu-energy',
};
const lfRaw = JSON.parse(fs.readFileSync(new URL('../../etl/smu-cheonan/raw/linked-fusion.json', import.meta.url), 'utf8'));
// 과목의 학년·학기(y·s·alt)는 개설 학과 교육과정을 따른다: 학과 카탈로그 최신 판에 같은 학수번호가 있으면 그 값(파일 이름 순서로 처음 찾은 것)
const lfIds = new Set(Object.values(LF));
const owner = new Map<string, Record<string, unknown>>();
for (const f of fs.readdirSync(new URL('gen/', DIR)).sort()) {
  const c = JSON.parse(fs.readFileSync(new URL(`gen/${f}`, DIR), 'utf8'));
  if (!c.editions || lfIds.has(c.id)) continue;
  const eds = Object.keys(c.editions).sort(); for (const r of c.editions[eds[eds.length - 1]] ?? []) if (!owner.has(r.c)) owner.set(r.c, r);
}
const lf: { id: string; src: string[] }[] = [];
for (const [name, e] of Object.entries<any>(lfRaw.programs)) {
  const id = LF[name]; if (!id) throw new Error(`연계·융합전공 id 없음: ${name}`);
  rules.programs[id] = { name, catalogs: [id], kind: name.endsWith('연계전공') ? 'linked' : 'fusion' };
  const editions = Object.fromEntries(Object.entries<any[]>(e.editions).map(([y, rows]) => [y, rows.map(r => {
    const o = owner.get(r.c); if (!o) return r;
    const { y: _y, s: _s, alt: _a, ...rest } = r;
    return { ...rest, ...(o.y != null ? { y: o.y } : {}), ...(o.s != null ? { s: o.s } : {}), ...(o.alt != null ? { alt: o.alt } : {}) };
  })]));
  fs.writeFileSync(new URL(`gen/${id}.json`, DIR), JSON.stringify({ id, name, editions }, null, 1) + '\n');
  lf.push({ id, src: e.src });
}

// 3. 블록: 프로그램마다 배정된 과목 학점, 한국어졸업인증, 마이크로전공 겹침 금지. 간호학과는 다전공·부전공으로 이수할 수 없다(ADR 0054)
const depts = Object.keys(rules.programs).filter(id => rules.programs[id].college), extDepts = depts.filter(id => id !== 'nursing');
delete rules.blocks['m2.nursing'];
for (const id of [...extDepts, 'ism', ...lf.map(x => x.id)]) rules.blocks[`m2.${id}`] = { id: 'm2', label: '전공 학점', credits: '$need', of: { tags: [`@${id}`] } };
delete rules.blocks['gearea.transfer'];
for (const lv of [4, 3]) rules.blocks[`topik.${lv}`] = { id: 'topik', label: `한국어졸업인증(TOPIK ${lv}급 이상)`, check: 'topik', min: lv,
  hint: `외국인특별전형 입학생은 한국어능력시험(TOPIK) ${lv}급 이상 성적으로 한국어졸업인증을 받아야 졸업합니다.` };
rules.blocks['md.all'].disjoint = true;
// 마이크로전공은 학점교류로 이수 불가(마이크로전공 안내)
// 전공·교양과 겹치는 과목은 마이크로전공별 3학점까지 함께 인정한다(시행세칙 개정, 2026-11-26 안내 770704, ADR 0055)
for (const r of rules.blocks['md.all'].all) { r.of = { ...r.of, not: { tags: ['src.exchange'] } }; r.also = { credits: 3, tags: ['major', 'major2', 'ge'] }; }

// 4. 외국인특별전형 한국어졸업인증: 예·능계열 3급(예술대학·디자인대학·스포츠 학과, 사용자 결정 2026-11-08), 나머지 4급
const art = depts.filter(id => /예술대학|디자인대학/.test(rules.programs[id].college) || /^sport/.test(id));
rules.policy.extra = [
  { when: { student: 'international' }, use: 'topik.3', programs: art },
  { when: { student: 'international' }, use: 'topik.4', programs: depts.filter(id => !art.includes(id)) },
  // 외국인특별전형 입학생의 전공 졸업이수학점은 별도 구분 없이 60(학사안내 15쪽). 다전공·부전공을 하면 그 표를 따른다(이때 기준은 확인 불가)
  { when: { student: 'international', with: 'exempt' }, vars: { major: 60, deep: 0 } },
  // 다전공과 부전공을 함께 이수하면 주전공 45(졸업이수학점표 주석). 2022학번은 다전공만 하면 36이라 이 줄이 필요하다
  { when: { with: 'both' }, vars: { major: 45 } },
];

// 4-1. 교양 이수 기준 면제(ADR 0054, 학사안내 17~19쪽). 면제돼도 교양 전체 학점은 줄지 않는다
// 기초교양 칸 id: 1 기초영어 또는 기초수학, 2 컴퓨터1, 3 컴퓨터2
delete rules.policy.transferUnknown;
rules.policy.transferSkip = ['gearea']; // 일반·학사편입: 입학 시 학점인정, 이수 의무 없음
rules.policy.waive = [
  { when: { student: 'international' }, ids: ['basic.2', 'basic.3'] },
  { key: 'disability', label: '장애학생지원센터 등록 학생', hint: '기초영어·기초컴퓨터 이수 면제', when: { admission: 'freshman' }, ids: ['basic.1', 'basic.2', 'basic.3'] },
  { key: 'english', label: '기초영어 대체 승인', hint: '공인어학성적으로 샘물에서 승인받은 학생', from: 2023, when: { admission: 'freshman' }, ids: ['basic.1'] },
];
// 학수번호는 그대로 두고 이름만 바뀐 과목: HBLA5202 알고리즘과게임콘텐츠 → 문제해결과인공지능
for (const [id, b] of Object.entries<any>(rules.blocks)) if (id.startsWith('gearea.')) {
  const cells = b.all.find((x: any) => x.id === 'basic').all;
  cells.forEach((c: any, i: number) => { cells[i] = { id: `basic.${i}`, ...c }; });
  cells[3].label = '문제해결과인공지능(옛 알고리즘과게임콘텐츠)';
  if (!cells[3].of.names.includes('문제해결과인공지능')) cells[3].of.names.unshift('문제해결과인공지능');
}
// 4-2. 상명핵심역량교양은 5개 역량 중 서로 다른 2개 역량에서 1과목씩(학사안내 16쪽, 모든 학번). 과목별 역량은 천안 2026 핵심교양 과목표
const CORE: Record<string, string[]> = {
  전문지식탐구: ['know', 'HBLB5070', 'HBLB5071', 'HBLB5072'],
  창의적문제해결: ['solve', 'HBLB5060', 'HBLB5075', 'HBLB5076', 'HBLD5031'],
  융복합: ['fuse', 'HBLA5052', 'HBLB5080', 'HBLD0051', 'HBLD5009'],
  다양성존중: ['div', 'HBLA0272', 'HBLA5060', 'HBLB5058', 'HBLB5085', 'HBLF7839'],
  윤리실천: ['ethic', 'HBLA5063', 'HBLB5090', 'HBLG2017'],
};
delete rules.areas['핵심역량'];
rules.cultAreas = rules.cultAreas.filter((x: any) => !x.re.startsWith('^핵심'));
for (const [n, [id]] of Object.entries(CORE)) {
  rules.areas[`핵심·${n}`] = ['ge.core', `ge.core.${id}`];
  rules.cultAreas.push({ re: `^핵심[(]${n}`, area: `핵심·${n}` });
}
// 4-3. 균형교양 자연·공학은 2024학번부터 한 영역(학사안내 17쪽). 소속 영역이 자연·공학인 학과는 둘 다 빠지는 gearea.eng_nat을 이미 쓴다
for (const [id, b] of Object.entries<any>(rules.blocks)) if (id.startsWith('gearea.')) {
  const i = b.all.findIndex((x: any) => x.id === 'core');
  b.all[i] = { id: 'core', label: '상명핵심역량교양(서로 다른 역량)', w: 6, need: 2,
    all: Object.entries(CORE).map(([n, [c]]) => ({ label: `핵심·${n}`, courses: 1, of: { every: ['ge', `ge.core.${c}`] } })) };
}
for (const k of ['hum', 'art', 'soc']) {
  const b = structuredClone(rules.blocks[`gearea.${k}`]), bal = b.all.find((x: any) => x.id === 'bal');
  bal.all = bal.all.filter((x: any) => x.label !== '균형·공학')
    .map((x: any) => (x.label === '균형·자연' ? { label: '균형·자연/공학', courses: 1, of: { tags: ['ge.bal.nat', 'ge.bal.eng'], every: ['ge'] } } : x));
  rules.blocks[`gearea.${k}24`] = b;
}
// 교양 과목표에서 옮길 때 빠진 두 과목
const ADD = ['{"c":"HBLF7825","n":"우리없는세계포스트휴먼되기","cr":3,"t":"교선","a":"균형·예술","s":2}', '{"c":"HBLE5024","n":"아두이노, IT인들의 it템","cr":3,"t":"교선","a":"일반교양"}'];
const GE = new URL('gen/ge.json', DIR);
let ge = fs.readFileSync(GE, 'utf8').replace('"c":"HBLA5202","n":"알고리즘과게임콘텐츠"', '"c":"HBLA5202","n":"문제해결과인공지능"');
for (const [n, [, ...codes]] of Object.entries(CORE)) for (const c of codes) ge = ge.replace(new RegExp(`("c":"${c}"[^}]*"a":)"핵심역량"`), `$1"핵심·${n}"`);
for (const r of ADD) if (!ge.includes(r.slice(1, 17))) ge = ge.replace(/\}(\s*)\]/, `},${r}$1]`);
fs.writeFileSync(GE, ge);
// SM-CDR 지정 교양 이름이 교양 과목표와 조금 달라 못 알아보던 과목(같은 과목의 과목표 이름을 더한다)
const ALIAS: Record<string, string> = { '교양과인성(연극전공)': '교양과인성(연극)', '교양과인성(스마트정보통신)': '교양과인성(스마트정보통신공학)',
  '교양과인성(정보보안)': '교양과인성(정보보안공학)', 'IT트렌드와이슈I': 'IT트렌드와이슈', '알고리즘과게임콘텐츠': '문제해결과인공지능' };
for (const [id, b] of Object.entries<any>(rules.blocks)) if (id.startsWith('cdr.')) for (const c of b.all) if (c.of?.names)
  for (const [from, to] of Object.entries(ALIAS)) if (c.of.names.includes(from) && !c.of.names.includes(to)) c.of.names.push(to);

// 5. 세트
const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const line = (r: Record<string, string>) => [r.program, r.role, r.from, r.to, r.with, r.admission, r.student, r.blocks, r.vars, q(r.src)].join(',');
const setVars = (v: string, o: Record<string, number>) => {
  const m = new Map(v.split(';').filter(Boolean).map(kv => kv.split('=') as [string, string]));
  for (const [k, x] of Object.entries(o)) if (m.has(k)) m.set(k, String(x));
  return [...m].map(([k, x]) => `${k}=${x}`).join(';');
};
// 5-1. 첫 앱에서 옮긴 주전공 세트 중 학사안내 졸업이수학점표(11~12쪽)와 다른 숫자를 고친다(ADR 0054). 2022학번만 다른 값은 학번 범위를 나눈다
const eng = (id: string) => rules.programs[id].college === '공과대학', noDeep74 = ['me', 'irobot']; // 2022학번 공과대학 중 전공 60인 두 학과
const cite = (src: string, why: string) => (src.includes('[ADR 0054]') ? src : `${src} · ${GUIDE} ${why}`);
const main = rows.flatMap(r => {
  if (r.role !== 'primary' || !['double', 'minor'].includes(r.with)) return [r];
  if (r.with === 'minor' && r.program === 'irobot') r = { ...r, vars: setVars(r.vars, { ext: 21 }), src: cite(r.src, '부전공 21(24는 지능형로봇학과를 부전공으로 이수할 때)') };
  const major = r.with === 'double' ? 36 : eng(r.program) && !noDeep74.includes(r.program) ? 74 : 60;
  if (+r.from > 2022 || setVars(r.vars, { major }) === r.vars) return [r];
  return [{ ...r, to: '2022', vars: setVars(r.vars, { major }), src: cite(r.src, `2022학번 ${r.with === 'double' ? '다전공' : '부전공'} 이수 시 주전공 ${major}`) },
    ...(+r.to > 2022 ? [{ ...r, from: '2023' }] : [])];
}).flatMap(r => { // 균형교양 자연·공학 통합(4-3): 2024학번부터 다른 블록
  const b = r.blocks.replace(/gearea\.(hum|art|soc)(?=\+|$)/, 'gearea.$124');
  if (r.role !== 'primary' || b === r.blocks || +r.to < 2024) return [r];
  return [...(+r.from < 2024 ? [{ ...r, to: '2023' }] : []), { ...r, from: String(Math.max(+r.from, 2024)), blocks: b }];
});
const raw = new Map(rows.map((r, i) => [r, keep[i]])), kept = main.map(r => raw.get(r) ?? line(r)); // 안 바뀐 줄은 원래 글자 그대로 둔다
const out: string[] = [];
for (const r of main.filter(r => r.role === 'primary' && r.with === 'single')) {
  const base = { ...r, with: 'exempt' };
  out.push(line({ ...base, vars: setVars(r.vars, { deep: 0, ext: 0 }),
    src: `${MARK} 심화전공 이수 제외 대상(학사안내 advancedDegree.do): 심화전공 숫자에서 전공심화만 0 · ${r.src}` }));
  // 학사편입도 일반편입과 같다(4개 학기·65학점 인정, 전공 이수 기준 동일). 학번은 같이 졸업하는 학번이다(ADR 0055)
  for (const admission of ['transfer', 'bachelor']) out.push(line({ ...base, admission, vars: setVars(r.vars, { ...(eng(r.program) || r.program === 'nursing' ? {} : { major: 60 }), deep: 0, ext: 0 }),
    src: `${MARK} ${GUIDE} 편입생 졸업이수학점: 전공 60, 별도 기준(공과대학 2023학번~ 75·2022학번 74, 경영공학과 2022학번·지능형로봇학과 60, 간호학과 94) · ${r.src}` }));
}
const yrs = ['2022', '2026'];
for (const id of extDepts) {
  out.push(line({ program: id, role: 'second', from: yrs[0], to: yrs[1], with: '', admission: '', student: '', blocks: `m2.${id}`, vars: 'need=36',
    src: `${MARK} 다전공(2,3전공) 전공 36(천안 2026학년도 입학자 졸업이수학점표, credits.do 763380) · 학번별 다전공 36은 V44 units.json req와 같음` }));
  out.push(line({ program: id, role: 'minor', from: yrs[0], to: yrs[1], with: '', admission: '', student: '', blocks: `m2.${id}`, vars: `need=${id === 'irobot' ? 24 : 21}`,
    src: `${MARK} 부전공(2,3전공) 전공 ${id === 'irobot' ? 24 : 21}(같은 표)` }));
}
out.push(line({ program: 'ism', role: 'second', from: yrs[0], to: yrs[1], with: '', admission: '', student: '', blocks: 'm2.ism', vars: 'need=36',
  src: `${MARK} 자기설계융합전공을 다전공으로 이수 시 36(학사안내 multiMajor3.do)` }));
for (const { id, src } of lf) out.push(line({ program: id, role: 'second', from: yrs[0], to: yrs[1], with: '', admission: '', student: '', blocks: `m2.${id}`, vars: 'need=36',
  src: `${MARK} 연계·융합전공 36학점 이상(학사안내 multiMajor2.do) · 교육과정 ${src.join(' ')}` }));

fs.writeFileSync(new URL('rules.json', DIR), JSON.stringify(rules, null, 1) + '\n');
fs.writeFileSync(new URL('sets.csv', DIR), [head, ...kept, ...out].join('\n') + '\n');
console.log(`세트 ${out.length}개, 학과 ${depts.length}개(예·능 ${art.length}개)`);
