/**
 * 학사 챗봇 답변 본문 파서 (React·DOM 비의존 순수 모듈).
 *
 * 왜 분리했나: 화면(chat.tsx)은 이 구조만 렌더링하고, 마크다운·줄바꿈 엣지케이스는 단위 테스트로 고정한다.
 * - 내부 인용 코드([C1], (C1), [출처: C1])는 서버와 같은 stripCitationTags로 제거한다 (ADR 0018).
 * - HTML로 해석하지 않고 텍스트 조각만 돌려주므로 렌더링 측에서 XSS가 생기지 않는다.
 */
import { stripCitationTags } from '../server/chatbot/gate.ts';

export interface InlineSegment {
  text: string;
  bold: boolean;
}

export type AnswerBlock =
  | { type: 'ul'; items: InlineSegment[][] }
  | { type: 'ol'; items: { num: string; body: InlineSegment[] }[] }
  | { type: 'heading'; content: InlineSegment[] }
  | { type: 'p'; content: InlineSegment[] };

const RE_BULLET = /^[-*•]\s+/;
// 1~99번만 번호 목록으로 본다 ("2024. 3. 1. 시행" 같은 연도 표기 제외)
const RE_NUMBERED = /^(\d{1,2}\.)\s+(.*)$/;
const RE_HEADING = /^#{1,3}\s+/;

/** `**굵게**`만 굵은 조각으로 나누고, 짝이 맞지 않는 `**`는 지운다 */
export function parseInlineBold(text: string): InlineSegment[] {
  return text
    .split(/(\*\*[^*\n]+\*\*)/g)
    .map(part =>
      part.length > 4 && part.startsWith('**') && part.endsWith('**')
        ? { text: part.slice(2, -2), bold: true }
        : { text: part.replace(/\*\*/g, ''), bold: false },
    )
    .filter(seg => seg.text.length > 0);
}

/** 답변 본문을 문단·소제목·글머리 목록·번호 목록 블록으로 나눈다 (빈 줄은 블록 구분으로만 쓴다) */
export function parseAnswerBlocks(text: string): AnswerBlock[] {
  const lines = stripCitationTags(text.replace(/\r\n?/g, '\n'))
    .split('\n')
    .map(l => l.trim());
  const blocks: AnswerBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line) {
      i += 1;
      continue;
    }

    if (RE_BULLET.test(line)) {
      const items: InlineSegment[][] = [];
      while (i < lines.length && RE_BULLET.test(lines[i])) {
        items.push(parseInlineBold(lines[i].replace(RE_BULLET, '')));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    if (RE_NUMBERED.test(line)) {
      const items: { num: string; body: InlineSegment[] }[] = [];
      while (i < lines.length) {
        const m = lines[i].match(RE_NUMBERED);
        if (!m) break;
        items.push({ num: m[1], body: parseInlineBold(m[2]) });
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    if (RE_HEADING.test(line)) {
      blocks.push({ type: 'heading', content: parseInlineBold(line.replace(RE_HEADING, '')) });
      i += 1;
      continue;
    }

    blocks.push({ type: 'p', content: parseInlineBold(line) });
    i += 1;
  }

  return blocks;
}
