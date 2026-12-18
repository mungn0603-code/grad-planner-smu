// 2026 천안 교양 교육과정 원문(data/smu-cheonan/rules-docs/13_교양/천안_2026_*.md)에서
// 각 교양 교과목의 개설 학기(1 / 2 / 1,2)를 파싱해 data/smu-cheonan/gen/ge.json의 2026 판에 s 필드로 반영한다.
// 1학기 전용은 s: 1, 2학기 전용은 s: 2, 양학기(1,2)는 s 생략.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GE_DIR = path.join(ROOT, 'data', 'smu-cheonan', 'rules-docs', '13_교양');
const GE_JSON = path.join(ROOT, 'data', 'smu-cheonan', 'gen', 'ge.json');

const FILES = [
  '천안_2026_기초교양.md',
  '천안_2026_핵심교양.md',
  '천안_2026_균형교양.md',
  '천안_2026_일반교양.md',
];

const semByCode = new Map<string, Set<number>>();

for (const file of FILES) {
  const txt = fs.readFileSync(path.join(GE_DIR, file), 'utf8');
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(/\b(HB[A-Z0-9]{6})\b.*\s(\d+)\s+([12](?:,[12])*)\s*$/);
    if (!m) continue;
    const code = m[1];
    const sems = m[3].split(',').map(Number).filter(n => n === 1 || n === 2);
    if (!sems.length) continue;
    const set = semByCode.get(code) ?? new Set<number>();
    for (const s of sems) set.add(s);
    semByCode.set(code, set);
  }
}

const ge = JSON.parse(fs.readFileSync(GE_JSON, 'utf8'));
const rows = ge.editions['2026'] as { c: string; s?: number; [k: string]: unknown }[];

let only1 = 0, only2 = 0, both = 0, unmatched = 0;
const missing: string[] = [];

for (const r of rows) {
  const set = semByCode.get(r.c);
  if (!set) {
    unmatched++;
    missing.push(r.c);
    continue;
  }
  if (set.has(1) && set.has(2)) {
    delete r.s;
    both++;
  } else if (set.has(1)) {
    r.s = 1;
    only1++;
  } else if (set.has(2)) {
    r.s = 2;
    only2++;
  }
}

fs.writeFileSync(GE_JSON, JSON.stringify(ge), 'utf8');
console.log(`Updated ge.json (2026): total=${rows.length}, s=1: ${only1}, s=2: ${only2}, both: ${both}, unmatched: ${unmatched}`);
if (missing.length) console.log('Unmatched codes:', missing.join(', '));
