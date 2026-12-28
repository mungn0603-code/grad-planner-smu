// 2026-2학기 천안 학사안내(교무팀 767412)의 졸업이수학점표·교양 이수기준과 맞는지 본다(ADR 0054)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadUniv, ROOT } from './load.node.ts';
import { audit, find, resolve } from './audit.ts';
import { nameKey } from './data.ts';
import { plan } from './plan.ts';
import type { Enrollment, Profile, Result } from './types.ts';

const ctx = loadUniv(path.join(ROOT, 'data', 'smu-cheonan'));
type Ext = Profile['programs'];
const P = (id: string, year: number, over: Partial<Profile> = {}, ext: Ext = []): Profile => ({ univ: 'smu-cheonan', catalogYear: year, admission: 'freshman', student: 'domestic',
  startSemester: 1, programs: [{ id, role: 'primary' }, ...ext], now: '2026-2', leaves: [], checks: {}, ...over });
const run = (p: Profile, es: Enrollment[] = []) => audit(p, es, ctx).programs[0].result;
const need = (p: Profile, id = 'major') => find(run(p), id)?.need;
const D: Ext = [{ id: 'german', role: 'second' }], M: Ext = [{ id: 'smnihongo', role: 'minor' }];

test('2022학번: 다전공 주전공 36, 부전공은 공과대학 74·그 밖 60, 둘 다 하면 45', () => {
  assert.deepEqual([need(P('smkorean', 2022, {}, D)), need(P('smkorean', 2023, {}, D))], [36, 45]);
  assert.deepEqual([need(P('software', 2022, {}, M)), need(P('me', 2022, {}, M)), need(P('smkorean', 2022, {}, M)), need(P('software', 2023, {}, M))], [74, 60, 60, 60]);
  assert.deepEqual([need(P('smkorean', 2022, {}, [...D, ...M])), need(P('smkorean', 2023, {}, [...D, ...M])), need(P('smkorean', 2022, { vars: { major: 36 } }, [...D, ...M]))], [45, 45, 45]);
});

test('지능형로봇공학과 부전공은 24, 지능형로봇공학과 학생이 하는 다른 부전공은 21', () => {
  const minor = (primary: string, id: string) => { const p = P(primary, 2024, {}, [{ id, role: 'minor' }]); return find(audit(p, [], ctx).programs[1].result, 'm2')?.need; };
  assert.equal(minor('software', 'irobot'), 24);
  assert.equal(minor('irobot', 'software'), 21);
  assert.equal(need(P('irobot', 2024, {}, [{ id: 'software', role: 'minor' }]), 'ext'), 21);
});

test('간호학과는 다전공·부전공으로 이수할 수 없다', () => {
  assert.deepEqual(ctx.univ.sets.filter(s => s.program === 'nursing' && ['second', 'minor'].includes(s.when?.role ?? '')), []);
});

test('편입생: 전공은 공과대학 75(2022학번 74)·간호 94·그 밖 60, 교양 필수 영역은 이수 의무 없음', () => {
  const t = { admission: 'transfer' as const, startSemester: 5 };
  assert.deepEqual([['software', 2023], ['software', 2022], ['me', 2022], ['irobot', 2024], ['nursing', 2024], ['smkorean', 2024]].map(([g, y]) => need(P(g as string, y as number, t))), [75, 74, 60, 60, 94, 60]);
  assert.equal(find(run(P('software', 2023, t)), 'gearea'), undefined);
  assert.equal(need(P('software', 2023, t), 'ge'), 33);
});

test('외국인특별전형: 전공 60, 기초컴퓨터 면제. 샘물 숫자가 와도 문서 기준을 쓴다', () => {
  const p = P('software', 2024, { student: 'international', vars: { major: 75, deep: 15 } }), r = run(p);
  assert.deepEqual([find(r, 'major')?.need, find(r, 'deep')?.need ?? 0], [60, 0]);
  const b = find(r, 'basic')!;
  assert.deepEqual([b.need, b.children!.map(c => c.id.split('.').slice(-2).join('.'))], [2, ['basic.0', 'basic.1']]);
  assert.equal(find(r, 'ge')?.need, 33); // 면제돼도 교양 학점은 그대로
});

test('장애학생 등록·기초영어 대체 승인을 표시하면 그 칸만 빠진다', () => {
  const cells = (p: Profile) => find(run(p), 'basic')!.need;
  assert.deepEqual([cells(P('software', 2024)), cells(P('software', 2024, { waive: ['disability'] })), cells(P('software', 2024, { waive: ['english'] }))], [4, 1, 3]);
  assert.equal(cells(P('software', 2022, { waive: ['english'] })), 4); // 2023학번부터
});

test('이름만 바뀐 과목(HBLA5202)은 옛 이름·새 이름 모두 같은 칸을 채운다', () => {
  const cell = (name: string) => find(run(P('software', 2024), [{ code: 'HBLA5202', name, category: '교필', credits: 2, term: '2026-1', grade: 'A0' }]), 'basic')!.children![3] as Result;
  assert.deepEqual([cell('문제해결과인공지능').ok, cell('알고리즘과게임콘텐츠').ok], [true, true]);
});

test('추천: 이름이 같은 다른 번호 과목은 한 번만(스마트모빌리티), 면제된 과목은 추천하지 않는다', () => {
  const names = (p: Profile) => plan(p, [], ctx).rows.map(r => r.name.replace(/\s/g, ''));
  const r = names(P('irobot', 2026, { now: '2026-1' }));
  assert.equal(new Set(r).size, r.length);
  const i = names(P('software', 2026, { now: '2026-1', student: 'international' }));
  assert.ok(!i.includes('컴퓨팅사고와데이터의이해') && !i.includes('문제해결과인공지능'));
});

// ── 학교 졸업이수학점표(2022~2026, 천안) 전체를 읽어 모든 학과·학번·전공제도 숫자와 맞춰 본다. 손으로 옮긴 숫자가 어디서 틀려도 여기서 걸린다 ──
type Row = { ge?: number; single: number; deep: number; double?: number; second?: number; minorMain?: number; minor?: number; total: number };
const DOC = path.join(ROOT, 'data', 'smu-cheonan', 'rules-docs', '05_졸업');
const nm = (s: string) => s.replace(/[\s·ㆍ・]/g, '');
const OLD: Record<string, string> = { 러시아어권지역학전공: 'smurussia', 식물식품공학과: 'plant', 스포츠경영전공: 'sportindustry', 사회체육전공: 'sportforall' }; // 표에 적힌 옛 이름
const idOf = (name: string) => OLD[nm(name)] ?? Object.keys(ctx.univ.programs).find(id => ctx.univ.programs[id].college && nm(ctx.univ.programs[id].name) === nm(name));
function table(year: number, file: string): Map<string, Row> {
  const out = new Map<string, Row>(), lines = fs.readFileSync(path.join(DOC, `credits-${file}.md`), 'utf8').split('\n').map(l => l.replace(/　/g, ' ').trim());
  const put = (name: string, r: Row) => { const id = idOf(name); if (id) out.set(id, r); };
  if (year === 2022) for (const l of lines) { // 교필|교선|기초|심화|선택|기초|필수|선택|부전공|졸업
    const c = l.split('|').map(x => x.trim()), n = c.slice(-10).map(Number), name = c[c.length - 11];
    if (c.length < 11 || n[9] !== 130 || !name) continue;
    const single = n[2] + n[3] + n[4], ext = n[5] + n[6] + n[7]; // 주전공은 학사안내 '다전공·부전공 이수 학점'(2018~2022학번): 다전공 36, 부전공 60(74) = 심화전공 숫자
    put(name, { ge: n[0] + n[1], single, deep: n[3], ...(n[8] ? { double: 36, second: ext, minorMain: single, minor: n[8] } : {}), total: n[9] });
  } else if (year < 2026) for (const l of lines) {
    const m = l.match(/^(\D+?)\s+([\d ]+)$/); if (!m) continue;
    const n = m[2].split(/ +/).map(Number); if (n[n.length - 1] !== 130) continue;
    if (year === 2023) n.splice(0, 2, n[0] + n[1]); // 2023년 표만 교양을 필수·선택으로 나눠 적었다
    put(m[1], { ge: n[0], deep: n[1], single: n[1] + n[2], ...(n.length === 8 ? { double: n[3], second: n[4], minorMain: n[5], minor: n[6] } : {}), total: 130 });
  } else { // 2026년 표는 칸을 합쳐 적어, 숫자 묶음이 바로 위 학과부터 다음 묶음 앞 학과까지 적용된다
    const head = lines.flatMap((l, i) => (/^전공 \d+학점$/.test(l) && /전공심화/.test(lines[i + 1] ?? '') ? [i] : []));
    head.forEach((h, k) => {
      const body = lines.slice(h, (head[k + 1] ?? lines.length + 1) - 1), t = body.join(' '), n = [...t.matchAll(/전공 ?(\d+)학점/g)].map(m => +m[1]), ge = t.match(/교양 (\d+)학점/);
      const r: Row = { ...(ge ? { ge: +ge[1] } : {}), single: n[0], deep: +t.match(/전공심화 (\d+)/)![1], ...(n.length > 1 ? { double: n[1], second: n[2], minorMain: n[3], minor: n[4] } : {}), total: 130 };
      for (const name of [lines[h - 1], ...body]) put(name, r);
    });
  }
  return out;
}

test('졸업이수학점표 2022~2026: 모든 학과의 심화전공·다전공·부전공 숫자가 표와 같다', () => {
  const bad: string[] = []; let cells = 0;
  for (const [year, file] of [[2022, '첨부10'], [2023, '첨부8'], [2024, '첨부6'], [2025, '첨부4'], [2026, '첨부1']] as const) {
    const t = table(year, file); assert.ok(t.size >= 33, `${year}: 표에서 읽은 학과 ${t.size}개`);
    for (const id of new Set(ctx.univ.sets.filter(s => ctx.univ.programs[s.program]?.college && s.when?.role === 'primary' && s.years[0] <= year && year <= s.years[1]).map(s => s.program)))
      if (!t.has(id)) bad.push(`${year} ${id}: 표에 없음`);
    for (const [id, d] of t) {
      const eq = (what: string, got: number | undefined, want: number | undefined) => { cells++; if (got !== want) bad.push(`${year} ${id} ${what}: 앱 ${got} ≠ 표 ${want}`); };
      const other = id === 'german' ? 'smkorean' : 'german', x = (ext: Ext) => run(P(id, year, {}, ext)), v = (r: Result, k: string) => find(r, k)?.need;
      const s = x([]); eq('졸업', v(s, 'total'), d.total); eq('전공', v(s, 'major'), d.single); eq('전공심화', v(s, 'deep'), d.deep); if (d.ge) eq('교양', v(s, 'ge'), d.ge);
      const asExt = (role: 'second' | 'minor') => ctx.univ.sets.some(z => z.program === id && z.when?.role === role) ? find(audit(P(other, year, {}, [{ id, role }]), [], ctx).programs[1].result, 'm2')?.need : undefined;
      eq('다전공으로', asExt('second'), d.second); eq('부전공으로', asExt('minor'), d.minor);
      eq('다전공 시 주전공', v(x([{ id: other, role: 'second' }]), 'major'), d.double); eq('부전공 시 주전공', v(x([{ id: other, role: 'minor' }]), 'major'), d.minorMain);
      if (d.double) eq('다·부전공 동시 주전공', v(x([{ id: other, role: 'second' }, { id: other === 'german' ? 'smuchina' : 'german', role: 'minor' }]), 'major'), 45);
    }
  }
  assert.deepEqual(bad, [], `${cells}칸 중 ${bad.length}칸 다름`);
});

// 요건이 이름으로 찾는 과목은 교육과정에 있어야 한다. 학교가 과목 이름을 바꾸면 여기서 걸린다. 아래는 교육과정에서 없어진 과목(옛 기록 인정용)
const GONE = ['EnglishforAcademicPuposes', 'EnglishFoundations', 'EnglishFoundation', '컴퓨팅사고와게임디자인', '컴퓨팅사고와문제해결I', '컴퓨팅사고와문제해결II', '알고리즘과게임콘텐츠', '한국의세계유산',
  '국제사회와정치', '디자인과생활', '교양과인성(연극전공)', '교양과인성(스마트정보통신)', '교양과인성(정보보안)', 'IT트렌드와이슈I', '디자인프레젠테이션', '물리현상의이해', '아두이노', 'IT인들의 it템',
  '디지털플랫폼시대의 기술, 언어, 예술', '혁신융합스타트업', '실전융합창업프로젝트'];
test('요건에 적힌 과목 이름은 교육과정에 있거나, 없어진 과목으로 확인한 이름이다', () => {
  const key = (s: string) => nameKey(s, []), known = new Set([...GONE.map(key), ...Object.values(ctx.catalogs).flatMap(c => Object.values(c.editions).flat().map(r => key(r.n)))]), miss = new Set<string>();
  const walk = (x: unknown): void => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) if (k === 'names') (v as string[]).forEach(n => known.has(key(n)) || miss.add(n)); else walk(v); };
  walk(ctx.univ.blocks); assert.deepEqual([...miss], []);
});

test('교육과정에서 이름만 바뀐 과목은 규칙을 따로 고치지 않아도 같은 과목으로 본다', () => {
  // 기록에는 처음 보는 이름, 학수번호는 그대로
  const c = find(run(P('software', 2024), [{ code: 'HBLA5201', name: '다음에바뀔이름', category: '교필', credits: 2, term: '2026-1', grade: 'A0' }]), 'basic')!.children![2];
  assert.equal(c.ok, true);
  // 같은 학수번호를 다른 과목에 다시 쓴 경우는 다른 과목이다(AR·VR HBIT0011: 2022 디자인스튜디오Ⅱ, 2024 포트폴리오)
  const it = resolve(P('arvr', 2022), [{ code: 'HBIT0011', name: 'AR‧VR디자인스튜디오Ⅱ', category: '1전선', credits: 3, term: '2023-1', grade: 'A0' }], ctx).items[0];
  assert.equal(it.keys.size, 1);
});

test('핵심역량은 서로 다른 역량 2개, 균형교양 자연·공학은 2024학번부터 한 영역(학사안내 16~17쪽)', () => {
  const have = (id: string, y: number, cell: string, codes: string[]) =>
    find(audit(P(id, y), codes.map(code => ({ code, term: `${y}-1`, grade: 'A0' })), ctx).programs[0].result, cell)!;
  assert.equal(have('visual', 2025, 'core', ['HBLB5060', 'HBLB5075']).ok, false); // 둘 다 창의적문제해결
  assert.equal(have('visual', 2025, 'core', ['HBLB5060', 'HBLA5063']).ok, true);  // 창의적문제해결 + 윤리실천
  const bal = ['HBLC5003', 'HBLC5049', 'HBLG1007'];                               // 자연, 공학, 인문
  assert.equal(have('visual', 2023, 'bal', bal).ok, true);
  assert.equal(have('visual', 2024, 'bal', bal).ok, false);
  assert.equal(have('software', 2023, 'bal', bal).have, 2);                       // 공학 소속: 공학만 빠진다
  assert.equal(have('software', 2024, 'bal', bal).have, 1);                       // 자연도 빠진다(학사안내 17쪽 예시)
});
// 학교 교양 과목표(천안 2026)의 모든 과목이 같은 영역으로 앱에 있는지 표를 직접 읽어 비교한다
test('천안 2026 교양 과목표: 과목·영역이 표와 같다', () => {
  const D = path.join(ROOT, 'data/smu-cheonan/rules-docs/13_교양'), ge = new Map(ctx.catalogs.ge.editions['2026'].map(r => [r.c, r]));
  const UNREAD = ['HBLF7843', 'HBLF7844']; // 표의 과목 이름이 깨져 읽을 수 없는 한양대 e-러닝 두 과목
  let n = 0;
  for (const f of ['기초교양', '핵심교양', '균형교양', '일반교양']) for (const l of fs.readFileSync(path.join(D, `천안_2026_${f}.md`), 'utf8').split('\n')) {
    const c = l.match(/\bHBL[A-Z]\d{4}/)?.[0]; if (!c || UNREAD.includes(c)) continue;
    const r = ge.get(c); assert.ok(r, `${f} ${l}`); n++;
    if (f === '핵심교양') assert.equal(r.a, `핵심·${l.split(' ')[1].replace(/역량$/, '')}`, l);
    if (f === '균형교양') assert.equal(r.a, `균형·${l.split(' ')[1]}`, l);
  }
  assert.ok(n > 200, String(n));
});

// 수업안내 재수강: 학수번호가 같으면 재수강이고 이전 성적은 취소된다. 교육과정에 없는 과목(없어진 교양)도, 나중에 다른 과목이 된 학수번호도 같다
test('학수번호와 이름이 같은 과목을 다시 들으면 교육과정에 있든 없든 한 번만 센다', () => {
  const total = (id: string, code: string, name: string, category: string) => {
    const a = audit(P(id, 2022), [{ code, name, credits: 3, category, term: '2022-2', grade: 'C0' }, { code, name, credits: 3, category, term: '2025-1', grade: 'A0' }], ctx);
    return [find(a.programs[0].result, 'total')!.have, a.gpa!.gpa];
  };
  assert.deepEqual(total('visual', 'HBZZ0001', '없어진교양', '교선'), [3, 4]);
  assert.deepEqual(total('visual', 'HBIA3302', '패키지디자인', '1전선'), [3, 4]); // 2025학년도부터 이 학수번호는 패키지디자인워크숍
});
test('이론·실습으로 나뉜 과목은 서로의 재수강이 아니다: 실습 F는 이론을 들어도 평점에 남는다', () => {
  const a = audit(P('green', 2024), [{ code: 'HBEC0038', credits: 2, term: '2024-2', grade: 'F' }, { code: 'HBJG4143', credits: 3, term: '2025-2', grade: 'A0' }], ctx);
  assert.equal(a.gpa!.gpa, 12 / 5);
});

// 마이크로전공 중복 이수 인정(시행세칙 개정, 2026-11-26 안내 770704): 2개로 졸업하면 마이크로전공마다 3학점까지 전공·교양과 겹쳐 인정한다
test('마이크로전공: 전공으로 센 과목은 하나당 3학점까지 겹쳐 인정하고 총학점에는 한 번만 넣는다', () => {
  const p = P('green', 2024, {}, [{ id: 'md', role: 'micro' }]), codes = ['HBEC0021', 'HBEC0006', 'HBEC0018', 'HBEC0010']; // 단백질 생화학, 3학점씩
  const r = (major: number) => { const a = audit(p, codes.map((code, i) => ({ code, credits: 3, term: '2025-1', grade: 'A0', category: i < major ? '1전선' : '1MD' })), ctx);
    return [find(a.programs[1].result, 'md.protein-biochem')!.ok, find(a.programs[0].result, 'total')!.have, find(a.programs[0].result, 'major')!.have]; };
  assert.deepEqual([r(0), r(1), r(2)], [[true, 12, 0], [true, 12, 3], [false, 12, 6]]);
});
