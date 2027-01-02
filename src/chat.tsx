/**
 * 학사 챗봇 학생용 화면 (#/chat, ADR 0035 · 0037 · 0046).
 *
 * 설계 원칙:
 * - ADR 0018: 점수·임베딩·벡터·RRF 등 내부 개발 용어를 화면에 노출하지 않고, 학교 공식 용어와 공지 원문 링크만 보여 준다.
 * - ADR 0009 · 0046 결정 5: 첫 진입 시 국외 이전 고지(개인정보 보호법 제28조의8)를 띄우고,
 *   "내 졸업현황 포함해 시작" / "규정만 질문하기(내 현황 미전송)" 두 경로를 제공한다.
 * - 브라우저에서 계산한 audit() 결과에서 학번·이름·과목 목록을 뺀 익명 요약(StudentSummary)만 전송한다.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ExternalLink, FileText, MessageSquare, Send, ShieldCheck, ThumbsDown, ThumbsUp, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Box, Modal, Switch, cn } from './ui.tsx';
import { access } from './account.ts';
import { gpaText, modeOf, progName, type PageProps } from './state.ts';
import { parseAnswerBlocks, type InlineSegment } from './chat-format.ts';
import { formatStamp, isStaleTurn, summaryFingerprint } from './status.ts';
import { answerCourseQuestion, type LocalCourse } from './chat-local.ts';
import { flattenRequirements } from './chat-summary.ts';
import type {
  ChatAskResponse,
  CitationLink,
  ClarifyOption,
  ReplyMode,
  StudentSummary,
} from '../server/chatbot/types.ts';

type ConsentMode = 'full' | 'rules_only';
const CONSENT_KEY = 'grad-planner.chatbot.consent.v1';
const TURNS_KEY = 'grad-planner.chatbot.turns.v1';

interface ConsentState {
  mode: ConsentMode;
  hideModal: boolean;
}

function loadTurns(): ChatTurn[] {
  try {
    const raw = sessionStorage.getItem(TURNS_KEY);
    if (!raw) return [];
    const j = JSON.parse(raw);
    return Array.isArray(j) ? (j as ChatTurn[]).slice(-30) : [];
  } catch {
    return [];
  }
}

function saveTurns(turns: ChatTurn[]) {
  try {
    if (!turns.length) sessionStorage.removeItem(TURNS_KEY);
    else sessionStorage.setItem(TURNS_KEY, JSON.stringify(turns.slice(-30)));
  } catch { /* 사생활 모드 등 저장 불가 무시 */ }
}

// 대화(내 성적이 담길 수 있다)와 공유 동의를 지운다. 로그아웃하거나 다른 학번으로 바뀔 때
export function clearChat() {
  try {
    sessionStorage.removeItem(TURNS_KEY);
    localStorage.removeItem(CONSENT_KEY);
  } catch { /* 저장 불가 */ }
}

function loadConsent(): ConsentState | null {
  try {
    const raw = localStorage.getItem(CONSENT_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw) as Partial<ConsentState>;
    if (j.mode === 'full' || j.mode === 'rules_only') {
      return { mode: j.mode, hideModal: Boolean(j.hideModal) };
    }
    return null;
  } catch {
    return null;
  }
}

function saveConsent(next: ConsentState) {
  try {
    localStorage.setItem(CONSENT_KEY, JSON.stringify(next));
  } catch { /* 사생활 모드 등 저장 불가 무시 */ }
}

/**
 * 현재 브라우저 상태(s, univ, profile, a)에서 개인식별정보(학번·이름·과목 목록)를 뺀 익명 요약만 추출한다.
 */
function buildAnonymousSummary(p: PageProps): StudentSummary | null {
  const { s, univ, profile, a } = p;
  if (!univ || !profile || !a) return null;
  const dept = univ.programs[s.me.program]?.name;
  if (!dept || !s.me.year) return null;

  const extraPrograms = s.me.ext.map(g => progName(univ, g)).filter(Boolean);
  const rawGpa = a.gpa?.gpa ?? (typeof profile.checks?.gpa === 'number' ? profile.checks.gpa : undefined);
  // 상명대 학칙(소수 둘째 자리 아래 절사)에 맞춰 다른 화면과 같은 평점평균을 보낸다
  const gpaVal = rawGpa != null ? Math.floor(rawGpa * 100 + 1e-9) / 100 : undefined;

  // 졸업요건 트리를 펼친 숫자 요약만 전달 (과목 코드·이름·성적 미포함, ADR 0049)
  const reqs = flattenRequirements(a.programs, id => univ.programs[id]?.name ?? id);

  return {
    catalogYear: profile.catalogYear,
    dept,
    majorSystem: modeOf(profile, s.me),
    extraPrograms,
    admission: profile.admission,
    gpa: gpaVal,
    requirements: reqs,
  };
}

/**
 * 이 기기의 내 수강 기록(과목명·학점·학기·성적). 브라우저 안에서 과목별 질문에 답할 때만 쓰고 서버로 보내지 않는다(ADR 0049).
 */
function buildLocalCourses(p: PageProps): LocalCourse[] {
  const { s, a } = p;
  if (!a) return [];
  return a.items
    .filter(it => !it.lump && it.name)
    .map(it => ({
      name: it.name,
      credits: it.cr,
      term: it.term,
      grade: s.es[it.i]?.grade,
      category: it.cat || undefined,
      planned: it.planned,
      excluded: it.out,
    }));
}

interface ChatTurn {
  id: string;
  role: 'user' | 'bot';
  text: string;
  mode?: ReplyMode;
  citations?: CitationLink[];
  clarifyOptions?: ClarifyOption[];
  sourceQuestion?: string;
  logId?: number;
  logToken?: string;
  feedback?: 1 | -1;
  askedAt?: string;
  usedSummary?: boolean;
  summaryKey?: string | null;
}

const sampleQuestionsOf = (year?: number) => [
  '재수강은 몇 등급 이하부터 가능하고 최대 성적은 뭐야?',
  `${year ? `${year}학번` : '내 학번'} 졸업이수학점 기준 알려줘`,
  '학점포기 신청 자격이랑 최대 학점이 어떻게 돼?',
  '마이크로전공 2개 들으면 심화전공 대신 인정돼?',
];

/**
 * 챗봇 답변 본문 렌더러. 파싱(인용 기호 제거·목록·소제목·굵게)은 src/chat-format.ts가 맡고,
 * 여기서는 텍스트 조각을 React 노드로만 그린다(HTML 해석 없음 → XSS 안전).
 */
function Inline({ segs }: { segs: InlineSegment[] }) {
  return (
    <>
      {segs.map((s, i) =>
        s.bold
          ? <strong key={i} className="font-semibold text-foreground">{s.text}</strong>
          : <Fragment key={i}>{s.text}</Fragment>,
      )}
    </>
  );
}

function BotAnswer({ text }: { text: string }) {
  const blocks = parseAnswerBlocks(text).map((b, bi) => {
    switch (b.type) {
      case 'ul':
        return (
          <ul key={bi} className="space-y-1.5 pl-0.5">
            {b.items.map((item, idx) => (
              <li key={idx} className="grid grid-cols-[12px_minmax(0,1fr)] items-baseline gap-x-1.5">
                <span className="text-center text-brand/70" aria-hidden="true">•</span>
                <span className="[overflow-wrap:anywhere]"><Inline segs={item} /></span>
              </li>
            ))}
          </ul>
        );
      case 'ol':
        return (
          <ol key={bi} className="space-y-1.5 pl-0.5">
            {b.items.map((item, idx) => (
              <li key={idx} className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2">
                <span className="text-xs font-semibold tabular-nums text-brand">{item.num}</span>
                <span className="[overflow-wrap:anywhere]"><Inline segs={item.body} /></span>
              </li>
            ))}
          </ol>
        );
      case 'heading':
        return (
          <p key={bi} className="pt-1 text-[14px] font-bold text-foreground [overflow-wrap:anywhere]">
            <Inline segs={b.content} />
          </p>
        );
      default:
        return (
          <p key={bi} className="[overflow-wrap:anywhere]">
            <Inline segs={b.content} />
          </p>
        );
    }
  });

  return <div className="space-y-2 text-[14.5px] leading-[1.65] text-foreground/90 sm:text-[15px]">{blocks}</div>;
}

export function ChatPage(p: PageProps) {
  const [consent, setConsent] = useState<ConsentState | null>(loadConsent);
  const [modalOpen, setModalOpen] = useState(() => !loadConsent()?.hideModal);
  const [dontShow, setDontShow] = useState(() => loadConsent()?.hideModal ?? false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [pendingAsk, setPendingAsk] = useState<{ q: string; docId?: number } | null>(null);

  const [turns, setTurns] = useState<ChatTurn[]>(loadTurns);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const currentSummary = useMemo(
    () => (consent?.mode === 'full' ? buildAnonymousSummary(p) : null),
    [consent?.mode, p.s, p.univ, p.profile, p.a],
  );
  const currentSummaryKey = useMemo(() => summaryFingerprint(currentSummary), [currentSummary]);

  useEffect(() => {
    saveTurns(turns);
  }, [turns]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [turns, busy]);

  const chooseConsent = (mode: ConsentMode) => {
    const next: ConsentState = { mode, hideModal: dontShow };
    setConsent(next);
    saveConsent(next);
    setModalOpen(false);
    if (pendingAsk) {
      const { q, docId } = pendingAsk;
      setPendingAsk(null);
      void ask(q, docId, next);
    }
  };

  const toggleShare = (on: boolean) => {
    if (!consent) { setModalOpen(true); return; } // 고지를 보고 고르기 전에는 스위치로 켤 수 없다
    const next: ConsentState = { mode: on ? 'full' : 'rules_only', hideModal: consent.hideModal };
    setConsent(next);
    saveConsent(next);
    p.toast(on ? '내 졸업현황 요약을 포함해 답변해요.' : '규정만 질문 모드로 전환했어요.');
  };

  const previewSummary = modalOpen && detailsOpen ? buildAnonymousSummary(p) : null;

  const ask = async (questionText: string, selectedDocId?: number, consentOverride?: ConsentState) => {
    const q = questionText.trim();
    if (!q || busy) return;
    const activeConsent = consentOverride ?? consent;
    if (!activeConsent) {
      setPendingAsk({ q, docId: selectedDocId });
      setModalOpen(true);
      return;
    }

    const userTurn: ChatTurn = { id: `u-${Date.now()}`, role: 'user', text: q };
    setTurns(prev => [...prev, userTurn]);
    setInput('');

    // 과목별 내 성적·학점 질문은 이 기기 기록으로 바로 답한다(외부 전송 없음, ADR 0049)
    if (activeConsent.mode === 'full' && !selectedDocId) {
      const local = answerCourseQuestion(q, buildLocalCourses(p));
      if (local) {
        setTurns(prev => [...prev, { id: `l-${Date.now()}`, role: 'bot', mode: 'answer', text: local, citations: [] }]);
        return;
      }
    }

    setBusy(true);

    try {
      const studentSummary = activeConsent.mode === 'full' ? buildAnonymousSummary(p) : null;
      const summaryKey = summaryFingerprint(studentSummary);
      const askedAt = formatStamp();
      const jwt = await access().catch(() => null);
      const r = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(jwt ? { authorization: `Bearer ${jwt}` } : {}),
        },
        body: JSON.stringify({
          op: 'ask',
          question: q,
          studentSummary,
          selectedDocId: selectedDocId ?? null,
        }),
      });
      const j = (await r.json()) as Partial<ChatAskResponse> & { error?: string };
      if (!r.ok) {
        setTurns(prev => [
          ...prev,
          { id: `e-${Date.now()}`, role: 'bot', mode: 'refuse', text: j.error || '지금은 답변을 만들지 못했어요. 잠시 후 다시 시도해 주세요.', askedAt },
        ]);
        return;
      }
      setTurns(prev => [
        ...prev,
        {
          id: `b-${Date.now()}`,
          role: 'bot',
          text: j.answer ?? '',
          mode: j.mode,
          citations: j.citations ?? [],
          clarifyOptions: j.clarifyOptions,
          sourceQuestion: q,
          logId: j.logId,
          logToken: j.logToken,
          askedAt,
          usedSummary: Boolean(studentSummary),
          summaryKey,
        },
      ]);
    } catch {
      setTurns(prev => [
        ...prev,
        { id: `e-${Date.now()}`, role: 'bot', mode: 'refuse', text: '네트워크 연결을 확인한 뒤 다시 질문해 주세요.', askedAt: formatStamp() },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const sendFeedback = async (turnId: string, logId: number, logToken: string, fb: 1 | -1) => {
    setTurns(prev => prev.map(t => (t.id === turnId ? { ...t, feedback: fb } : t)));
    try {
      const jwt = await access().catch(() => null);
      await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(jwt ? { authorization: `Bearer ${jwt}` } : {}),
        },
        body: JSON.stringify({ op: 'feedback', logId, logToken, feedback: fb }),
      });
      p.toast(fb === 1 ? '도움이 되었다니 다행이에요.' : '의견을 남겼어요. 답변 개선에 반영할게요.');
    } catch { /* 피드백 전송 실패는 조용히 무시 */ }
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col px-3 pt-3 pb-2.5 max-md:min-h-0 max-md:flex-1 md:px-5 md:pt-8 md:pb-16">
      <header className="mb-2 flex shrink-0 items-center justify-between gap-2 px-0.5 md:mb-4">
        <h1 className="text-xl font-extrabold tracking-[-0.03em] md:text-[28px]">학사 챗봇</h1>
        <div className="flex items-center gap-1.5 sm:gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setDetailsOpen(true);
              setModalOpen(true);
            }}
          >
            공유 설정
          </Button>
          {turns.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setTurns([])}>
              <RotateCcw className="mr-1 size-3.5" />새 대화
            </Button>
          )}
        </div>
      </header>

      <div className="mb-2.5 flex shrink-0 items-center justify-between gap-2 px-0.5 md:mb-3">
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
          <ShieldCheck className="size-4 shrink-0 text-brand" />
          <span className="font-medium text-ink">내 졸업현황 포함</span>
          <Switch on={consent?.mode === 'full'} set={toggleShare} label="내 졸업현황 포함" />
          <span className="text-xs text-muted-foreground max-sm:hidden">
            {consent?.mode === 'full' ? '학번·이름 제외' : '규정만 질문'}
          </span>
        </label>
      </div>

      <Box className="flex min-h-0 flex-1 flex-col overflow-hidden p-0 max-sm:p-0 md:h-[min(68dvh,640px)] md:flex-none">
        <div ref={listRef} role="log" aria-label="챗봇 대화" className="min-h-0 flex-1 space-y-3.5 overflow-y-auto overscroll-contain p-3 sm:space-y-4 sm:p-5">
          {turns.length === 0 ? (
            <div className="px-1 py-5 text-center sm:py-6">
              <div className="mx-auto mb-3 grid size-12 place-items-center rounded-2xl bg-brand-50 text-brand">
                <MessageSquare className="size-6" />
              </div>
              <h2 className="text-[17px] font-bold tracking-tight text-foreground sm:text-lg">상명대 천안캠퍼스 학사 규정과 졸업요건을 물어보세요</h2>
              <p className="mt-1 text-sm text-muted-foreground">답변에는 학교 규정·공지 원문 링크가 함께 제공돼요.</p>
              <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-center">
                {sampleQuestionsOf(p.s.me.year).map(sq => (
                  <button
                    key={sq}
                    type="button"
                    onClick={() => ask(sq)}
                    className="rounded-xl border border-line bg-slate-50 px-3.5 py-2.5 text-left text-[13.5px] font-medium leading-snug text-ink transition hover:border-brand/40 hover:bg-brand-50 hover:text-brand sm:rounded-full sm:py-2 sm:text-[13px]"
                  >
                    {sq}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            turns.map(t => {
              const stale = t.role === 'bot' && isStaleTurn(t, currentSummaryKey);
              return (
              <div key={t.id} className={cn('flex', t.role === 'user' ? 'justify-end' : 'justify-start')}>
                <div
                  className={cn(
                    'rounded-2xl',
                    t.role === 'user'
                      ? 'max-w-[86%] rounded-br-md bg-brand px-3.5 py-2.5 text-[14.5px] leading-relaxed text-white sm:max-w-[80%] sm:px-4 sm:py-3 sm:text-[15px]'
                      : cn('w-full border bg-[#F8FAFC] px-3.5 py-3 sm:w-auto sm:max-w-[92%] sm:px-4 sm:py-3.5', stale ? 'border-warn/40' : 'border-line'),
                  )}
                >
                  {stale && (
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-warn-bg px-3 py-2 text-xs text-warn">
                      <span className="inline-flex items-center gap-1.5 font-semibold">
                        <AlertTriangle className="size-3.5 shrink-0" />
                        학적·수강 변경 전 답변{t.askedAt ? ` (${t.askedAt} 기준)` : ''}
                      </span>
                      {t.sourceQuestion && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => ask(t.sourceQuestion!)}
                          className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-foreground shadow-xs ring-1 ring-warn/30 hover:bg-slate-50 disabled:opacity-50"
                        >
                          <RotateCcw className="size-3" />다시 묻기
                        </button>
                      )}
                    </div>
                  )}
                  {t.role === 'user' ? (
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{t.text}</p>
                  ) : (
                    <BotAnswer text={t.text} />
                  )}

                  {/* 되묻기 후보 버튼 (최대 3개 + 해당 없음) */}
                  {t.mode === 'clarify' && t.clarifyOptions && t.clarifyOptions.length > 0 && (
                    <div className="mt-3 flex flex-col gap-1.5">
                      {t.clarifyOptions.map(opt => (
                        <button
                          key={opt.docId}
                          type="button"
                          onClick={() => ask(`${t.sourceQuestion ?? ''} (${opt.title})`, opt.docId)}
                          className="rounded-xl border border-line bg-white px-3 py-2 text-left text-sm font-medium text-ink transition hover:border-brand hover:text-brand"
                        >
                          {opt.title}
                          {opt.yearsLabel && opt.yearsLabel !== '전체' && (
                            <span className="ml-1.5 text-xs text-muted-foreground">({opt.yearsLabel}학번)</span>
                          )}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => p.toast('질문을 조금 더 구체적으로 적어 다시 물어봐 주세요.')}
                        className="rounded-xl border border-dashed border-line px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-white"
                      >
                        해당 없음 (직접 다시 질문하기)
                      </button>
                    </div>
                  )}

                  {/* 공지·규정 원문 링크 카드 (ADR 0035: ADR 0018 예외) */}
                  {t.citations && t.citations.length > 0 && (
                    <div className="mt-3 border-t border-line pt-2.5">
                      <div className="mb-1.5 flex items-center gap-1 text-[11px] font-semibold text-muted-foreground">
                        <FileText className="size-3 shrink-0" />
                        <span>참고 규정·공지</span>
                      </div>
                      <div className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap">
                        {t.citations.map(c => (
                          /^https?:\/\//i.test(c.url) ? (
                            <a
                              key={`${t.id}-${c.docId}`}
                              href={c.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-center justify-between gap-2 rounded-xl border border-line bg-white px-3 py-2 text-xs font-semibold text-brand transition hover:border-brand/40 hover:bg-brand-50/60"
                            >
                              <span className="min-w-0 leading-snug [overflow-wrap:anywhere]">
                                {c.title}
                                {c.yearsLabel && c.yearsLabel !== '전체' && (
                                  <span className="ml-1.5 font-normal text-muted-foreground">({c.yearsLabel}학번)</span>
                                )}
                              </span>
                              <ExternalLink className="size-3.5 shrink-0 opacity-75" />
                            </a>
                          ) : (
                            <span
                              key={`${t.id}-${c.docId}`}
                              className="inline-flex items-center rounded-xl border border-line bg-white px-3 py-2 text-xs font-medium leading-snug text-muted-foreground [overflow-wrap:anywhere]"
                            >
                              {c.title}
                            </span>
                          )
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 👍/👎 피드백 및 답변 시각(절대 시각, ADR 0049) */}
                  {t.role === 'bot' && ((t.logId && t.logToken) || t.askedAt) && (
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-line-2 pt-2 text-xs text-muted-foreground">
                      {t.logId && t.logToken ? (
                        <span className="inline-flex items-center gap-1.5">
                          <span>도움이 되었나요?</span>
                          <button
                            type="button"
                            aria-label="도움됨"
                            onClick={() => sendFeedback(t.id, t.logId!, t.logToken!, 1)}
                            className={cn('rounded-md p-1.5 hover:bg-white', t.feedback === 1 && 'bg-brand-50 text-brand')}
                          >
                            <ThumbsUp className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="아쉬움"
                            onClick={() => sendFeedback(t.id, t.logId!, t.logToken!, -1)}
                            className={cn('rounded-md p-1.5 hover:bg-white', t.feedback === -1 && 'bg-rose-50 text-rose-600')}
                          >
                            <ThumbsDown className="size-3.5" />
                          </button>
                        </span>
                      ) : <span />}
                      {t.askedAt && <span className="tabular-nums text-[11px] text-muted-foreground/80">{t.askedAt} 기준</span>}
                    </div>
                  )}
                </div>
              </div>
              );
            })
          )}

          {busy && (
            <div className="flex justify-start">
              <div className="rounded-2xl border border-line bg-[#F8FAFC] px-3.5 py-3 text-sm text-muted-foreground sm:px-4">
                관련 학사 규정을 찾고 있어요...
              </div>
            </div>
          )}
        </div>

        <form
          className="flex shrink-0 items-center gap-2 border-t border-line bg-white p-2.5 sm:p-4"
          onSubmit={e => {
            e.preventDefault();
            ask(input);
          }}
        >
          <input
            type="text"
            aria-label="질문"
            value={input}
            onChange={e => setInput(e.target.value)}
            maxLength={500}
            placeholder="학사 규정이나 졸업요건을 물어보세요"
            className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-white px-3.5 text-[15px] outline-none focus:border-brand"
          />
          <Button type="submit" disabled={busy || input.trim().length < 2} className="h-11 shrink-0 px-3.5 sm:px-4">
            <Send className="size-4" />
            <span className="ml-1.5 max-sm:hidden">보내기</span>
          </Button>
        </form>
      </Box>

      {/* 휴대폰 챗봇은 화면 높이를 꽉 채워 아래 푸터(main.tsx)가 없으므로 여기에 줄여 둔다(키보드·가로 화면처럼 낮으면 대화 칸을 위해 숨김) */}
      <p className="mt-2 shrink-0 text-center text-[11px] leading-snug text-muted-foreground md:hidden [@media(max-height:500px)]:hidden">
        <a href="#/terms" className="underline underline-offset-2">이용안내</a> · © 2026 Gyunam Moon. All rights reserved.<br />학교 자료의 권리는 상명대학교에 있습니다.
      </p>

      {/* 첫 진입 동의 팝업 · 공유 설정 상세 (ADR 0035 · 개인정보 보호법 제28조의8 국외 이전 고지 · ADR 0046 결정 5) */}
      <Modal open={modalOpen} onClose={() => { setModalOpen(false); setPendingAsk(null); }} title="내 졸업현황에 맞춰 답변해 드릴까요?">
        <div className="space-y-3 text-sm leading-relaxed text-ink">
          <p>
            정확한 안내를 위해 <strong>입학년도·학과·학점 요약·평점</strong>을 AI가 볼 수 있어요.
            학번·이름·성적표 원문은 보내지 않아요.
          </p>

          <div>
            <button
              type="button"
              onClick={() => setDetailsOpen(v => !v)}
              aria-expanded={detailsOpen}
              className="inline-flex items-center gap-1 text-[13px] font-semibold text-muted-foreground hover:text-brand"
            >
              <span>자세히 보기</span>
              <ChevronDown className={cn('size-4 transition-transform duration-200', detailsOpen && 'rotate-180')} />
            </button>

            {detailsOpen && (
              <div className="mt-2 space-y-2 rounded-xl bg-slate-50 p-3 text-[13px] text-muted-foreground">
                <ul className="space-y-1">
                  <li>• <b>전달 항목:</b> 질문 내용, 입학년도, 학과, 전공제도, 영역별 이수·부족 학점 요약, 평점</li>
                  <li>• <b>전달되는 곳:</b> Google(미국), OpenRouter 및 AI 모델 제공사(미국), Cloudflare(글로벌)</li>
                  <li>• <b>전달 방식:</b> 질문할 때마다 암호화하여 전달</li>
                  <li>• <b>저장 항목:</b> 답변 개선을 위해 질문 내용, 학과, 입학년도, 답변 평가를 저장해요. 학점 요약과 평점은 저장하지 않아요.</li>
                  <li>• <b>동의 거부 안내:</b> 동의하지 않아도 &lsquo;규정만 질문하기&rsquo;로 챗봇을 이용할 수 있어요. 이때는 질문 내용만 전달돼요.</li>
                </ul>
                {previewSummary && (
                  <div className="border-t border-line-2 pt-2.5 text-xs text-ink">
                    <div className="mb-1.5 font-semibold text-muted-foreground">현재 전달되는 내 요약 정보</div>
                    <dl className="grid grid-cols-[64px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[12.5px]">
                      <dt className="text-muted-foreground">학적</dt>
                      <dd className="font-medium text-foreground">{previewSummary.catalogYear}학번 · {previewSummary.dept}</dd>
                      <dt className="text-muted-foreground">전공제도</dt>
                      <dd className="font-medium text-foreground">
                        {previewSummary.majorSystem}
                        {previewSummary.extraPrograms.length > 0 && ` (${previewSummary.extraPrograms.join(', ')})`}
                      </dd>
                      {typeof previewSummary.gpa === 'number' && (
                        <>
                          <dt className="text-muted-foreground">평점평균</dt>
                          <dd className="font-medium tabular-nums text-foreground">{gpaText(previewSummary.gpa)}</dd>
                        </>
                      )}
                      {previewSummary.requirements.length > 0 && (
                        <>
                          <dt className="text-muted-foreground">졸업요건</dt>
                          <dd className="font-medium text-foreground">영역별 이수·부족 학점</dd>
                        </>
                      )}
                    </dl>
                  </div>
                )}
              </div>
            )}
          </div>

          <label className="flex cursor-pointer items-center gap-2 pt-1 text-[13px] text-muted-foreground">
            <input type="checkbox" checked={dontShow} onChange={e => setDontShow(e.target.checked)} className="size-4 rounded" />
            다시 보지 않기 (나중에 &lsquo;공유 설정&rsquo;에서 언제든 바꿀 수 있어요)
          </label>
          <div className="flex flex-col gap-2 pt-2 sm:flex-row">
            <Button className="sm:flex-1" onClick={() => chooseConsent('full')}>동의하고 맞춤 질문하기</Button>
            <Button variant="outline" className="sm:flex-1" onClick={() => chooseConsent('rules_only')}>동의 없이 규정만 질문하기</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
