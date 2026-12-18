// 2026 천안 교양 교육과정 원문(data/smu-cheonan/rules-docs/13_교양/천안_2026_*.md)에서
// 원격수업(e-러닝) 교과목 목록을 파싱·정제해 raw/elearning-2026.json과 rules.json policy.elearning에 반영한다.
// 근거: 2026-2 학사안내(cheonan-guidebook-첨부1.md) — 교양 e-러닝 1~2학년 수강 불가, 매 학기 6학점 이내(4학년 내국인 면제), b-러닝 제외.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GE_DIR = path.join(ROOT, 'data', 'smu-cheonan', 'rules-docs', '13_교양');
const RAW_OUT = path.join(ROOT, 'etl', 'smu-cheonan', 'raw', 'elearning-2026.json');
const RULES = path.join(ROOT, 'data', 'smu-cheonan', 'rules.json');

const FILES = [
  '천안_2026_기초교양.md',
  '천안_2026_핵심교양.md',
  '천안_2026_균형교양.md',
  '천안_2026_일반교양.md',
];

export interface ElearningEntry {
  code: string;
  name: string;
  cr: number;
  semesters: string;
  source: string;
}

const entries: ElearningEntry[] = [];
const seen = new Set<string>();

for (const file of FILES) {
  const txt = fs.readFileSync(path.join(GE_DIR, file), 'utf8');
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(/\b(HBL[A-Z0-9]{5})\.?\s+e\b\s+(.*)$/);
    if (!m) continue;
    const code = m[1];
    if (seen.has(code)) continue;
    seen.add(code);
    // "● 문명속의수학 90 계당교양교육원 2 1,2" 형태에서 기호·정원·주관학과·학점·개설학기 분리
    const rest = m[2].replace(/^[●\s]+/, '').trim();
    const tail = rest.match(/^(.*?)\s+(?:\d+|상이)\s+\S+\s+(\d+)\s+([12,]+)\s*$/);
    entries.push({
      code,
      name: tail ? tail[1].trim() : rest,
      cr: tail ? +tail[2] : 0,
      semesters: tail ? tail[3] : '',
      source: `13_교양/${file}`,
    });
  }
}

fs.writeFileSync(RAW_OUT, JSON.stringify({
  source: 'https://www.smu.ac.kr/kor/life/curriculum_2026.do',
  rule: '교양 e-러닝 1~2학년 수강 불가, 매 학기 6학점 이내(4학년 내국인 면제), b-러닝 제외',
  count: entries.length,
  courses: entries,
}, null, 2) + '\n', 'utf8');

const rules = JSON.parse(fs.readFileSync(RULES, 'utf8'));
rules.policy.elearning = {
  codes: entries.map(x => x.code),
  minOrd: 5,
  maxCr: 6,
  exemptFromOrd: 7,
};
rules.policy.warning = {
  gpaMin: 1.6,
  cut: [1, 3],
  exemptFromOrd: 7,
};
fs.writeFileSync(RULES, JSON.stringify(rules, null, 1) + '\n', 'utf8');

console.log(`Parsed ${entries.length} e-learning courses -> ${path.relative(ROOT, RAW_OUT)} & updated rules.json`);
