/**
 * 학사 챗봇 학생용 화면 (#/chat, ADR 0035 · 0037 · 0046).
 *
 * 설계 원칙:
 * - ADR 0018: 점수·임베딩·벡터·RRF 등 내부 개발 용어를 화면에 노출하지 않고, 학교 공식 용어와 공지 원문 링크만 보여 준다.
 * - ADR 0009 · 0046 결정 5: 첫 진입 시 국외 이전 고지(개인정보 보호법 제28조의8)를 띄우고,
 *   "내 졸업현황 포함해 시작" / "규정만 질문하기(내 현황 미전송)" 두 경로를 제공한다.
 * - 브라우저에서 계산한 audit() 결과에서 학번·이름·과목 목록을 뺀 익명 요약(StudentSummary)만 전송한다.
 */
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ExternalLink, MessageSquare, Send, ShieldCheck, ThumbsDown, ThumbsUp, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Box, Modal, Page, Switch, cn } from './ui.tsx';
import { access } from './account.ts';
import { modeOf, progName, type PageProps } from './state.ts';
import type {
  ChatAskResponse,
  CitationLink,
  ClarifyOption,
  ReplyMode,
  StudentSummary,
} from '../server/chatbot/types.ts';

type ConsentMode = 'full' | 'rules_only';
const CONSENT_KEY = 'grad-planner.chatbot.consent.v1';

interface ConsentState {
  mode: ConsentMode;
  hideModal: boolean;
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
  const gpaVal = a.gpa?.gpa ?? (typeof profile.checks?.gpa === 'number' ? profile.checks.gpa : undefined);

  // 프로그램별 최상위 졸업요건 항목의 숫자 요약만 전달 (과목 코드·이름·성적 미포함)
  const reqs = a.programs
    .flatMap(pr => (pr.result.children ?? [pr.result]).map(r => ({
      label: r.label ?? r.id,
      have: r.have,
      done: r.done,
      need: r.need,
      ok: r.ok,
    })))
    .slice(0, 24);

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
}

const SAMPLE_QUESTIONS = [
  '재수강은 몇 등급 이하부터 가능하고 최대 성적은 뭐야?',
  '2024학번 졸업이수학점 기준 알려줘',
  '학점포기 신청 자격이랑 최대 학점이 어떻게 돼?',
  '마이크로전공 2개 들으면 심화전공 대신 인정돼?',
];

export function ChatPage(p: PageProps) {
  const [consent, setConsent] = useState<ConsentState | null>(loadConsent);
  const [modalOpen, setModalOpen] = useState(() => !loadConsent()?.hideModal);
  const [dontShow, setDontShow] = useState(() => loadConsent()?.hideModal ?? false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [pendingAsk, setPendingAsk] = useState<{ q: string; docId?: number } | null>(null);

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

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
    const next: ConsentState = { mode: on ? 'full' : 'rules_only', hideModal: consent?.hideModal ?? true };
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
    setBusy(true);

    try {
      const studentSummary = activeConsent.mode === 'full' ? buildAnonymousSummary(p) : null;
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
          { id: `e-${Date.now()}`, role: 'bot', mode: 'refuse', text: j.error || '지금은 답변을 만들지 못했어요. 잠시 후 다시 시도해 주세요.' },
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
        },
      ]);
    } catch {
      setTurns(prev => [
        ...prev,
        { id: `e-${Date.now()}`, role: 'bot', mode: 'refuse', text: '네트워크 연결을 확인한 뒤 다시 질문해 주세요.' },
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
    <Page title="학사 챗봇" narrow>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-1">
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
          <ShieldCheck className="size-4 shrink-0 text-brand" />
          <span className="font-medium text-ink">내 졸업현황 포함</span>
          <Switch on={consent?.mode === 'full'} set={toggleShare} label="내 졸업현황 포함" />
          <span className="text-xs text-muted-foreground max-sm:hidden">
            {consent?.mode === 'full' ? '학번·이름 제외' : '규정만 질문'}
          </span>
        </label>
        <div className="flex items-center gap-2">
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
      </div>

      <Box className="flex min-h-[58vh] flex-col p-0 max-sm:p-0">
        <div ref={listRef} className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
          {turns.length === 0 ? (
            <div className="py-6 text-center">
              <div className="mx-auto mb-3 grid size-12 place-items-center rounded-2xl bg-brand-50 text-brand">
                <MessageSquare className="size-6" />
              </div>
              <h2 className="text-lg font-bold text-ink">상명대 천안캠퍼스 학사 규정과 졸업요건을 물어보세요</h2>
              <p className="mt-1 text-sm text-muted-foreground">답변에는 학교 규정·공지 원문 링크가 함께 제공돼요.</p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                {SAMPLE_QUESTIONS.map(sq => (
                  <button
                    key={sq}
                    type="button"
                    onClick={() => ask(sq)}
                    className="rounded-full border border-line bg-slate-50 px-3.5 py-2 text-left text-[13px] font-medium text-ink transition hover:border-brand/40 hover:bg-brand-50 hover:text-brand"
                  >
                    {sq}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            turns.map(t => (
              <div key={t.id} className={cn('flex', t.role === 'user' ? 'justify-end' : 'justify-start')}>
                <div
                  className={cn(
                    'max-w-[88%] rounded-2xl px-4 py-3 text-[15px] leading-relaxed',
                    t.role === 'user'
                      ? 'bg-brand text-white'
                      : 'border border-line-2 bg-[#F7F9FC] text-ink',
                  )}
                >
                  <p className="whitespace-pre-wrap">{t.text}</p>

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

                  {/* 공지·규정 원문 링크 칩 (ADR 0035: ADR 0018 예외) */}
                  {t.citations && t.citations.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5 border-t border-line-2 pt-2.5">
                      {t.citations.map(c => (
                        c.url ? (
                          <a
                            key={`${t.id}-${c.docId}`}
                            href={c.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-full border border-line bg-white px-2.5 py-1 text-xs font-semibold text-brand hover:bg-brand-50"
                          >
                            <span>{c.title}</span>
                            <ExternalLink className="size-3 shrink-0" />
                          </a>
                        ) : (
                          <span
                            key={`${t.id}-${c.docId}`}
                            className="inline-flex items-center rounded-full border border-line bg-white px-2.5 py-1 text-xs font-medium text-muted-foreground"
                          >
                            {c.title}
                          </span>
                        )
                      ))}
                    </div>
                  )}

                  {/* 👍/👎 피드백 (답변 품질 개선·미해결 질문 수집용) */}
                  {t.role === 'bot' && t.logId && t.logToken && (
                    <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span>도움이 되었나요?</span>
                      <button
                        type="button"
                        aria-label="도움됨"
                        onClick={() => sendFeedback(t.id, t.logId!, t.logToken!, 1)}
                        className={cn('rounded-md p-1 hover:bg-white', t.feedback === 1 && 'bg-brand-50 text-brand')}
                      >
                        <ThumbsUp className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="아쉬움"
                        onClick={() => sendFeedback(t.id, t.logId!, t.logToken!, -1)}
                        className={cn('rounded-md p-1 hover:bg-white', t.feedback === -1 && 'bg-rose-50 text-rose-600')}
                      >
                        <ThumbsDown className="size-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))
          )}

          {busy && (
            <div className="flex justify-start">
              <div className="rounded-2xl border border-line-2 bg-[#F7F9FC] px-4 py-3 text-sm text-muted-foreground">
                관련 학사 규정을 찾고 있어요...
              </div>
            </div>
          )}
        </div>

        <form
          className="flex items-center gap-2 border-t border-line p-3 sm:p-4"
          onSubmit={e => {
            e.preventDefault();
            ask(input);
          }}
        >
          <input
            type="text"
            value={input}
            onChange={e => setInput(e.target.value)}
            maxLength={500}
            placeholder="학사 규정이나 내 졸업요건을 물어보세요..."
            className="h-11 flex-1 rounded-xl border border-line bg-white px-3.5 text-[15px] outline-none focus:border-brand"
          />
          <Button type="submit" disabled={busy || input.trim().length < 2} className="h-11 px-4">
            <Send className="size-4" />
            <span className="ml-1.5 max-sm:hidden">보내기</span>
          </Button>
        </form>
      </Box>

      {/* 첫 진입 동의 팝업 · 공유 설정 상세 (ADR 0035 · 개인정보 보호법 제28조의8 국외 이전 고지 · ADR 0046 결정 5) */}
      <Modal open={modalOpen} onClose={() => { if (consent) setModalOpen(false); }} title="내 졸업현황에 맞춰 답변해 드릴까요?">
        <div className="space-y-3 text-sm leading-relaxed text-ink">
          <p>
            정확한 안내를 위해 <strong>입학년도·학과·학점 요약·평점</strong>을 AI가 볼 수 있어요.
            학번·이름·성적표 원문은 보내지 않으며, 답변이 끝나면 바로 지워져요.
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
                  <li>• <b>전달 항목:</b> 입학년도, 학과, 전공제도, 영역별 이수·부족 학점 요약, 평점</li>
                  <li>• <b>전달되는 곳:</b> Google(미국), OpenRouter 및 AI 모델 제공사(미국), Cloudflare(글로벌)</li>
                  <li>• <b>전달 방식·보관:</b> 질문 시 암호화하여 실시간 전달, 답변 후 즉시 삭제(학적 요약 서버 미저장)</li>
                  <li>• <b>동의 거부 안내:</b> 동의하지 않아도 &lsquo;규정만 질문하기&rsquo;로 챗봇을 이용할 수 있어요.</li>
                </ul>
                {previewSummary && (
                  <div className="border-t border-line-2 pt-2 text-xs text-ink">
                    <div className="mb-1 font-semibold text-muted-foreground">현재 전달되는 내 요약 정보</div>
                    <p>
                      {previewSummary.catalogYear}학번 · {previewSummary.dept} · {previewSummary.majorSystem}
                      {previewSummary.extraPrograms.length > 0 && ` (${previewSummary.extraPrograms.join(', ')})`}
                      {typeof previewSummary.gpa === 'number' && ` · 평점 ${previewSummary.gpa.toFixed(2)}`}
                      {previewSummary.requirements.length > 0 && ` · 영역별 학점 요약 ${previewSummary.requirements.length}개`}
                    </p>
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
            <Button className="flex-1" onClick={() => chooseConsent('full')}>동의하고 맞춤 질문하기</Button>
            <Button variant="outline" className="flex-1" onClick={() => chooseConsent('rules_only')}>동의 없이 규정만 질문하기</Button>
          </div>
        </div>
      </Modal>
    </Page>
  );
}
