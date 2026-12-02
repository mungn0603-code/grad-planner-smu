// 이수 현황(record.tsx)의 학년 열 묶기. vite 전용 코드(data.ts)와 떨어뜨려 node --test로 바로 돌린다(years.test.ts)
// 학년 열로 묶기: 과목이 있는 정규학기를 차례로 세어 두 학기마다 한 학년(휴학 학기는 과목이 없어 세지 않는다). 편입은 3학년부터.
// 계절학기는 바로 앞 정규학기의 학년에, 학기 없는 과목은 맨 끝 '학기 미정'에
export function byYear(terms: string[], transfer: boolean) {
  const cols: { label: string; terms: string[] }[] = [];
  let n = 0;
  for (const t of terms) {
    if (!t) { cols.push({ label: '학기 미정', terms: [t] }); continue; }
    const reg = /-\d$/.test(t), label = `${Math.floor((reg ? n++ : Math.max(n - 1, 0)) / 2) + 1 + (transfer ? 2 : 0)}학년`;
    const last = cols.at(-1);
    if (last?.label === label) last.terms.push(t); else cols.push({ label, terms: [t] });
  }
  return cols;
}
