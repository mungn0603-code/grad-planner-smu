// 전공제도 데이터(ADR 0024)를 rules.json·sets.csv에 넣는다.
// 다시 돌려도 같은 결과가 나온다: 이 도구가 만든 세트(src에 MARK)는 지우고 다시 만들고, 이수구분·블록·정책은 같은 값으로 덮어쓴다.
// 사용: node etl/smu-cheonan/major-system.ts
import fs from 'node:fs';
import { parseCsv } from '../../engine/data.ts';

const DIR = new URL('../../data/smu-cheonan/', import.meta.url);
const MARK = '[ADR 0024]';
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

// 3. 블록: 프로그램마다 배정된 과목 학점, 편입생 교양 영역, 한국어졸업인증, 마이크로전공 겹침 금지
const depts = Object.keys(rules.programs).filter(id => rules.programs[id].college);
for (const id of [...depts, 'ism', ...lf.map(x => x.id)]) rules.blocks[`m2.${id}`] = { id: 'm2', label: '전공 학점', credits: '$need', of: { tags: [`@${id}`] } };
rules.blocks['gearea.transfer'] = { id: 'gearea', label: '교양 필수 영역(편입생 기준 확인 필요)', check: 'transfer.gearea',
  hint: '편입생에게 이 기준이 같은지 학점플래너 데이터로는 알 수 없습니다. 샘물 학점이수상황표에서 확인하고, 충족했으면 켜 주세요.' };
for (const lv of [4, 3]) rules.blocks[`topik.${lv}`] = { id: 'topik', label: `한국어졸업인증(TOPIK ${lv}급 이상)`, check: 'topik', min: lv,
  hint: `외국인특별전형 입학생은 한국어능력시험(TOPIK) ${lv}급 이상 성적으로 한국어졸업인증을 받아야 졸업합니다.` };
rules.blocks['md.all'].disjoint = true;
// 마이크로전공은 학점교류로 이수 불가(마이크로전공 안내)
for (const r of rules.blocks['md.all'].all) r.of = { ...r.of, not: { tags: ['src.exchange'] } };

// 4. 외국인특별전형 한국어졸업인증: 예·능계열 3급(예술대학·디자인대학·스포츠 학과, 사용자 결정 2026-11-08), 나머지 4급
const art = depts.filter(id => /예술대학|디자인대학/.test(rules.programs[id].college) || /^sport/.test(id));
rules.policy.extra = [
  { when: { student: 'international' }, use: 'topik.3', programs: art },
  { when: { student: 'international' }, use: 'topik.4', programs: depts.filter(id => !art.includes(id)) },
];

// 5. 세트
const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const line = (r: Record<string, string>) => [r.program, r.role, r.from, r.to, r.with, r.admission, r.student, r.blocks, r.vars, q(r.src)].join(',');
const setVars = (v: string, o: Record<string, number>) => {
  const m = new Map(v.split(';').filter(Boolean).map(kv => kv.split('=') as [string, string]));
  for (const [k, x] of Object.entries(o)) if (m.has(k)) m.set(k, String(x));
  return [...m].map(([k, x]) => `${k}=${x}`).join(';');
};
const out: string[] = [];
for (const r of rows.filter(r => r.role === 'primary' && r.with === 'single')) {
  const base = { ...r, with: 'exempt' };
  out.push(line({ ...base, vars: setVars(r.vars, { deep: 0, ext: 0 }),
    src: `${MARK} 심화전공 이수 제외 대상(학사안내 advancedDegree.do): 심화전공 숫자에서 전공심화만 0 · ${r.src}` }));
  out.push(line({ ...base, admission: 'transfer', blocks: r.blocks.replace(/gearea\.[a-z_]+/, 'gearea.transfer'), vars: setVars(r.vars, { major: 60, deep: 0, ext: 0 }),
    src: `${MARK} 편입생: 심화전공 이수 불가, 전공 60(2024학년도 편입생 오리엔테이션, 교무처 학사운영팀) · ${r.src}` }));
  out.push(line({ ...base, admission: 'bachelor', blocks: r.blocks.split('+').filter(b => !b.startsWith('gearea.')).join('+'),
    vars: setVars(r.vars, { total: 65, major: 60, deep: 0, ge: 0, ext: 0 }),
    src: `${MARK} 학사편입: 총 65 = 전공 60 + 5, 전적대 인정 없음(같은 자료)` }));
}
const yrs = ['2022', '2026'];
for (const id of depts) {
  out.push(line({ program: id, role: 'second', from: yrs[0], to: yrs[1], with: '', admission: '', student: '', blocks: `m2.${id}`, vars: 'need=36',
    src: `${MARK} 다전공(2,3전공) 전공 36(천안 2026학년도 입학자 졸업이수학점표, credits.do 763380) · 학번별 다전공 36은 V44 units.json req와 같음` }));
  out.push(line({ program: id, role: 'minor', from: yrs[0], to: yrs[1], with: '', admission: '', student: '', blocks: `m2.${id}`, vars: 'need=21',
    src: `${MARK} 부전공(2,3전공) 전공 21(같은 표)` }));
}
out.push(line({ program: 'ism', role: 'second', from: yrs[0], to: yrs[1], with: '', admission: '', student: '', blocks: 'm2.ism', vars: 'need=36',
  src: `${MARK} 자기설계융합전공을 다전공으로 이수 시 36(학사안내 multiMajor3.do)` }));
for (const { id, src } of lf) out.push(line({ program: id, role: 'second', from: yrs[0], to: yrs[1], with: '', admission: '', student: '', blocks: `m2.${id}`, vars: 'need=36',
  src: `${MARK} 연계·융합전공 36학점 이상(학사안내 multiMajor2.do) · 교육과정 ${src.join(' ')}` }));

fs.writeFileSync(new URL('rules.json', DIR), JSON.stringify(rules, null, 1) + '\n');
fs.writeFileSync(new URL('sets.csv', DIR), [head, ...keep, ...out].join('\n') + '\n');
console.log(`세트 ${out.length}개, 학과 ${depts.length}개(예·능 ${art.length}개)`);
