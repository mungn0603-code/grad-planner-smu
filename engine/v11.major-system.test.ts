// V11: 전공제도(ADR 0024). 여러 전공제도를 동시에 판정하고 한 과목은 한 곳에만 센다. 입학유형별 기준은 학교 자료대로
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadUniv, ROOT } from './load.node.ts';
import { audit, find, type Ctx } from './audit.ts';
import { plan } from './plan.ts';
import { takeCategory } from '../src/run.ts';
import type { Catalog, Enrollment, Profile, Rule } from './types.ts';

const ctx = loadUniv(path.join(ROOT, 'data', 'smu-cheonan'));
const P: Profile = { univ: 'smu-cheonan', catalogYear: 2023, admission: 'freshman', student: 'domestic', startSemester: 1, programs: [{ id: 'software', role: 'primary' }], now: '2026-2', leaves: [], checks: {} };
const take = (codes: string[], category: string, credits = 3): Enrollment[] => codes.map(code => ({ code, credits, category, term: '2025-1' }));
const res = (p: Profile, es: Enrollment[], id: string) => audit(p, es, ctx).programs.find(x => x.id === id)!.result;
const need = (p: Profile, id: string) => find(res(p, [], p.programs[0].id), id)?.need;

// 그린화학공학과에만 있는 과목 36학점, 건설시스템공학과에만 있는 과목(두 학과·소프트웨어학과의 모든 판에서 겹치지 않는 것)
const GREEN = ['HBEC0029', 'HBEC0033', 'HBEC0021', 'HBEC0030', 'HBEC0031', 'HBEC0010', 'HBEC0011', 'HBEC0045', 'HBJG4116', 'HBJG4148', 'HBEC0041', 'HBEC0034'];
const green36 = take(GREEN, '2전선');
const CIVIL = ['HBJG1022', 'HBJG2052', 'HBJG2081', 'HBJG2093', 'HBJG2111', 'HBJG4133', 'HBJG3131'];
const codes = (id: string) => new Set(Object.values(ctx.catalogs[id].editions).flat().map(r => r.c));
test('테스트 과목이 학과끼리 겹치지 않는다', () => {
  const [g, c, s] = ['green', 'civil', 'software'].map(codes);
  assert.ok(GREEN.every(x => g.has(x) && !c.has(x) && !s.has(x)));
  assert.ok(CIVIL.every(x => c.has(x) && !g.has(x) && !s.has(x)));
});

test('MJ01 심화전공: 주전공 75, 전공심화 15', () => {
  assert.equal(need(P, 'major'), 75);
  assert.equal(need(P, 'deep'), 15);
});

test('MJ03 제2전공: 주전공 45, 다전공은 배정된 과목만 36', () => {
  const p: Profile = { ...P, programs: [...P.programs, { id: 'green', role: 'second' }] };
  assert.equal(need(p, 'major'), 45);
  const g = res(p, green36, 'green');
  assert.equal(g.ok, true);
  assert.equal(find(g, 'm2')!.have, 36);
  assert.equal(res(p, take(GREEN.slice(1), '2전선'), 'green').ok, false); // MJ07: 하나라도 모자라면 미충족
});

test('MJ04 제2전공 + 제3전공: 교육과정에 있는 쪽으로, 한 과목은 한 전공에만', () => {
  const p: Profile = { ...P, programs: [...P.programs, { id: 'green', role: 'second' }, { id: 'civil', role: 'second' }] };
  const es = [...green36, ...take(CIVIL, '2전선')];
  const a = audit(p, es, ctx), g = a.programs.find(x => x.id === 'green')!.result, c = a.programs.find(x => x.id === 'civil')!.result;
  assert.equal(find(g, 'm2')!.have, 36);
  assert.equal(find(c, 'm2')!.have, CIVIL.length * 3);
  assert.equal(c.ok, false);
  assert.equal(find(g, 'm2')!.have + find(c, 'm2')!.have, es.reduce((s, e) => s + e.credits!, 0)); // 두 번 세지 않는다
});

test('MJ05 제2전공 + 부전공: 주전공 45, 이수구분 종류로 나눈다', () => {
  const p: Profile = { ...P, programs: [...P.programs, { id: 'green', role: 'second' }, { id: 'civil', role: 'minor' }] };
  assert.equal(need(p, 'major'), 45);
  const es = [...green36, ...take(CIVIL, '1부선')];
  assert.equal(res(p, es, 'green').ok, true);
  const c = res(p, es, 'civil');
  assert.equal(find(c, 'm2')!.need, 21);
  assert.equal(c.ok, true);
});

test('MJ06 연계·융합전공: 교육과정 과목을 연선·융선으로 36학점이면 충족, 2024에만 있던 전공도 판정', () => {
  const latest = (id: string) => { const e = ctx.catalogs[id].editions; return e[Object.keys(e).sort().pop()!]; };
  const sw = codes('software');
  const story = latest('lk-storytelling').map(r => r.c).filter(c => !sw.has(c)).slice(0, 12);
  const p: Profile = { ...P, programs: [...P.programs, { id: 'lk-storytelling', role: 'second' }] };
  assert.equal(story.length, 12);
  assert.equal(find(res(p, take(story, '연선'), 'lk-storytelling'), 'm2')!.have, 36);
  assert.equal(res(p, take(story, '연선'), 'lk-storytelling').ok, true);
  const robot = latest('fu-robotai').map(r => r.c).filter(c => !sw.has(c)).slice(0, 12);
  const q: Profile = { ...P, programs: [...P.programs, { id: 'fu-robotai', role: 'second' }] };
  assert.equal(res(q, take(robot, '융선'), 'fu-robotai').ok, robot.length === 12);
  assert.ok(Object.keys(ctx.catalogs['fu-robotai'].editions).every(y => y <= '2025')); // 2026에는 없는 융합전공
});

test('MJ06b 제2전공 + 연계전공: 같은 과목도 이수구분 종류(2전선·연선)로 나눈다', () => {
  const p: Profile = { ...P, programs: [...P.programs, { id: 'green', role: 'second' }, { id: 'lk-globalculture', role: 'second' }] };
  const gc = codes('lk-globalculture');
  const shared = [...gc].find(c => codes('depenglish').has(c))!; // 영어권지역학 과목이면서 연계전공 교육과정
  const a = audit(p, [...green36, ...take([shared], '연선')], ctx);
  assert.equal(find(a.programs.find(x => x.id === 'lk-globalculture')!.result, 'm2')!.have, 3);
  assert.equal(find(a.programs.find(x => x.id === 'green')!.result, 'm2')!.have, 36);
  const b = audit(p, take([shared], '2전선'), ctx); // 다전공 이수구분이면 연계전공 교육과정에 있어도 제2전공으로
  assert.equal(find(b.programs.find(x => x.id === 'green')!.result, 'm2')!.have, 3);
  assert.equal(find(b.programs.find(x => x.id === 'lk-globalculture')!.result, 'm2')!.have, 0);
});

test('MJ08 마이크로전공: 두 묶음이 같은 과목을 쓰면 하나로만 센다', () => {
  const p: Profile = { ...P, programs: [...P.programs, { id: 'md', role: 'micro' }] };
  const protein = take(['HBEC0021', 'HBEC0006', 'HBEC0018', 'HBEC0010'], 'MD'), chem = take(['HBEC0029', 'HBEC0030', 'HBJG4148'], 'MD'); // 화학기초는 HBEC0010을 함께 쓴다
  assert.equal(res(p, [...protein, ...chem], 'md').ok, false);
  assert.equal(res(p, [...protein, ...take(['HBEA0043', 'HBEA0035', 'HBEA0026'], 'MD')], 'md').ok, true);
});

test('MJ09 마이크로전공 2개로 채울 때 주전공 학점', () => {
  const m = (program: string, catalogYear: number) => need({ ...P, catalogYear, programs: [{ id: program, role: 'primary' }, { id: 'md', role: 'micro' }] }, 'major');
  assert.equal(m('software', 2023), 60);
  assert.equal(m('software', 2022), 74); // 2022학번 이전 공과대학
  assert.equal(m('me', 2022), 60);       // 경영공학과는 공과대학이지만 60
  assert.equal(m('nursing', 2023), 94);
});

test('MJ10 일반편입: 전공 75(공과대학), 전공심화 해당없음, 교양 필수 영역 의무 없음(ADR 0054)', () => {
  const p: Profile = { ...P, admission: 'transfer', startSemester: 5 };
  assert.equal(need(p, 'major'), 75);
  assert.equal(need(p, 'deep'), 0);
  assert.equal(need(p, 'total'), 130);
  assert.equal(find(res(p, [], 'software'), 'gearea'), undefined);
  const d: Profile = { ...p, programs: [...p.programs, { id: 'green', role: 'second' }] };
  assert.equal(need(d, 'major'), 45); // 편입생도 다전공은 할 수 있다
});

test('MJ11 학사편입: 일반편입과 같은 기준(전적대학 65학점 인정, 총 130, ADR 0055)', () => {
  const p: Profile = { ...P, admission: 'bachelor', startSemester: 5 }, t: Profile = { ...p, admission: 'transfer' };
  for (const id of ['total', 'major', 'deep', 'ge']) assert.equal(need(p, id), need(t, id), id);
  assert.equal(need(p, 'total'), 130);
  assert.equal(find(res(p, [], 'software'), 'gearea'), undefined);
});

test('MJ12 외국인특별전형: 전공심화 해당없음, 한국어졸업인증 4급(예·능계열 3급)', () => {
  const p: Profile = { ...P, student: 'international' };
  assert.equal(need(p, 'deep'), 0);
  assert.equal(need(p, 'topik'), 4);
  assert.equal(need({ ...p, programs: [{ id: 'visual', role: 'primary' }] }, 'topik'), 3);
  assert.equal(need(P, 'topik'), undefined); // 내국인에게는 없다
});

test('MJ13 이수 의무 제외 표시(공학인증 등): 전공심화만 해당없음', () => {
  const p: Profile = { ...P, exempt: true };
  assert.equal(need(p, 'major'), 75);
  assert.equal(need(p, 'deep'), 0);
});

test('MJ14 자기설계융합전공: 학생이 넣은 교육과정으로 36, 같은 종류 다전공과 나눠 배정', () => {
  const own: Catalog = { id: 'ism', name: '자기설계융합전공', editions: { '2026': CIVIL.map(c => ({ c, n: c, cr: 3, t: '2전선' })) } };
  const p: Profile = { ...P, own, programs: [...P.programs, { id: 'green', role: 'second' }, { id: 'ism', role: 'second' }] };
  const a = audit(p, [...green36, ...take(CIVIL, '2전선')], ctx);
  assert.equal(find(a.programs.find(x => x.id === 'green')!.result, 'm2')!.have, 36);
  assert.equal(find(a.programs.find(x => x.id === 'ism')!.result, 'm2')!.have, CIVIL.length * 3);
});

test('추천 행·바꾸기 후보는 들을 때의 이수구분을 함께 준다(다전공 과목은 2전선, 주전공 과목은 카탈로그 값)', () => {
  const r = plan({ ...P, now: '2023-2', programs: [...P.programs, { id: 'green', role: 'second' }] }, [], ctx);
  const g = codes('green'), s = codes('software'), only = r.rows.filter(x => g.has(x.code) && !s.has(x.code));
  assert.ok(only.length > 0 && only.every(x => x.cat === '2전선'), JSON.stringify(only.map(x => x.cat)));
  assert.ok(r.rows.filter(x => s.has(x.code)).every(x => x.cat && x.cat !== '2전선'));
  assert.ok(Object.values(r.alts).flat().every(x => x.cat));
});

test('추천: 다전공 교육과정에만 있는 과목을 다전공 이수구분으로 추천해 다전공 36을 채운다', () => {
  const p: Profile = { ...P, now: '2023-2', programs: [...P.programs, { id: 'green', role: 'second' }] };
  const r = plan(p, [], ctx);
  const g = codes('green'), s = codes('software');
  assert.ok(r.rows.filter(x => g.has(x.code) && !s.has(x.code)).length >= 12);
  assert.ok(!r.unmet.some(u => u.program === 'green'), JSON.stringify(r.unmet));
});

test('담기: 다전공 과목은 추천 이수구분(2전선)을 넣어야 다전공 칸에 든다. 카탈로그 값과 같거나 전공제도 계획 중이면 넣지 않는다', () => {
  const p: Profile = { ...P, now: '2023-2', programs: [...P.programs, { id: 'green', role: 'second' }] };
  const r = plan(p, [], ctx);
  const g = codes('green'), s = codes('software');
  const x = r.rows.find(x => g.has(x.code) && !s.has(x.code))!;
  assert.equal(x.cat, '2전선');
  const eds = ctx.catalogs.green.editions, catalogCat = eds[Object.keys(eds).sort().pop()!].find(row => row.c === x.code)?.t ?? '';
  const category = takeCategory(x.cat, catalogCat, false);
  assert.equal(category, '2전선');
  assert.equal(takeCategory(x.cat, catalogCat, true), undefined); // 전공제도 계획(가상) 중에는 실제 기록에 넣지 않는다
  assert.equal(takeCategory(catalogCat, catalogCat, false), undefined); // 카탈로그 값과 같으면 넣지 않는다
  const m2 = (es: Enrollment[]) => find(res(p, es, 'green'), 'm2')!.have;
  assert.equal(m2([{ code: x.code, term: x.term, planned: true, category }]), x.cr);
  assert.ok(m2([{ code: x.code, term: x.term, planned: true }]) < x.cr); // 이수구분 없이 담으면 다전공 칸에 들지 않는다(고친 버그)
});

// 하한(lb) 검사용: 프로그램 요건 세트를 작은 규칙으로 바꾼 사본. 학기 최소학점·추가 블록은 꺼서 하한이 요건 칸에서만 나오게 한다
const withSets = (sets: Record<string, Rule>): Ctx => ({ ...ctx, univ: { ...ctx.univ,
  sets: [...Object.entries(sets).map(([program, rule]) => ({ program, years: [2000, 2100] as [number, number], rule, src: 'test' })), ...ctx.univ.sets.filter(x => !(x.program in sets))],
  policy: { ...ctx.univ.policy, extra: [], termMin: [] } } });
const latestRows = (id: string) => { const e = ctx.catalogs[id].editions; return e[Object.keys(e).sort().pop()!]; };

test('하한: 졸업학점이 거의 찼어도 다전공 칸의 남은 학점을 센다(주전공 칸만 보던 버그)', () => {
  const s = codes('software'), gl = latestRows('green').filter(r => r.cr > 0 && !s.has(r.c)).map(r => r.c).slice(0, 8);
  const c2 = withSets({ software: { all: [{ id: 't', credits: 3, of: {} }] }, green: { all: [{ id: 'g', credits: 12, of: { codes: gl } }] } });
  const r = plan({ ...P, now: '2023-2', programs: [...P.programs, { id: 'green', role: 'second' }] }, [], c2);
  assert.equal(r.lb, 12);
});

test('하한: 칸이 14개를 넘어도 0이 되지 않는다(겹치지 않는 칸을 탐욕으로 더한다)', () => {
  const pool = latestRows('software').filter(r => r.cr > 0).map(r => r.c).filter((c, i, a) => a.indexOf(c) === i).slice(0, 30);
  assert.ok(pool.length >= 20);
  const c3 = withSets({ software: { all: pool.map((c, i): Rule => ({ id: `k${i}`, credits: 3, of: { codes: [c] } })) } });
  const r = plan({ ...P, now: '2023-2' }, [], c3);
  assert.ok(r.lb >= 45, `lb ${r.lb}`);
});

test('추천: 마이크로전공(겹침 금지)은 같은 과목을 두 묶음에 중복으로 쓰지 않는다', () => {
  for (const dept of ['visual', 'dis', 'smnihongo']) {
    const p: Profile = { ...P, catalogYear: 2025, now: '2025-2', programs: [{ id: dept, role: 'primary' }, { id: 'md', role: 'micro' }] };
    const r = plan(p, [], ctx);
    assert.ok(!r.unmet.some(u => u.program === 'md'), `${dept}: ${JSON.stringify(r.unmet)}`);
  }
});

test('추천: 주전공·융합전공 공통 과목은 필요한 쪽 이수구분으로 배정해 둘 다 채우고, 같은 과목은 1번만 추천한다', () => {
  const p: Profile = { ...P, catalogYear: 2025, now: '2025-2', programs: [{ id: 'software', role: 'primary' }, { id: 'fu-bigdata', role: 'second' }] };
  const r = plan(p, [], ctx);
  assert.ok(!r.unmet.some(u => u.program === 'fu-bigdata'), JSON.stringify(r.unmet));
  assert.ok(!r.unmet.some(u => u.id === 'major'), JSON.stringify(r.unmet));
  assert.equal(r.rows.length, new Set(r.rows.map(x => x.code)).size, '같은 과목이 두 번 추천됐다');
  assert.ok(r.rows.some(x => x.cat === '융선'));
});

test('마이크로전공은 학점교류(src: exchange) 과목으로 이수할 수 없다(마이크로전공 안내)', () => {
  const p: Profile = { ...P, programs: [...P.programs, { id: 'md', role: 'micro' }] };
  const protein = take(['HBEC0021', 'HBEC0006', 'HBEC0018', 'HBEC0010'], 'MD');
  const secondOk = take(['HBEA0043', 'HBEA0035', 'HBEA0026'], 'MD');
  assert.equal(res(p, [...protein, ...secondOk], 'md').ok, true);
  const withExchange = [...protein, ...secondOk.map((x, i) => i === 0 ? { ...x, src: 'exchange' as const } : x)];
  assert.equal(res(p, withExchange, 'md').ok, false);
});
