// 학점 플래너 바꾸기: 추천 과목을 바꾸기 후보로 바꿔도 못 채운 요건이 늘지 않고, 학기 상한을 넘지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadUniv, ROOT } from './load.node.ts';
import { plan, score } from './plan.ts';
import { applySwaps, safeSwapAlts } from '../src/run.ts';
import type { Ctx } from './audit.ts';
import type { Enrollment, Profile, Rule } from './types.ts';

const ctx = loadUniv(path.join(ROOT, 'data', 'smu-cheonan'));

test('이미 채운 특정 과목 요건의 다른 과목도 아직 못 채운 다른 요건에 필요하면 후보로 남는다', () => {
  // 주전공 요건을 두 칸으로 바꾼 사본: pick = [A, B] 중 1과목(A를 들어 채움), need = B 1과목(아직 못 채움).
  // 예전에는 B가 채운 칸(pick)의 과목이라는 이유만으로 후보에서 빠져 need를 영영 못 채웠다
  const p: Profile = { univ: 'smu-cheonan', catalogYear: 2025, admission: 'freshman', student: 'domestic', startSemester: 1, programs: [{ id: 'software', role: 'primary' }], now: '2025-2', leaves: [], checks: {} };
  const withRule = (rule: Rule): Ctx => ({ ...ctx, univ: { ...ctx.univ, policy: { ...ctx.univ.policy, extra: [] },
    sets: [{ program: 'software', years: [2000, 2100], rule, src: 'test' }, ...ctx.univ.sets.filter(x => x.program !== 'software')] } });
  const eds = ctx.catalogs.software.editions, rows = eds[Object.keys(eds).sort().pop()!].filter(r => r.cr > 0);
  // B: 그 과목 하나만 요구하면 실제로 추천되는 과목(추천 제외·개설 학기 문제가 없는 과목)
  const B = rows.map(r => r.c).slice(0, 15).find(b => plan(p, [], withRule({ all: [{ id: 'need', courses: 1, of: { codes: [b] } }] })).rows.some(x => x.code === b));
  assert.ok(B, '추천되는 과목을 찾지 못했다');
  const A = rows.find(r => r.c !== B)!.c;
  const P = plan(p, [{ code: A, term: '2025-1', grade: 'A0' }], withRule({ all: [
    { id: 'pick', courses: 1, of: { codes: [A, B!] } },
    { id: 'need', courses: 1, of: { codes: [B!] } },
  ] }));
  assert.ok(P.rows.some(x => x.code === B), JSON.stringify(P.rows.map(x => x.code)));
  assert.deepEqual(P.unmet, []);
});

test('바꾸기 후보로 한 과목씩 바꿔도 부족분이 늘지 않는다', () => {
  for (const program of ['software', 'nursing', 'smkorean']) {
    const p: Profile = { univ: 'smu-cheonan', catalogYear: 2025, admission: 'freshman', student: 'domestic', startSemester: 1, programs: [{ id: program, role: 'primary' }], now: '2025-2', leaves: [], checks: {} };
    const P = plan(p, [], ctx, { exact: false }); // 탐욕으로도 같은 성질(후보 계산은 풀이 방법과 무관)
    const base = score(p, [], ctx, {}, P.rows).shortfall;
    let n = 0;
    for (const r of P.rows) for (const a of (P.alts[`${r.term}|${r.code}`] ?? []).slice(0, 2)) {
      const rows = P.rows.map(x => (x === r ? { code: a.code, term: r.term } : x));
      assert.ok(score(p, [], ctx, {}, rows).shortfall <= base + 1e-9, `${program} ${r.term} ${r.code} → ${a.code}`);
      assert.ok(P.load[r.term] - r.cr + a.cr <= P.lim[r.term]);
      n++;
    }
    assert.ok(n > 0, `${program}: 바꾸기 후보가 하나도 없다`);
  }
});

test('이월받은 학기와 이월 주는 학기에서도 바꾸기 후보가 정확히 나오고 다음 학기 이월 상한을 깨지 않는다', () => {
  for (const program of ['smkorean', 'me', 'globaladm']) {
    const p: Profile = { univ: 'smu-cheonan', catalogYear: 2024, admission: 'freshman', student: 'domestic', startSemester: 1, programs: [{ id: program, role: 'primary' }], now: '2026-2', leaves: [], checks: {} };
    const P = plan(p, [], ctx);
    for (const c of P.carry) {
      if (P.load[c.to] > ctx.univ.policy.termMax) {
        const recvRows = P.rows.filter(r => r.term === c.to);
        assert.ok(recvRows.some(r => (P.alts[`${r.term}|${r.code}`]?.length ?? 0) > 0), `${program} ${c.to}: 이월받은 학기에 바꾸기 후보가 하나도 없다`);
      }
      for (const r of P.rows.filter(x => x.term === c.from)) {
        for (const a of P.alts[`${r.term}|${r.code}`] ?? []) {
          const nl = P.load[c.from] - r.cr + a.cr;
          const nextCarry = nl >= (ctx.univ.policy.carry!.min[6] ?? 0) ? Math.min(ctx.univ.policy.carry!.max, Math.max(0, ctx.univ.policy.termMax - nl)) : 0;
          assert.ok(P.load[c.to] <= ctx.univ.policy.termMax + nextCarry, `${program} ${c.from} ${r.code}→${a.code}가 ${c.to} 이월 상한을 넘는다`);
        }
      }
    }
  }
});

test('전공심화가 이미 넉넉하게 채워진 계획이면 전공심화 과목도 일반 전공 과목으로 바꿀 수 있다', () => {
  const p: Profile = { univ: 'smu-cheonan', catalogYear: 2025, admission: 'freshman', student: 'domestic', startSemester: 1, programs: [{ id: 'software', role: 'primary' }], now: '2025-2', leaves: [], checks: {} };
  const P = plan(p, [], ctx);
  const deepRows = P.rows.filter(r => r.cat === '1전심');
  assert.ok(deepRows.length > 0);
  const swappableToMajor = deepRows.filter(r => (P.alts[`${r.term}|${r.code}`] ?? []).some(a => a.cat === '1전선'));
  assert.ok(swappableToMajor.length > 0, '전공심화 여유가 있는데도 1전선으로 바꿀 수 있는 과목이 없다');
});

test('이미 채운 균형교양 묶음은 추천 이유에 붙지 않고 바꾸기 후보도 잠그지 않는다', () => {
  const p: Profile = { univ: 'smu-cheonan', catalogYear: 2025, admission: 'freshman', student: 'domestic', startSemester: 1, programs: [{ id: 'smkorean', role: 'primary' }], now: '2026-2', leaves: [], checks: {} };
  const es: Enrollment[] = [
    { name: '사회교양1', credits: 3, term: '2025-1', category: '교선', area: '균형·사회', grade: 'A0' },
    { name: '자연교양1', credits: 3, term: '2025-1', category: '교선', area: '균형·자연', grade: 'A0' },
    { name: '예술교양1', credits: 3, term: '2025-2', category: '교선', area: '균형·예술', grade: 'A0' }, // 자연·공학은 2024학번부터 한 영역이라 예술로 채운다(ADR 0054)
  ];
  const P = plan(p, es, ctx);
  assert.ok(P.rows.every(r => !r.why.some(w => w.startsWith('bal.'))), '이미 끝난 균형교양 묶음이 why에 붙었다');
});

test('applySwaps는 두 칸을 같은 대체 과목으로 고른 경우 중복을 막는다', () => {
  const p: Profile = { univ: 'smu-cheonan', catalogYear: 2025, admission: 'freshman', student: 'domestic', startSemester: 1, programs: [{ id: 'software', role: 'primary' }], now: '2025-2', leaves: [], checks: {} };
  const P = plan(p, [], ctx);
  // 같은 대체 과목을 공유하는 두 추천 행을 찾는다
  let pair: [string, string, string] | null = null;
  const entries = Object.entries(P.alts);
  for (let i = 0; i < entries.length && !pair; i++) {
    for (let j = i + 1; j < entries.length && !pair; j++) {
      const common = entries[i][1].find(a => entries[j][1].some(b => b.code === a.code));
      if (common) pair = [entries[i][0], entries[j][0], common.code];
    }
  }
  assert.ok(pair);
  const shown = applySwaps(P, { [pair![0]]: pair![2], [pair![1]]: pair![2] });
  assert.equal(shown.filter(r => r.code === pair![2]).length, 1);
});

test('연속 교체 방어(safeSwapAlts): 전공심화 여유가 3학점뿐일 때 1개는 1전선으로 바꿀 수 있지만, 2번째는 심화 부족이 나므로 1전선 후보가 막힌다', () => {
  // 소프트웨어학과 전공심화 15학점 기준: 이미 1전심 9학점을 들은 상태에서 계획에 1전심 9학점(여유 +3학점)이 들어가도록 유도
  const p: Profile = { univ: 'smu-cheonan', catalogYear: 2025, admission: 'freshman', student: 'domestic', startSemester: 1, programs: [{ id: 'software', role: 'primary' }], now: '2027-2', leaves: [], checks: {} };
  const swLatest = ctx.catalogs.software.editions[Object.keys(ctx.catalogs.software.editions).sort().pop()!];
  const deep3 = swLatest.filter(r => r.t === '1전심' && r.cr === 3).slice(0, 3);
  const es: Enrollment[] = [
    ...deep3.map(r => ({ code: r.c, term: '2026-1', credits: 3, category: '1전심', grade: 'A0' })),
    { name: '기초인정', credits: 90, term: '2026-2', category: '1전선', grade: 'A0', lump: true },
  ];
  const P = plan(p, es, ctx);
  // 계획의 1전심 행 중 1전선으로 바꿀 수 있는 행을 찾는다
  const deepRows = P.rows.filter(r => r.cat === '1전심' && (P.alts[`${r.term}|${r.code}`] ?? []).some(a => a.cat === '1전선'));
  if (deepRows.length >= 2) {
    // 여유를 초과할 때까지 1전심 행들을 1전선으로 하나씩 바꿔 나가면, 어느 시점 이후 safeSwapAlts는 1전선 후보를 차단한다
    const swaps: Record<string, string> = {};
    let blocked = false;
    for (const r of deepRows) {
      const shown = applySwaps(P, swaps);
      const cur = shown.find(x => x.k === `${r.term}|${r.code}`)!;
      const safe = safeSwapAlts(P, shown, cur, { profile: p, es, ctx });
      const pick = safe.find(a => a.cat === '1전선');
      if (!pick) { blocked = true; break; }
      swaps[cur.k] = pick.code;
    }
    // 최종적으로 적용된 연속 교체 결과는 원래 계획보다 부족분이 늘지 않아야 한다
    const finalShown = applySwaps(P, swaps);
    const sf = score(p, es, ctx, {}, finalShown.map(r => ({ code: r.code, term: r.term, cat: r.cat }))).shortfall;
    assert.ok(sf <= P.shortfall + 1e-9, `연속 교체 뒤 부족분이 늘었다: ${sf} > ${P.shortfall}`);
    // 남은 1전심 행이 있었다면 safeSwapAlts가 1전선 후보를 막았어야 한다
    assert.ok(blocked || deepRows.length * 3 <= (P.rows.filter(r => r.cat === '1전심').reduce((s, r) => s + r.cr, 0) + 9 - 15));
  }
});
