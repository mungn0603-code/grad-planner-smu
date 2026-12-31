/**
 * 문서별 질문 평가 1단계: 검색과 거르기만 잰다 (AI 호출 0회).
 *
 * 실행 (Supabase·Cloudflare 키가 있는 곳. 보통 GitHub Actions 'Chatbot Search Eval'):
 *   node etl/smu-cheonan/bench/doc_search_eval.ts <결과 폴더> [--all]
 *
 * - 운영과 같은 임베딩·검색 함수·거르기를 쓴다. DB는 읽기만 하고 질문 기록(chatbot_logs)은 남기지 않는다.
 * - retrieval.json에는 2단계(doc_answer_eval.ts)가 쓸 조각이 들어간다. oracle은 정답 문서 하나만 놓고 검색한 조각이다.
 * - 결과가 공개되므로, 학과 공지와 관리자가 올린 문서에서 저장소에 없는 줄은 빼고 stale로 표시한다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../../../engine/load.node.ts';
import { bigrams, evaluateSearchGate, extractQueryHints } from '../../../server/chatbot/gate.ts';
import { createSupabaseChatRepo, createWorkersAiEmbedder } from '../../../server/chatbot/adapters.ts';
import { DEFAULT_THRESHOLDS, type RetrievedChunk } from '../../../server/chatbot/types.ts';

const env = process.env as Record<string, string | undefined>;
const missing = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'CF_ACCOUNT_ID', 'CF_API_TOKEN'].filter(k => !env[k]);
const out = process.argv[2];
if (missing.length || !out) {
  console.error(missing.length ? `missing: ${missing.join(', ')}` : '결과 폴더를 적어 주세요');
  process.exit(1);
}

const BENCH = path.join(ROOT, 'etl', 'smu-cheonan', 'bench');
const DOCS = path.join(ROOT, 'data', 'smu-cheonan', 'rules-docs');
const read = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
interface Question { doc: string | null; q: string; set?: string; docs?: string[] }
const extra = read(path.join(BENCH, 'questions_eval_extra.json'));
const questions: Question[] = [
  ...(read(path.join(BENCH, 'doc-questions.json')) as { doc: string; q: string }[]).filter(x => x.q),
  ...(extra.ood_questions as { q: string }[]).map(x => ({ doc: null, q: x.q })),
  // --all: 과목·교양·학기 질문(entity-questions.json)과 예전 평가 질문도 함께 잰다. 정답 문서가 여럿이면 하나만 찾아도 맞다
  ...(process.argv.includes('--all') ? [
    ...(read(path.join(BENCH, 'entity-questions.json')) as { set: string; docs: string[]; q: string }[]),
    ...(read(path.join(BENCH, 'questions.json')) as { exp: string[]; q: string }[]).map(x => ({ set: '기존 108', docs: x.exp, q: x.q })),
    ...(extra.relation_questions as { exp_any: string[]; q: string }[]).map(x => ({ set: '기존 관계 10', docs: x.exp_any, q: x.q })),
  ].map(x => ({ ...x, doc: x.docs[0] })) : []),
];
// 온톨로지 비교용: off는 관계 점수와 과목·학기 후보를 모두 끈다. 숫자는 관계 점수의 비중만 바꾼다
if (env.EVAL_GRAPH) {
  const over = env.EVAL_GRAPH === 'off' ? { p_graph_weight: 0, p_concept_ids: [] } : { p_graph_weight: Number(env.EVAL_GRAPH) };
  const orig = globalThis.fetch;
  globalThis.fetch = (u, init) => orig(u, String(u).endsWith('/rpc/match_chatbot_chunks')
    ? { ...init, body: JSON.stringify({ ...JSON.parse(String(init!.body)), ...over }) } : init);
}
const deptNames = (read(path.join(ROOT, 'data/smu-cheonan/dept-names.json')) as { name: string }[]).map(p => p.name);
const embedder = createWorkersAiEmbedder(env);
const repo = createSupabaseChatRepo(env);

const res = await fetch(`${env.SUPABASE_URL}/rest/v1/chatbot_documents?select=id,doc_key&status=eq.published&limit=1000`, {
  headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY!, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` },
});
if (!res.ok) { console.error(`documents ${res.status}`); process.exit(1); }
const idOf = new Map(((await res.json()) as { id: number; doc_key: string }[]).map(d => [d.doc_key, d.id]));
console.log(`운영 DB 공개 문서 ${idOf.size}개, 질문 ${questions.length}개`);

const flat = (s: string) => s.replace(/\s+/g, '');
const files = new Map<string, string>();
const fileText = (doc: string) => {
  if (!files.has(doc)) {
    const p = path.join(DOCS, doc);
    files.set(doc, fs.existsSync(p) ? flat(fs.readFileSync(p, 'utf8')) : '');
  }
  return files.get(doc)!;
};
// 저장소에 없는 줄은 뺀다. 학과 공지에는 DB에만 남은 옛 학생 정보가, 관리자가 올린 문서(저장소에 파일 없음)에는 비공개 내용이 있을 수 있다.
// 저장소에 파일이 있는 학교 규정·안내만 DB 내용 그대로 쓴다
const slim = (c: RetrievedChunk) => {
  const open = /^(0[1-9]|1[0-4])_/.test(c.docKey) && fileText(c.docKey) !== '';
  if (open || fileText(c.docKey).includes(flat(c.content))) return { ...c, prefix: '' };
  const content = c.content.split('\n').filter(l => flat(l) && fileText(c.docKey).includes(flat(l))).join('\n');
  return { ...c, content, prefix: '', stale: true };
};

async function once({ doc, q, set, docs: golds = doc ? [doc] : [] }: Question) {
  const hints = extractQueryHints(q, deptNames, null);
  const t0 = performance.now();
  const embedding = await embedder.embed(q);
  const embedMs = Math.round(performance.now() - t0);
  const base = { embedding, queryTerms: bigrams(q), conceptIds: [...hints.conceptIds, ...(hints.entityIds ?? [])], year: hints.year, dept: hints.dept };
  const t1 = performance.now();
  const chunks = await repo.matchChunks({ ...base, selectedDocId: null, limit: 8 }); // 운영과 같은 호출
  const searchMs = Math.round(performance.now() - t1);
  const deep = await repo.matchChunks({ ...base, selectedDocId: null, limit: 60 });
  const docId = doc ? idOf.get(doc) ?? null : null;
  const oracle = docId ? await repo.matchChunks({ ...base, selectedDocId: docId, limit: 5 }) : [];
  const gate = evaluateSearchGate(q, chunks, DEFAULT_THRESHOLDS);
  const docs = [...new Set(deep.map(c => c.docKey))];
  const at = docs.findIndex(d => golds.includes(d));
  return {
    doc, q, set, docs: golds, inPrompt: chunks.some(c => golds.includes(c.docKey)), inDb: docId !== null, rank: at < 0 ? null : at + 1, topDocs: docs.slice(0, 10),
    gate: gate.action, topCos: Math.round(gate.topCos * 1000) / 1000, embedMs, searchMs,
    chunks: chunks.map(slim), oracle: oracle.map(slim),
  };
}

const rows: (Awaited<ReturnType<typeof once>> | (Question & { error: string }))[] = [];
const queue = [...questions];
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let x = queue.shift(); x; x = queue.shift()) {
    for (let i = 0; ; i++) {
      try {
        rows.push(await once(x));
        break;
      } catch (err) {
        if (i === 2) { rows.push({ ...x, error: (err as Error).message }); break; }
        await new Promise(r => setTimeout(r, 2000 * (i + 1)));
      }
    }
    if (rows.length % 100 === 0) console.log(`${rows.length}/${questions.length}`);
    if (rows.length === 20 && rows.every(r => 'error' in r)) { console.error(rows[0]); process.exit(1); }
  }
}));
rows.sort((a, b) => (a.doc ?? '~').localeCompare(b.doc ?? '~') || a.q.localeCompare(b.q));
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'retrieval.json'), JSON.stringify(rows));
const ok = rows.filter(r => !('error' in r)) as Awaited<ReturnType<typeof once>>[];
const g = ok.filter(r => r.doc);
for (const s of [...new Set(g.map(r => r.set))]) {
  const x = g.filter(r => r.set === s);
  const p = (n: number) => `${((100 * n) / x.length).toFixed(1)}%`;
  const mrr = x.reduce((a, r) => a + (r.rank && r.rank <= 10 ? 1 / r.rank : 0), 0) / x.length;
  console.log(`결과 | ${s ?? '문서별 649'} | ${x.length} | ${p(x.filter(r => r.rank === 1).length)} | ${p(x.filter(r => r.rank && r.rank <= 5).length)} | ${mrr.toFixed(3)} | ${p(x.filter(r => r.inPrompt).length)}`);
}
const ms = ok.map(r => r.searchMs).sort((a, b) => a - b);
console.log(`검색 시간 중앙 ${ms[ms.length >> 1]}ms p95 ${ms[Math.floor(ms.length * 0.95)]}ms`);
console.log(`오류 ${rows.length - ok.length} · DB에 없는 정답 문서 ${g.filter(r => !r.inDb).length} · Hit@1 ${g.filter(r => r.rank === 1).length}/${g.length} · Hit@5 ${g.filter(r => r.rank && r.rank <= 5).length}/${g.length}`);
