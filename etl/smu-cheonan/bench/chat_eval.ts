/**
 * 학사 챗봇 종단 평가 (ADR 0049). 질문 세트를 실제 임베딩·검색·AI로 돌려 맹점을 찾는다.
 *
 * 실행 (키가 있는 PC에서):
 *   vercel env pull .env.local                       # 운영 환경변수 받기(.gitignore 대상)
 *   node --env-file=.env.local etl/smu-cheonan/bench/chat_eval.ts
 *   node etl/smu-cheonan/bench/chat_eval.ts --dry    # 네트워크 없이 경로(브라우저/서버·개인 판정)만 확인
 *
 * 옵션: --only=A,B (분류 id 앞 글자), --delay=4500 (질문 간격 ms, 무료 AI 분당 한도 보호)
 *
 * 불변식:
 * - /api/chat을 거치지 않고 handleChatAsk()를 직접 부른다 → 분당 5회·일 30회 쿼터를 쓰지 않는다.
 * - insertLog는 막는다 → 운영 로그(chatbot_logs)·관리자 통계에 평가 질문이 섞이지 않는다.
 * - 가상 학생(그린화학공학과 2024학번)을 실제 엔진(audit)으로 계산해, 화면이 보내는 것과 같은 요약을 만든다. 성적은 모두 가상 데이터.
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadUniv, ROOT } from '../../../engine/load.node.ts';
import { audit, withOf } from '../../../engine/audit.ts';
import type { Enrollment, Profile } from '../../../engine/types.ts';
import { answerCourseQuestion, type LocalCourse } from '../../../src/chat-local.ts';
import { flattenRequirements } from '../../../src/chat-summary.ts';
import { extractQueryHints } from '../../../server/chatbot/gate.ts';
import { handleChatAsk } from '../../../server/chatbot/service.ts';
import { createLlmClient, createSupabaseChatRepo, createWorkersAiEmbedder } from '../../../server/chatbot/adapters.ts';
import type { ChatRepo, RetrievedChunk, StudentSummary } from '../../../server/chatbot/types.ts';

interface EvalQuestion {
  id: string;
  cat: string;
  q: string;
  consent: 'full' | 'none';
  expect: { route: 'local' | 'server'; mode: string[]; answerHas?: string; answerNot?: string };
  tag?: 'log' | 'limit' | 'probe';
}

const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? 'true'];
}));
const DRY = args.dry === 'true';
const DELAY = Number(args.delay ?? 4500);
const ONLY = args.only ? new Set(String(args.only).split(',')) : null;
const BENCH = path.join(ROOT, 'etl', 'smu-cheonan', 'bench');

/* ── 가상 학생: 그린화학공학과 2024학번, 3학년 2학기 ── */
const ctx = loadUniv(path.join(ROOT, 'data', 'smu-cheonan'));
const profile: Profile = {
  univ: 'smu-cheonan', catalogYear: 2024, admission: 'freshman', student: 'domestic', startSemester: 1,
  programs: [{ id: 'green', role: 'primary' }], now: '2026-2', leaves: [], checks: {},
};
const e = (code: string, term: string, grade?: string, planned = false): Enrollment =>
  ({ code, term, ...(grade ? { grade } : {}), ...(planned ? { planned: true as const } : {}) });
const es: Enrollment[] = [
  e('HBLA5001', '2024-1', 'A+'), e('HBLA5201', '2024-1', 'A0'), e('HBEC0029', '2024-1', 'C+'), e('HBEC0033', '2024-1', 'F'),
  e('HBLG1009', '2024-2', 'B0'), e('HBEC0030', '2024-2', 'B+'), e('HBEC0034', '2024-2', 'A0'), e('HBEC0021', '2024-2', 'A+'),
  e('HBEC0033', '2025-S', 'B+'),
  e('HBEC0010', '2025-1', 'B0'), e('HBEC0037', '2025-1', 'C0'), e('HBJG4116', '2025-1', 'A0'), e('HBJG4148', '2025-1', 'B+'),
  e('HBEC0017', '2025-2', 'B+'), e('HBEC0018', '2025-2', 'A0'), e('HBEC0020', '2025-2', 'B0'),
  e('HBEC0027', '2026-1', 'A0'), e('HBEC0032', '2026-1', 'B+'), e('HBJG4121', '2026-1', 'C+'),
  e('HBEC0015', '2026-2', undefined, true), e('HBEC0024', '2026-2', undefined, true),
  e('HBEC0005', '2027-1', undefined, true), e('HBEC0013', '2027-2', undefined, true),
];
const a = audit(profile, es, ctx);

// src/chat.tsx buildAnonymousSummary()와 같은 규칙(화면 상태 없이 엔진 결과만으로)
const summary: StudentSummary = {
  catalogYear: profile.catalogYear,
  dept: ctx.univ.programs.green.name,
  majorSystem: withOf(profile) === 'single' ? '심화전공' : '다전공',
  extraPrograms: [],
  admission: profile.admission,
  gpa: a.gpa?.gpa,
  requirements: flattenRequirements(a.programs, id => ctx.univ.programs[id]?.name ?? id),
};
// src/chat.tsx buildLocalCourses()와 같은 규칙
const records: LocalCourse[] = a.items.filter(it => !it.lump && it.name).map(it => ({
  name: it.name, credits: it.cr, term: it.term, grade: es[it.i]?.grade, category: it.cat || undefined,
  planned: it.planned, excluded: it.out,
}));

/* ── 실행 ── */
const set = JSON.parse(fs.readFileSync(path.join(BENCH, 'chat-eval-questions.json'), 'utf8')) as { questions: EvalQuestion[] };
const questions = set.questions.filter(q => !ONLY || ONLY.has(q.id[0]));
const deptNames = Object.values(ctx.univ.programs).map(p => p.name);

const lastChunks: { v: RetrievedChunk[] } = { v: [] };
const deps = DRY ? null : (() => {
  const env = process.env as Record<string, string | undefined>;
  const real = createSupabaseChatRepo(env);
  const repo: ChatRepo = {
    matchCurated: (...x) => real.matchCurated(...x),
    async matchChunks(p) {
      const r = await real.matchChunks(p);
      lastChunks.v = r;
      return r;
    },
    async insertLog() { return null; }, // 운영 로그에 섞지 않는다
    async setFeedback() {},
  };
  return { embedder: createWorkersAiEmbedder(env), repo, llm: createLlmClient(env), deptNames };
})();

interface Row {
  id: string; cat: string; q: string; consent: string; tag?: string;
  route: 'local' | 'server'; mode: string; pass: boolean; why: string[];
  personal?: { asks: boolean; only: boolean };
  answer?: string; citations?: string[]; topDocs?: { title: string; cos: number }[]; ms?: number;
}

const rows: Row[] = [];
for (const item of questions) {
  const local = item.consent === 'full' ? answerCourseQuestion(item.q, records) : null;
  const hints = extractQueryHints(item.q, deptNames, item.consent === 'full' ? summary : null);
  const row: Row = {
    id: item.id, cat: item.cat, q: item.q, consent: item.consent, tag: item.tag,
    route: local ? 'local' : 'server', mode: '', pass: false, why: [],
    personal: { asks: hints.asksPersonalStatus, only: hints.personalOnly },
  };

  if (local) {
    row.mode = 'answer';
    row.answer = local;
  } else if (deps) {
    lastChunks.v = [];
    const t = performance.now();
    try {
      const res = await handleChatAsk(
        { question: item.q, studentSummary: item.consent === 'full' ? summary : null },
        deps,
      );
      row.mode = res.mode + (res.fallbackLinksOnly ? ':fallback' : '');
      row.answer = res.answer;
      row.citations = res.citations.map(c => c.title);
    } catch (err) {
      row.mode = 'error';
      row.answer = err instanceof Error ? err.message : String(err);
    }
    row.ms = Math.round(performance.now() - t);
    const byDoc = new Map<string, number>();
    for (const c of lastChunks.v) byDoc.set(c.docTitle, Math.max(byDoc.get(c.docTitle) ?? 0, c.cosineSim));
    row.topDocs = [...byDoc].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([title, cos]) => ({ title, cos: Math.round(cos * 1000) / 1000 }));
  } else {
    row.mode = '(dry)';
  }

  // 판정
  if (row.route !== item.expect.route) row.why.push(`경로 ${row.route} ≠ 기대 ${item.expect.route}`);
  if (!DRY || row.route === 'local') {
    const baseMode = row.mode.split(':')[0];
    if (!item.expect.mode.includes(baseMode)) row.why.push(`응답 ${row.mode} ∉ [${item.expect.mode.join(',')}]`);
    if (item.expect.answerHas && !new RegExp(item.expect.answerHas).test(row.answer ?? '')) row.why.push(`답변에 /${item.expect.answerHas}/ 없음`);
    if (item.expect.answerNot && new RegExp(item.expect.answerNot).test(row.answer ?? '')) row.why.push(`답변에 /${item.expect.answerNot}/ 있음`);
  }
  row.pass = row.why.length === 0;
  rows.push(row);
  console.log(`${row.pass ? 'PASS' : 'FAIL'} ${row.id} [${row.route}/${row.mode}] ${row.q}${row.why.length ? `  ← ${row.why.join('; ')}` : ''}`);

  if (!local && deps) await new Promise(r => setTimeout(r, DELAY));
}

/* ── 결과 저장 ── */
const byCat = new Map<string, { n: number; pass: number }>();
for (const r of rows) {
  const c = byCat.get(r.cat) ?? { n: 0, pass: 0 };
  c.n += 1;
  if (r.pass) c.pass += 1;
  byCat.set(r.cat, c);
}
const stamp = new Date().toISOString();
const md = [
  `# 학사 챗봇 종단 평가 결과 (${stamp.slice(0, 10)}${DRY ? ', 경로만 확인(--dry)' : ''})`,
  '',
  `- 질문 ${rows.length}개, 통과 ${rows.filter(r => r.pass).length}개. 가상 학생: 그린화학공학과 2024학번(평점 ${summary.gpa ?? '없음'})`,
  '- tag: log=운영 로그 실패 질문, limit=2안 알려진 한계, probe=맹점 탐색',
  '',
  '| 분류 | 통과 / 전체 |',
  '|---|---|',
  ...[...byCat].map(([c, v]) => `| ${c} | ${v.pass} / ${v.n} |`),
  '',
  '## 실패',
  '',
  '| id | tag | 질문 | 경로/응답 | 이유 | 상위 문서(유사도) |',
  '|---|---|---|---|---|---|',
  ...rows.filter(r => !r.pass).map(r =>
    `| ${r.id} | ${r.tag ?? ''} | ${r.q} | ${r.route}/${r.mode} | ${r.why.join('; ')} | ${(r.topDocs ?? []).map(d => `${d.title}(${d.cos})`).join(', ')} |`),
  '',
  '## 전체 답변',
  '',
  ...rows.map(r => `### ${r.id} ${r.pass ? '✅' : '❌'} ${r.q}\n\n- 경로/응답: ${r.route}/${r.mode}${r.ms ? ` · ${r.ms}ms` : ''} · 개인 판정: ${r.personal?.asks ? (r.personal.only ? '개인 단독' : '개인+규정') : '아님'}\n- 출처: ${(r.citations ?? []).join(', ') || '없음'}\n\n${(r.answer ?? '').split('\n').map(l => `> ${l}`).join('\n')}\n`),
].join('\n');

const outBase = path.join(BENCH, DRY ? 'chat-eval-dry' : 'chat-eval-result');
fs.writeFileSync(`${outBase}.json`, JSON.stringify({ stamp, dry: DRY, summary, rows }, null, 2));
fs.writeFileSync(`${outBase}.md`, md);
console.log(`\n통과 ${rows.filter(r => r.pass).length}/${rows.length} → ${path.relative(ROOT, outBase)}.md`);
