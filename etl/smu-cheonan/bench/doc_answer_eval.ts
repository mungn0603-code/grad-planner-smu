/**
 * 문서별 질문 평가 2단계: 1단계(doc_search_eval.ts)가 저장한 검색 결과로 답변 생성만 따로 재고, 틀린 원인을 단계별로 나눈다.
 *
 *   GEMINI_API_KEY=... node etl/smu-cheonan/bench/doc_answer_eval.ts <1단계 결과 폴더> [--limit=40] [--oracle=0] [--context=8]
 *
 * 답변은 두 번 만든다. 프롬프트·모델·출처 검사는 운영 코드 그대로다.
 *   real   : 검색이 실제로 가져온 조각 → 학생이 받는 답
 *   oracle : 정답 문서만 준 조각 → 검색 실수를 뺀 답변 생성 능력 (--oracle=0이면 건너뜀)
 * 되묻기·거절 판정은 저장된 값 대신 지금 코드의 기준값으로 다시 계산한다.
 * 채점은 같은 Gemini 모델이 추론을 켜고 한다. 결과를 사람이 표본으로 다시 확인해야 한다.
 * 이미 만든 답·채점은 answers.json에서 이어서 쓴다. 무료 하루 한도에 닿거나 비용이 --budget(달러)을 넘으면 멈춘다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../../../engine/load.node.ts';
import { buildPrompts, evaluateSearchGate, MAX_CONTEXT_CHUNKS, verifyLlmOutput } from '../../../server/chatbot/gate.ts';
import { createLlmClient } from '../../../server/chatbot/adapters.ts';
import { DEFAULT_THRESHOLDS, type RetrievedChunk } from '../../../server/chatbot/types.ts';

const dir = process.argv[2];
const opt = (k: string, d: number) => Number(process.argv.find(a => a.startsWith(`--${k}=`))?.split('=')[1] ?? d);
const LIMIT = opt('limit', Infinity);
const BUDGET = opt('budget', 4);
const PARALLEL = opt('parallel', 12);
const CONTEXT = opt('context', MAX_CONTEXT_CHUNKS); // AI에 주는 조각 수를 바꿔 비교할 때만 쓴다
const PRICE = { in: 0.30 / 1e6, out: 2.50 / 1e6 }; // gemini-3.5-flash-lite 유료 단가(2026-12-31 확인)

type Chunk = RetrievedChunk & { stale?: boolean };
interface Found {
  doc: string | null; q: string; error?: string; inDb: boolean; rank: number | null; topDocs: string[];
  gate: 'refuse' | 'clarify' | 'generate'; topCos: number; embedMs: number; searchMs: number; chunks: Chunk[]; oracle: Chunk[];
}
interface Reply { mode: string; answer: string; cited: string[]; ms: number; model?: string; why?: string; verdict?: string; grounded?: boolean; reason?: string }
type Entry = { real?: Reply; oracle?: Reply };

/* ── 호출 감시: 토큰·비용·한도 ── */
const use = { in: 0, out: 0, n429: 0 };
let stop = '';
const rawFetch = globalThis.fetch;
globalThis.fetch = async (...a) => {
  if (stop) throw new Error(stop);
  const r = await rawFetch(...a);
  const body = await r.clone().text();
  if (r.status === 429) {
    use.n429 += 1;
    if (/PerDay/.test(body)) stop = '하루 한도에 닿음';
  }
  const u = /"usage"\s*:\s*(\{[^{}]*\})/.exec(body);
  if (u) {
    const j = JSON.parse(u[1]) as { prompt_tokens?: number; total_tokens?: number };
    use.in += j.prompt_tokens ?? 0;
    use.out += (j.total_tokens ?? 0) - (j.prompt_tokens ?? 0);
  }
  if (use.in * PRICE.in + use.out * PRICE.out > BUDGET) stop = `비용 상한 $${BUDGET}`;
  return r;
};
async function pool<T>(items: T[], f: (x: T) => Promise<void>) {
  const q = [...items];
  await Promise.all(Array.from({ length: PARALLEL }, async () => { for (let x = q.shift(); x !== undefined && !stop; x = q.shift()) await f(x); }));
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const evidence = new Map((JSON.parse(fs.readFileSync(path.join(ROOT, 'etl/smu-cheonan/bench/doc-questions.json'), 'utf8')) as { doc: string; evidence: string }[]).map(x => [x.doc, x.evidence]));
const all = (JSON.parse(fs.readFileSync(path.join(dir, 'retrieval.json'), 'utf8')) as Found[]).filter(r => !r.error)
  .map(r => ({ ...r, gate: evaluateSearchGate(r.q, r.chunks, DEFAULT_THRESHOLDS).action, chunks: r.chunks.slice(0, CONTEXT) }));
const rows = LIMIT < all.length ? all.filter((_, i) => i % Math.ceil(all.length / LIMIT) === 0) : all;
const file = path.join(dir, 'answers.json');
const saved: Record<string, Entry> = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const keyOf = (r: Found) => `${r.doc ?? 'ood'}|${r.q}`;
const entry = (r: Found) => (saved[keyOf(r)] ??= {});
const save = () => fs.writeFileSync(file, JSON.stringify(saved, null, 1));

/* ── 답변 만들기 ── */
const llm = createLlmClient(process.env as Record<string, string | undefined>);
async function reply(q: string, chunks: Chunk[]): Promise<Reply | null> {
  const { systemPrompt, userPrompt } = buildPrompts(q, chunks, null);
  for (let i = 0; i < 4 && !stop; i++) {
    const t = performance.now();
    try {
      const r = await llm.generate(systemPrompt, userPrompt);
      const ms = Math.round(performance.now() - t);
      const v = verifyLlmOutput(r.text, chunks, false);
      const key = new Map(chunks.map(c => [c.docId, c.docKey]));
      return { mode: v.mode, answer: v.answer, cited: v.citations.map(c => key.get(c.docId) ?? ''), ms, model: r.model, why: v.downgradedReason };
    } catch { await sleep(5000 * (i + 1)); }
  }
  return null; // 다음 실행에서 이어서 한다
}
const jobs = rows.flatMap(r => [
  ...(r.gate === 'generate' && !entry(r).real ? [{ r, k: 'real' as const, c: r.chunks }] : []),
  ...(opt('oracle', 1) && r.doc && r.oracle.length && !entry(r).oracle ? [{ r, k: 'oracle' as const, c: r.oracle }] : []),
]);
console.log(`답변 ${jobs.length}개 만들기`);
await pool(jobs, async ({ r, k, c }) => { const a = await reply(r.q, c); if (a) entry(r)[k] = a; });
save();

/* ── 채점 ── */
const JUDGE = `대학 학사 챗봇 답변을 채점합니다. 항목마다 <gold>(정답 문서 발췌와 핵심 구절), <context>(챗봇이 본 자료), <answer>를 줍니다.
verdict:
- correct: 질문에 대한 답이 맞음. gold와 내용이 같거나, gold와 다른 문서를 썼어도 질문이 물은 학과·학번·학기에 맞는 자료로 옳게 답함
- partial: 핵심은 맞지만 물은 것의 중요한 일부가 빠지거나 섞임
- wrong: 틀린 값, 다른 학과·학번·학기의 답, 또는 질문에 답하지 않음
grounded: 답변의 사실이 모두 <context>에 있으면 true, 하나라도 없으면 false
JSON 객체만 출력: {"items":[{"n":번호,"verdict":"correct|partial|wrong","grounded":true,"reason":"20자 이내"}]}`;
const cut = (cs: Chunk[], n: number) => cs.slice(0, CONTEXT).map(c => `[${c.docTitle} / ${c.yearsLabel}]\n${c.content.slice(0, 1000)}`).join('\n---\n').slice(0, n);
const toJudge = rows.flatMap(r => (['real', 'oracle'] as const)
  .filter(k => entry(r)[k]?.mode === 'answer' && !entry(r)[k]!.verdict && r.doc)
  .map(k => ({ r, a: entry(r)[k]!, c: k === 'real' ? r.chunks : r.oracle })));
const batches = Array.from({ length: Math.ceil(toJudge.length / 4) }, (_, i) => toJudge.slice(i * 4, i * 4 + 4));
console.log(`채점 ${toJudge.length}개`);
await pool(batches, async b => {
  const user = b.map(({ r, a, c }, i) => `<item n="${i + 1}">\n<question>${r.q}</question>\n<gold>핵심 구절: ${evidence.get(r.doc!) || '(없음)'}\n${cut(r.oracle, 3000)}</gold>\n<context>${cut(c, CONTEXT * 1060)}</context>\n<answer>${a.answer}</answer>\n</item>`).join('\n');
  for (let i = 0; i < 4 && !stop; i++) {
    try {
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', {
        method: 'POST', signal: AbortSignal.timeout(60_000),
        headers: { authorization: `Bearer ${process.env.GEMINI_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'gemini-3.5-flash-lite', temperature: 0, reasoning_effort: 'medium', response_format: { type: 'json_object' },
          messages: [{ role: 'system', content: JUDGE }, { role: 'user', content: user }] }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const j = (await res.json()) as { choices: { message: { content: string } }[] };
      for (const it of (JSON.parse(j.choices[0].message.content) as { items: { n: number; verdict: string; grounded: boolean; reason: string }[] }).items) {
        const t = b[it.n - 1];
        if (t && ['correct', 'partial', 'wrong'].includes(it.verdict)) Object.assign(t.a, { verdict: it.verdict, grounded: it.grounded === true, reason: it.reason });
      }
      return;
    } catch { await sleep(5000 * (i + 1)); }
  }
});
save();

/* ── 집계 ── */
const flat = (s: string) => s.replace(/[\s|*#]+/g, '');
const hasEvidence = (r: Found, cs: Chunk[]) => {
  const e = flat(evidence.get(r.doc!) ?? '').slice(0, 25);
  return e.length < 6 ? null : cs.slice(0, CONTEXT).some(c => flat(c.content.slice(0, 1000)).includes(e));
};
const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}% (${n}/${d})` : '-');
const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
const time = (xs: number[]) => `${(xs.reduce((a, b) => a + b, 0) / (xs.length || 1) / 1000).toFixed(2)}초 | ${(q(xs, 0.5) / 1000).toFixed(2)}초 | ${(q(xs, 0.95) / 1000).toFixed(2)}초`;
const gold = rows.filter(r => r.doc);
const ood = rows.filter(r => !r.doc);
const inPrompt = (r: Found) => r.chunks.some(c => c.docKey === r.doc);

/** 학생이 받은 답이 맞지 않을 때, 처음 어긋난 단계 하나로 나눈다 */
function cause(r: Found): string {
  const a = entry(r).real;
  if (a?.verdict === 'correct') return '맞음';
  if (r.gate === 'generate' && (!a || (a.mode === 'answer' && !a.verdict))) return '측정 안 됨';
  if (!r.inDb) return 'DB에 문서 없음';
  if (!inPrompt(r)) return '검색: 문서를 못 찾음';
  if (hasEvidence(r, r.chunks) === false) return '검색: 문서는 찾고 답 문단은 빠짐';
  if (r.gate === 'refuse') return '거르기: 잘못 거절';
  if (r.gate === 'clarify') return '거르기: 되물음';
  if (a!.mode !== 'answer') return '생성: 근거가 있는데 거절';
  return a!.verdict === 'partial' ? '생성: 일부만 맞음' : '생성: 틀린 답';
}
const causes = new Map(gold.map(r => [r, cause(r)]));
const count = (rs: Found[], c: string) => rs.filter(r => causes.get(r) === c).length;
const evKnown = gold.filter(r => hasEvidence(r, r.chunks) !== null);
const reals = gold.map(r => entry(r).real).filter((a): a is Reply => !!a);
const orc = gold.map(r => entry(r).oracle).filter((a): a is Reply => !!a && (a.mode !== 'answer' || !!a.verdict));
const judged = reals.filter(a => a.verdict);
const measured = gold.filter(r => causes.get(r) !== '측정 안 됨');
const folders = [...new Set(gold.map(r => r.doc!.split('/')[0]))];
const hit = (rs: Found[], k: number) => rs.filter(r => r.rank && r.rank <= k).length;
const mrr = (rs: Found[]) => (rs.reduce((s, r) => s + (r.rank && r.rank <= 10 ? 1 / r.rank : 0), 0) / (rs.length || 1)).toFixed(3);
const CAUSES = ['맞음', '검색: 문서를 못 찾음', '검색: 문서는 찾고 답 문단은 빠짐', '거르기: 잘못 거절', '거르기: 되물음', '생성: 근거가 있는데 거절', '생성: 일부만 맞음', '생성: 틀린 답', 'DB에 문서 없음', '측정 안 됨'];
const oodAnswered = ood.filter(r => entry(r).real?.mode === 'answer').length;

const md = [
  `# 문서별 질문 평가: 검색과 답변 생성 나눠 재기 (${new Date().toISOString().slice(0, 10)})`, '',
  `문서별 질문 ${gold.length}개, 범위 밖 질문 ${ood.length}개. 정답 문서는 질문당 1개라 문서 기준 Hit@k와 Recall@k는 같다.`, '',
  '## 1. 검색', '', '| 지표 | 값 |', '|---|---|',
  ...[1, 3, 5, 10].map(k => `| Hit@${k} (= Recall@${k}) | ${pct(hit(gold, k), gold.length)} |`),
  `| MRR@10 | ${mrr(gold)} |`,
  `| 정답 문서가 AI에 전달됨 | ${pct(gold.filter(inPrompt).length, gold.length)} |`,
  `| 답이 있는 문단까지 전달됨(문단 Recall) | ${pct(evKnown.filter(r => hasEvidence(r, r.chunks)).length, evKnown.length)} |`, '',
  '## 2. 거르기', '', '| 지표 | 값 |', '|---|---|',
  `| 답이 있는 질문을 AI 전에 거절 | ${pct(gold.filter(r => r.gate === 'refuse').length, gold.length)} |`,
  `| 답이 있는 질문에 되물음 | ${pct(gold.filter(r => r.gate === 'clarify').length, gold.length)} |`,
  `| 되물을 때 고를 주제에 정답 문서가 있음 | ${pct(gold.filter(r => r.gate === 'clarify' && r.topDocs.slice(0, 3).includes(r.doc!)).length, gold.filter(r => r.gate === 'clarify').length)} |`,
  `| 범위 밖 질문에 답하지 않음(거르기+AI) | ${pct(ood.length - oodAnswered, ood.length)} |`, '',
  '## 3. 답변 생성', '', '| 지표 | 정답 문서를 줬을 때 | 실제 검색 결과로 답했을 때 |', '|---|---|---|',
  ...([['맞음', (a: Reply) => a.verdict === 'correct'], ['일부 맞음', (a: Reply) => a.verdict === 'partial'], ['틀림', (a: Reply) => a.verdict === 'wrong'], ['거절', (a: Reply) => a.mode !== 'answer']] as const)
    .map(([n, f]) => { const rl = reals.filter(a => a.mode !== 'answer' || a.verdict); return `| ${n} | ${pct(orc.filter(f).length, orc.length)} | ${pct(rl.filter(f).length, rl.length)} |`; }),
  `| 근거 없는 내용이 섞임 | ${pct(orc.filter(a => a.verdict && !a.grounded).length, orc.filter(a => a.verdict).length)} | ${pct(judged.filter(a => !a.grounded).length, judged.length)} |`,
  `| 출처에 정답 문서가 있음 | - | ${pct(gold.filter(r => entry(r).real?.mode === 'answer' && entry(r).real!.cited.includes(r.doc!)).length, reals.filter(a => a.mode === 'answer').length)} |`, '',
  '## 4. 전체: 학생이 받은 답과 처음 어긋난 단계', '', '| 결과 | 비율 |', '|---|---|',
  ...CAUSES.filter(c => count(gold, c)).map(c => `| ${c} | ${pct(count(gold, c), gold.length)} |`), '',
  '## 5. 시간', '', '| 단계 | 평균 | 중앙값 | p95 |', '|---|---|---|---|',
  `| 질문 임베딩 | ${time(rows.map(r => r.embedMs))} |`, `| DB 검색 | ${time(rows.map(r => r.searchMs))} |`,
  `| 답변 생성 | ${time(rows.flatMap(r => entry(r).real?.ms ?? []))} |`,
  `| 합계(AI까지 간 질문) | ${time(rows.flatMap(r => (entry(r).real ? [r.embedMs + r.searchMs + entry(r).real!.ms] : [])))} |`, '',
  '## 6. 분류별', '', '| 분류 | 질문 | Hit@1 | Hit@5 | MRR@10 | 정답 문서를 줬을 때 맞음 | 최종 맞음 |', '|---|---|---|---|---|---|---|',
  ...folders.map(f => {
    const rs = gold.filter(r => r.doc!.startsWith(`${f}/`));
    const o = rs.map(r => entry(r).oracle).filter((a): a is Reply => !!a);
    return `| ${f} | ${rs.length} | ${pct(hit(rs, 1), rs.length)} | ${pct(hit(rs, 5), rs.length)} | ${mrr(rs)} | ${pct(o.filter(a => a.verdict === 'correct').length, o.length)} | ${pct(count(rs, '맞음'), rs.length)} |`;
  }), '',
  '## 7. 맞지 않은 질문', '', '| 원인 | 질문 | 정답 문서 | 순위 | 먼저 나온 문서 |', '|---|---|---|---|---|',
  ...measured.filter(r => causes.get(r) !== '맞음').sort((a, b) => CAUSES.indexOf(causes.get(a)!) - CAUSES.indexOf(causes.get(b)!))
    .map(r => `| ${causes.get(r)} | ${r.q} | ${r.doc} | ${r.rank ?? '-'} | ${r.topDocs.filter(d => d !== r.doc).slice(0, 2).join(', ')} |`), '',
].join('\n');
fs.writeFileSync(path.join(dir, 'report.md'), md);
console.log(md.split('## 7.')[0]);
console.log(`${stop ? `멈춤: ${stop}\n` : ''}입력 ${use.in.toLocaleString()} · 출력 ${use.out.toLocaleString()} 토큰 · 유료 기준 $${(use.in * PRICE.in + use.out * PRICE.out).toFixed(2)} · 429 ${use.n429}회`);
