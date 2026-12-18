/**
 * 학사 챗봇 관리자 화면 (#/admin, ADR 0036 · 0046 · 0047).
 *
 * 탭 구성 (등급별로 보이는 탭이 다르다. 실제 허용 여부는 DB가 판정하고, 화면은 메뉴만 가린다):
 * 1. 문서 관리 : 상태 필터, 등록, 미리보기 수정, 공개 요청(운영자)·공개/반려(담당자 이상), 원본 PDF 내려받기
 * 2. 답 못 한 질문 : 미해결 질문 → 답 지정(운영자는 사용 대기), 사용 대기 답 승인(담당자 이상)
 * 3. 겹침 정리 (담당자 이상) : 범위 안 겹치는 공개 문서 쌍 → 하나 남기고 보관
 * 4. 감사 기록 : 범위 안 기록을 유형·등급·사람으로 골라 보기
 * 5. 권한 관리 (담당자 이상) : 한 단계 아래 등급 지정·회수
 * 6. 파트 관리 (관리자) : 파트 만들기, 학과·문서 종류 넣고 빼기
 */
import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FilePlus2, RefreshCw, Send, Shield, Trash2, Undo2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Box, Modal, Page, Pill, Seg, cn } from './ui.tsx';
import { access } from './account.ts';

const CATEGORIES = [
  '01_학칙규정', '02_수강', '03_학적', '04_다전공', '05_졸업', '06_성적',
  '07_장학', '08_학사일정', '09_FAQ', '10_학생생활', '11_교육과정',
  '12_SM-CDR', '13_교양', '14_학과안내', '15_학과공지',
];

const STATUS_LABEL: Record<string, string> = {
  processing: '읽는 중',
  preview: '미리보기',
  review: '승인 대기',
  published: '공개',
  archived: '보관(구판)',
  trashed: '휴지통',
};

type Role = 'admin' | 'manager' | 'operator';
const ROLE_LABEL: Record<string, string> = { admin: '관리자', manager: '담당자', operator: '운영자', system: '자동 수집', none: '-' };

const AUDIT_TYPE_LABEL: [string, string][] = [
  ['upload', '등록·수정'], ['review', '공개 요청'], ['publish', '공개·보관'], ['reject', '반려·내리기·복구'],
  ['trash', '휴지통·삭제'], ['download', '내려받기'], ['curated', '지정 답'], ['grant', '권한'], ['part', '파트'],
];
const ACTION_LABEL: Record<string, string> = {
  'doc.create': '문서 등록', 'doc.edit': '문서 수정', 'doc.review': '공개 요청', 'doc.published': '공개',
  'doc.preview': '미리보기로 되돌림', 'doc.archived': '구판 보관', 'doc.trashed': '휴지통', 'doc.purge': '영구 삭제',
  'doc.processing': '글자 읽기', 'doc.download': '원본 내려받기',
  'curated.create': '답 지정', 'curated.edit': '답 수정', 'curated.approve': '답 사용 승인', 'curated.delete': '답 삭제',
  'grant.add': '권한 부여', 'grant.change': '권한 변경', 'grant.remove': '권한 회수',
  'part.insert': '파트 추가', 'part.update': '파트 변경', 'part.delete': '파트 삭제',
};

interface Grant { id: number; role: Role; part_id: number | null; part_name: string | null; dept: string | null; expires_at: string | null }
interface RoleRow { id: number; user_id: string; user_name?: string | null; role: Role; part_id: number | null; dept: string | null; expires_at: string | null }
interface Part { id: number; name: string; chatbot_part_scopes: { id: number; dept: string | null; category: string | null }[] }

interface DocRow {
  id: number;
  doc_key: string;
  title: string;
  category: string;
  college: string | null;
  dept: string;
  years_label: string;
  url: string;
  status: string;
  review_note?: string | null;
  storage_path?: string | null;
  parsed_text?: string;
  updated_at: string;
}

interface UnresolvedLog {
  id: number;
  question: string;
  mode: string;
  feedback: number | null;
  dept_hint: string | null;
  year_hint: number | null;
  created_at: string;
}

interface PendingAnswer { id: number; dept: string; question: string; answer: string }
interface OverlapPair { a_id: number; a_title: string; a_years: string; b_id: number; b_title: string; b_years: string; dept: string; cosine_sim: number; year_overlap: boolean }
interface AuditRow {
  id: number; actor_id: string | null; actor_name?: string | null; actor_role: string; action: string; target_type: string; target_id: number | null;
  dept: string | null; category: string | null; before_data: Record<string, unknown> | null; after_data: Record<string, unknown> | null; created_at: string;
}

async function adminPost<T = Record<string, unknown>>(body: object): Promise<T> {
  const jwt = await access();
  if (!jwt) throw new Error('로그인이 필요해요.');
  const r = await fetch('/api/admin/chatbot', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${jwt}` },
    body: JSON.stringify(body),
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error ?? '요청을 처리하지 못했어요.');
  return j;
}

const chip = (on: boolean) => cn(
  'rounded-full px-3 py-1 text-xs font-semibold transition',
  on ? 'bg-brand text-white' : 'bg-slate-100 text-muted-foreground hover:bg-slate-200',
);
const sel = 'h-9 rounded-md border border-line px-2 text-sm';
const short = (id: string | null) => (id ? `${id.slice(0, 8)}…` : '');

export function AdminPage({ toast }: { toast: (m: string) => void }) {
  const [me, setMe] = useState<{ role: Role | null; grants: Grant[] } | null | undefined>(undefined);
  const [tab, setTab] = useState<string>('docs');
  const [statusFilter, setStatusFilter] = useState<string>('preview');
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [logs, setLogs] = useState<UnresolvedLog[]>([]);
  const [pending, setPending] = useState<PendingAnswer[]>([]);
  const [pairs, setPairs] = useState<OverlapPair[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [auditTypes, setAuditTypes] = useState<string[]>([]);
  const [auditRoles, setAuditRoles] = useState<string[]>([]);
  const [auditActor, setAuditActor] = useState('');
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [parts, setParts] = useState<Part[]>([]);
  const [busy, setBusy] = useState(false);

  const [editing, setEditing] = useState<DocRow | null>(null);
  const [overlaps, setOverlaps] = useState<DocRow[]>([]);
  const [replaceId, setReplaceId] = useState<number | ''>('');
  const [rejectNote, setRejectNote] = useState('');

  const [newOpen, setNewOpen] = useState(false);
  const [newForm, setNewForm] = useState({ title: '', category: '15_학과공지', college: '', dept: '전체', yearsLabel: '전체', url: '', parsedText: '' });

  const [answering, setAnswering] = useState<UnresolvedLog | null>(null);
  const [curatedAnswer, setCuratedAnswer] = useState('');

  const [roleForm, setRoleForm] = useState({ userId: '', role: 'operator', partId: '', dept: '', expiresAt: '' });
  const [partName, setPartName] = useState('');
  const [scopeForm, setScopeForm] = useState<Record<number, { kind: 'dept' | 'category'; value: string }>>({});

  const role = me?.role ?? null;
  const canPublish = role === 'admin' || role === 'manager';
  const isAdmin = role === 'admin';

  useEffect(() => {
    adminPost<{ role: Role | null; grants: Grant[] }>({ op: 'me' })
      .then(r => setMe(r.role ? r : null))
      .catch(() => setMe(null));
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };

  const refreshDocs = (st = statusFilter) => run(async () => {
    const r = await adminPost<{ docs: DocRow[] }>({ op: 'docs.list', status: st || undefined });
    setDocs(r.docs ?? []);
  });
  const refreshLogs = () => run(async () => {
    const [l, p] = await Promise.all([
      adminPost<{ logs: UnresolvedLog[] }>({ op: 'logs.unresolved' }),
      adminPost<{ answers: PendingAnswer[] }>({ op: 'curated.pending' }),
    ]);
    setLogs(l.logs ?? []);
    setPending(p.answers ?? []);
  });
  const refreshPairs = () => run(async () => {
    setPairs((await adminPost<{ pairs: OverlapPair[] }>({ op: 'overlaps.list' })).pairs ?? []);
  });
  const refreshAudit = () => run(async () => {
    const r = await adminPost<{ items: AuditRow[] }>({ op: 'audit.list', types: auditTypes, roles: auditRoles, actorId: auditActor || undefined });
    setAudit(r.items ?? []);
  });
  const refreshRoles = () => run(async () => {
    const [r, p] = await Promise.all([
      adminPost<{ roles: RoleRow[] }>({ op: 'roles.list' }),
      adminPost<{ parts: Part[] }>({ op: 'parts.list' }),
    ]);
    setRoles(r.roles ?? []);
    setParts(p.parts ?? []);
  });

  useEffect(() => {
    if (!role) return;
    if (tab === 'docs') refreshDocs(statusFilter);
    else if (tab === 'logs') refreshLogs();
    else if (tab === 'overlaps') refreshPairs();
    else if (tab === 'audit') refreshAudit();
    else refreshRoles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, tab, statusFilter, auditTypes, auditRoles]);

  const openDoc = async (id: number) => {
    try {
      const r = await adminPost<{ doc: DocRow; overlaps: DocRow[] }>({ op: 'docs.get', id });
      setEditing(r.doc);
      setOverlaps(r.overlaps ?? []);
      setReplaceId(r.overlaps?.[0]?.id ?? '');
      setRejectNote('');
    } catch (e) { toast((e as Error).message); }
  };

  const saveEditing = () => adminPost({
    op: 'docs.update',
    id: editing!.id,
    title: editing!.title,
    category: editing!.category,
    college: editing!.college,
    dept: editing!.dept,
    yearsLabel: editing!.years_label,
    url: editing!.url,
    parsedText: editing!.parsed_text ?? '',
  });

  const docAction = (op: string, extra: object, done: string) => run(async () => {
    await adminPost({ op, ...extra });
    toast(done);
    setEditing(null);
    await refreshDocs();
  });

  const download = (id: number) => run(async () => {
    const r = await adminPost<{ url: string }>({ op: 'docs.download', id });
    window.open(r.url, '_blank', 'noopener');
  });

  if (me === undefined) {
    return <Page title="학사 문서 관리" narrow><Box className="text-sm text-muted-foreground">권한을 확인하고 있어요...</Box></Page>;
  }
  if (!role || !me) {
    return (
      <Page title="학사 문서 관리" narrow>
        <Box className="space-y-3">
          <p className="font-semibold text-ink">권한이 있는 계정만 들어올 수 있어요.</p>
          <p className="text-sm text-muted-foreground">학과 운영자는 담당자에게, 담당자는 관리자에게 권한을 요청해 주세요.</p>
          <Button asChild variant="outline"><a href="#/my">마이페이지로 돌아가기</a></Button>
        </Box>
      </Page>
    );
  }

  const tabs: [string, string][] = [
    ['docs', '문서 관리'],
    ['logs', '답 못 한 질문'],
    ...(canPublish ? [['overlaps', '겹침 정리'] as [string, string]] : []),
    ['audit', '기록'],
    ...(canPublish ? [['roles', isAdmin ? '권한·파트' : '권한 관리'] as [string, string]] : []),
  ];

  return (
    <Page title="학사 문서 관리">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone="brand"><Shield className="size-3.5" />{ROLE_LABEL[role]}</Pill>
          {me.grants.filter(g => g.part_name || g.dept).map(g => (
            <Pill key={g.id}>{g.part_name ?? g.dept}{g.expires_at ? ` · ${g.expires_at.slice(0, 10)}까지` : ''}</Pill>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {isAdmin && (
            <Button variant="outline" size="sm" onClick={() => run(async () => { await adminPost({ op: 'sync.trigger' }); toast('자동 수집을 시작했어요.'); })}>
              <RefreshCw className="mr-1.5 size-3.5" />지금 자동 수집
            </Button>
          )}
          <Button size="sm" onClick={() => setNewOpen(true)}>
            <FilePlus2 className="mr-1.5 size-3.5" />문서 등록
          </Button>
        </div>
      </div>

      <Seg value={tab} onChange={setTab} items={tabs} />

      {tab === 'docs' && (
        <Box className="mt-4 space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {(['preview', 'review', 'published', 'archived', 'trashed', ''] as const).map(st => (
              <button key={st || 'all'} type="button" onClick={() => setStatusFilter(st)} className={chip(statusFilter === st)}>
                {st ? STATUS_LABEL[st] : '전체'}
              </button>
            ))}
          </div>

          {busy ? <p className="text-sm text-muted-foreground">불러오는 중...</p> : docs.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">해당 상태의 문서가 없어요.</p>
          ) : (
            <div className="divide-y divide-line-2">
              {docs.map(d => (
                <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div className="min-w-0 flex-1">
                    <button type="button" onClick={() => openDoc(d.id)} className="text-left font-semibold text-ink hover:text-brand">
                      {d.title}
                    </button>
                    <div className="mt-1 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                      <span>{d.category}</span> · <span>{d.dept}</span> · <span>{d.years_label}학번</span> · <span>{STATUS_LABEL[d.status] ?? d.status}</span>
                    </div>
                    {d.review_note && <p className="mt-1 text-xs text-amber-700">반려 사유: {d.review_note}</p>}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {d.storage_path && (
                      <Button variant="ghost" size="icon-sm" aria-label="원본 내려받기" onClick={() => download(d.id)}>
                        <Download className="size-4 text-muted-foreground" />
                      </Button>
                    )}
                    <Button variant="outline" size="sm" onClick={() => openDoc(d.id)}>미리보기·수정</Button>
                    {d.status === 'trashed' ? (
                      <>
                        <Button variant="ghost" size="icon-sm" aria-label="복구" onClick={() => docAction('docs.restore', { id: d.id }, '미리보기로 복구했어요.')}>
                          <Undo2 className="size-4" />
                        </Button>
                        {isAdmin && (
                          <Button variant="destructive" size="sm" onClick={() => docAction('docs.purge', { id: d.id }, '영구 삭제했어요.')}>영구 삭제</Button>
                        )}
                      </>
                    ) : d.status !== 'published' && (
                      <Button variant="ghost" size="icon-sm" aria-label="휴지통" onClick={() => docAction('docs.trash', { id: d.id }, '휴지통으로 옮겼어요.')}>
                        <Trash2 className="size-4 text-muted-foreground" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Box>
      )}

      {tab === 'logs' && (
        <Box className="mt-4 space-y-4">
          {canPublish && pending.length > 0 && (
            <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
              <p className="text-sm font-semibold text-amber-900">사용 승인을 기다리는 답 {pending.length}건</p>
              {pending.map(a => (
                <div key={a.id} className="flex flex-wrap items-start justify-between gap-2 rounded-lg bg-white p-2.5 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink">Q. {a.question}</p>
                    <p className="mt-0.5 whitespace-pre-wrap text-muted-foreground">{a.answer}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{a.dept}</p>
                  </div>
                  <Button size="sm" onClick={() => run(async () => { await adminPost({ op: 'curated.approve', id: a.id }); toast('답을 사용하도록 승인했어요.'); await refreshLogs(); })}>승인</Button>
                </div>
              ))}
            </div>
          )}
          {logs.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">미해결 질문이 없어요.</p> : (
            <div className="divide-y divide-line-2">
              {logs.map(l => (
                <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink">{l.question}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {l.mode === 'refuse' ? '답 못 함' : '👎 아쉬움'}
                      {l.dept_hint ? ` · ${l.dept_hint}` : ''}{l.year_hint ? ` · ${l.year_hint}학번` : ''}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => { setAnswering(l); setCuratedAnswer(''); }}>답변 지정</Button>
                </div>
              ))}
            </div>
          )}
        </Box>
      )}

      {tab === 'overlaps' && (
        <Box className="mt-4 space-y-3">
          <p className="text-sm text-muted-foreground">맡은 범위에서 내용이 거의 같거나, 적용 학번이 겹치고 내용이 비슷한 공개 문서예요.</p>
          {pairs.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">겹치는 문서가 없어요.</p> : (
            <div className="divide-y divide-line-2">
              {pairs.map(p => (
                <div key={`${p.a_id}-${p.b_id}`} className="space-y-2 py-3 text-sm">
                  <div className="flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                    <span>{p.dept}</span> · <span>비슷함 {Math.round(p.cosine_sim * 100)}%</span>{p.year_overlap && <> · <span className="text-amber-700">적용 학번 겹침</span></>}
                  </div>
                  {([[p.a_id, p.a_title, p.a_years, p.b_id], [p.b_id, p.b_title, p.b_years, p.a_id]] as const).map(([keep, title, years, other]) => (
                    <div key={keep} className="flex flex-wrap items-center justify-between gap-2">
                      <button type="button" className="text-left font-medium text-ink hover:text-brand" onClick={() => openDoc(keep)}>{title} <span className="text-xs text-muted-foreground">({years}학번)</span></button>
                      <Button size="sm" variant="outline" onClick={() => run(async () => {
                        await adminPost({ op: 'docs.archive', id: other, keepId: keep });
                        toast('다른 문서를 구판으로 보관했어요.');
                        await refreshPairs();
                      })}>이것만 남기기</Button>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </Box>
      )}

      {tab === 'audit' && (
        <Box className="mt-4 space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {AUDIT_TYPE_LABEL.map(([k, l]) => (
              <button key={k} type="button" className={chip(auditTypes.includes(k))}
                onClick={() => setAuditTypes(t => (t.includes(k) ? t.filter(x => x !== k) : [...t, k]))}>{l}</button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(['admin', 'manager', 'operator', 'system'] as const).map(r => (
              <button key={r} type="button" className={chip(auditRoles.includes(r))}
                onClick={() => setAuditRoles(t => (t.includes(r) ? t.filter(x => x !== r) : [...t, r]))}>{ROLE_LABEL[r]}</button>
            ))}
            <Input className="h-8 w-56" placeholder="사람 ID로 찾기" value={auditActor} onChange={e => setAuditActor(e.target.value)} />
            <Button size="sm" variant="outline" onClick={refreshAudit}>찾기</Button>
          </div>
          {audit.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">기록이 없어요.</p> : (
            <div className="divide-y divide-line-2">
              {audit.map(a => {
                const title = (a.after_data?.title ?? a.before_data?.title ?? a.after_data?.question ?? a.before_data?.question ?? a.after_data?.name ?? a.before_data?.name) as string | undefined;
                return (
                  <div key={a.id} className="py-2.5 text-sm">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-ink">{ACTION_LABEL[a.action] ?? a.action}</span>
                      {title && <span className="text-ink">· {title}</span>}
                    </div>
                    <div className="mt-0.5 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                      <span>{new Date(a.created_at).toLocaleString('ko-KR')}</span> ·
                      <button type="button" className="hover:text-brand" onClick={() => setAuditActor(a.actor_id ?? '')} title={a.actor_id ?? undefined}>{ROLE_LABEL[a.actor_role] ?? a.actor_role}{a.actor_id && ` ${a.actor_name ?? short(a.actor_id)}`}</button>
                      {a.dept && <> · <span>{a.dept}</span></>}
                      {a.after_data?.text_changed === true && <> · <span>본문 바뀜</span></>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Box>
      )}

      {tab === 'roles' && (
        <Box className="mt-4 space-y-4">
          <div className="grid gap-2 sm:grid-cols-5">
            <Input placeholder="사용자 ID" value={roleForm.userId} onChange={e => setRoleForm(f => ({ ...f, userId: e.target.value }))} />
            <select className={sel} value={roleForm.role} onChange={e => setRoleForm(f => ({ ...f, role: e.target.value }))}>
              {isAdmin && <option value="admin">관리자</option>}
              {isAdmin && <option value="manager">담당자</option>}
              <option value="operator">운영자</option>
            </select>
            {roleForm.role === 'manager' && (
              <select className={sel} value={roleForm.partId} onChange={e => setRoleForm(f => ({ ...f, partId: e.target.value }))}>
                <option value="">파트 선택</option>
                {parts.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            )}
            {roleForm.role === 'operator' && (
              <>
                <select className={sel} value={roleForm.dept} onChange={e => setRoleForm(f => ({ ...f, dept: e.target.value }))}>
                  <option value="">학과 선택</option>
                  {[...new Set(parts.flatMap(p => p.chatbot_part_scopes.map(s => s.dept).filter((d): d is string => !!d)))].sort().map(d => <option key={d} value={d}>{d}</option>)}
                </select>
                <Input type="date" aria-label="만료일" value={roleForm.expiresAt} onChange={e => setRoleForm(f => ({ ...f, expiresAt: e.target.value }))} />
              </>
            )}
          </div>
          <Button size="sm" onClick={() => run(async () => {
            await adminPost({ op: 'roles.add', ...roleForm, partId: Number(roleForm.partId) || undefined });
            toast('권한을 부여했어요.');
            setRoleForm({ userId: '', role: 'operator', partId: '', dept: '', expiresAt: '' });
            await refreshRoles();
          })}>권한 부여</Button>
          <div className="divide-y divide-line-2 pt-2">
            {roles.map(r => (
              <div key={r.id} className="flex items-center justify-between py-2.5 text-sm">
                <span>
                  {r.user_name
                    ? <><b>{r.user_name}</b> <code className="text-xs text-muted-foreground">({short(r.user_id)})</code></>
                    : <code>{short(r.user_id)}</code>} · <b>{ROLE_LABEL[r.role]}</b>{' '}
                  {r.part_id ? parts.find(p => p.id === r.part_id)?.name : r.dept}
                  {r.expires_at && <span className="text-muted-foreground"> · {r.expires_at.slice(0, 10)}까지</span>}
                </span>
                <Button variant="ghost" size="sm" onClick={() => run(async () => { await adminPost({ op: 'roles.remove', id: r.id }); toast('권한을 회수했어요.'); await refreshRoles(); })}>회수</Button>
              </div>
            ))}
          </div>

          {isAdmin && (
            <div className="space-y-3 border-t border-line-2 pt-4">
              <p className="font-semibold text-ink">파트</p>
              <div className="flex gap-2">
                <Input placeholder="새 파트 이름 (예: 교학팀 공과계열)" value={partName} onChange={e => setPartName(e.target.value)} />
                <Button size="sm" onClick={() => run(async () => { await adminPost({ op: 'parts.create', name: partName }); setPartName(''); await refreshRoles(); })}>만들기</Button>
              </div>
              {parts.map(p => {
                const f = scopeForm[p.id] ?? { kind: 'dept', value: '' };
                return (
                  <div key={p.id} className="space-y-2 rounded-xl border border-line-2 p-3 text-sm">
                    <div className="flex items-center justify-between">
                      <b>{p.name}</b>
                      <Button variant="ghost" size="sm" onClick={() => run(async () => { await adminPost({ op: 'parts.delete', id: p.id }); await refreshRoles(); })}>삭제</Button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {p.chatbot_part_scopes.map(s => (
                        <span key={s.id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs">
                          {s.dept ?? s.category}
                          <button type="button" aria-label="빼기" onClick={() => run(async () => { await adminPost({ op: 'parts.scope_remove', id: s.id }); await refreshRoles(); })}>
                            <XCircle className="size-3.5 text-muted-foreground" />
                          </button>
                        </span>
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <select className={sel} value={f.kind} onChange={e => setScopeForm(m => ({ ...m, [p.id]: { kind: e.target.value as 'dept' | 'category', value: '' } }))}>
                        <option value="dept">학과</option>
                        <option value="category">공통 문서 종류</option>
                      </select>
                      {f.kind === 'category' ? (
                        <select className={sel} value={f.value} onChange={e => setScopeForm(m => ({ ...m, [p.id]: { ...f, value: e.target.value } }))}>
                          <option value="">종류 선택</option>
                          {CATEGORIES.filter(c => !['11_교육과정', '14_학과안내', '15_학과공지'].includes(c)).map(c => <option key={c} value={c}>{c}</option>)}
                        </select>
                      ) : (
                        <Input placeholder="학과 이름" value={f.value} onChange={e => setScopeForm(m => ({ ...m, [p.id]: { ...f, value: e.target.value } }))} />
                      )}
                      <Button size="sm" variant="outline" onClick={() => run(async () => {
                        await adminPost({ op: 'parts.scope_add', partId: p.id, [f.kind]: f.value });
                        setScopeForm(m => ({ ...m, [p.id]: { kind: f.kind, value: '' } }));
                        await refreshRoles();
                      })}>넣기</Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Box>
      )}

      {/* 미리보기·오타 수정·학번 겹침 경고·공개 모달 */}
      <Modal open={!!editing} onClose={() => setEditing(null)} title="문서 미리보기">
        {editing && (
          <div className="space-y-3 text-sm">
            {editing.review_note && <p className="rounded-xl bg-amber-50 p-3 text-amber-900">반려 사유: {editing.review_note}</p>}
            {canPublish && overlaps.length > 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-900">
                <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="size-4" />적용 학번이 겹치는 공개 문서가 {overlaps.length}건 있어요.</p>
                <select className="mt-2 w-full rounded-md border border-amber-300 bg-white px-2 py-1.5 text-xs" value={replaceId} onChange={e => setReplaceId(e.target.value ? Number(e.target.value) : '')}>
                  <option value="">구판 교체 안 함 (함께 유지)</option>
                  {overlaps.map(o => <option key={o.id} value={o.id}>구판 보관 처리: {o.title} ({o.years_label}학번)</option>)}
                </select>
              </div>
            )}
            <Input value={editing.title} onChange={e => setEditing({ ...editing, title: e.target.value })} placeholder="문서 제목" />
            <div className="grid grid-cols-2 gap-2">
              <select className={sel} value={editing.category} onChange={e => setEditing({ ...editing, category: e.target.value })}>
                {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
              <Input value={editing.years_label} onChange={e => setEditing({ ...editing, years_label: e.target.value })} placeholder="적용 학번 (전체, 2026, 2023~)" />
              <Input value={editing.dept} onChange={e => setEditing({ ...editing, dept: e.target.value })} placeholder="학과 (공통은 전체)" />
              <Input value={editing.url} onChange={e => setEditing({ ...editing, url: e.target.value })} placeholder="공지 원문 URL" />
            </div>
            <textarea
              rows={10}
              value={editing.parsed_text ?? ''}
              onChange={e => setEditing({ ...editing, parsed_text: e.target.value })}
              className="w-full rounded-xl border border-line p-3 font-mono text-xs leading-relaxed"
              placeholder="본문 글자 (스캔 오타를 직접 고칠 수 있어요)"
            />
            {editing.status === 'published' ? (
              <div className="flex gap-2">
                {canPublish && <Button className="flex-1" disabled={busy} onClick={() => run(async () => { await saveEditing(); toast('저장했어요. 다시 공개해야 답변에 반영돼요.'); })}>저장</Button>}
                <Button variant="outline" className={canPublish ? '' : 'flex-1'} disabled={busy} onClick={() => docAction('docs.unpublish', { id: editing.id }, '공개를 내렸어요.')}>공개 내리기</Button>
                {canPublish && (
                  <Button disabled={busy} onClick={() => run(async () => {
                    await saveEditing();
                    const res = await adminPost<{ mode: string; chunks: number }>({ op: 'docs.publish', id: editing.id });
                    toast(res.mode === 'inline' ? `다시 공개했어요 (${res.chunks}개 조각).` : '큰 문서라 잠시 뒤 반영돼요.');
                    setEditing(null);
                    await refreshDocs();
                  })}>다시 공개</Button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <Button variant="outline" disabled={busy} onClick={() => run(async () => { await saveEditing(); toast('저장했어요.'); await refreshDocs(); })}>임시 저장</Button>
                  {canPublish ? (
                    <Button className="flex-1" disabled={busy} onClick={() => run(async () => {
                      await saveEditing();
                      const res = await adminPost<{ mode: string; chunks: number }>({ op: 'docs.publish', id: editing.id, replaceDocId: replaceId === '' ? null : Number(replaceId) });
                      toast(res.mode === 'inline' ? `공개했어요 (${res.chunks}개 조각).` : '큰 문서라 잠시 뒤 반영돼요.');
                      setEditing(null);
                      await refreshDocs();
                    })}>
                      <CheckCircle2 className="mr-1.5 size-4" />{editing.status === 'review' ? '승인하고 공개' : '공개'}
                    </Button>
                  ) : editing.status === 'preview' && (
                    <Button className="flex-1" disabled={busy} onClick={() => run(async () => {
                      await saveEditing();
                      await adminPost({ op: 'docs.request_review', id: editing.id });
                      toast('담당자에게 공개를 요청했어요.');
                      setEditing(null);
                      await refreshDocs();
                    })}>
                      <Send className="mr-1.5 size-4" />공개 요청
                    </Button>
                  )}
                </div>
                {canPublish && editing.status === 'review' && (
                  <div className="flex gap-2">
                    <Input placeholder="반려 사유" value={rejectNote} onChange={e => setRejectNote(e.target.value)} />
                    <Button variant="outline" disabled={busy || !rejectNote.trim()} onClick={() => docAction('docs.reject', { id: editing.id, note: rejectNote }, '반려했어요.')}>반려</Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* 새 문서 등록 모달 */}
      <Modal open={newOpen} onClose={() => setNewOpen(false)} title="새 문서 등록">
        <div className="space-y-3 text-sm">
          <p className="text-xs text-muted-foreground">규정·공지 본문을 붙여 넣어 미리보기로 등록해요.</p>
          <Input placeholder="문서 제목" value={newForm.title} onChange={e => setNewForm(f => ({ ...f, title: e.target.value }))} />
          <div className="grid grid-cols-2 gap-2">
            <select className={sel} value={newForm.category} onChange={e => setNewForm(f => ({ ...f, category: e.target.value }))}>
              {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <Input placeholder="적용 학번 (예: 전체, 2026)" value={newForm.yearsLabel} onChange={e => setNewForm(f => ({ ...f, yearsLabel: e.target.value }))} />
            <Input placeholder="단과대" value={newForm.college} onChange={e => setNewForm(f => ({ ...f, college: e.target.value }))} />
            <Input placeholder="학과 (공통은 전체)" value={newForm.dept} onChange={e => setNewForm(f => ({ ...f, dept: e.target.value }))} />
          </div>
          <Input placeholder="공지 원문 URL" value={newForm.url} onChange={e => setNewForm(f => ({ ...f, url: e.target.value }))} />
          <textarea rows={6} placeholder="문서 본문" value={newForm.parsedText} onChange={e => setNewForm(f => ({ ...f, parsedText: e.target.value }))} className="w-full rounded-xl border border-line p-3 text-xs" />
          <Button className="w-full" onClick={() => run(async () => {
            const r = await adminPost<{ doc: DocRow }>({ op: 'docs.create', ...newForm });
            setNewOpen(false);
            toast('미리보기로 등록했어요.');
            if (r.doc?.id) await openDoc(r.doc.id);
            setStatusFilter('preview');
          })}>미리보기로 등록</Button>
        </div>
      </Modal>

      {/* 미해결 질문 답 지정 모달 */}
      <Modal open={!!answering} onClose={() => setAnswering(null)} title="답변 지정">
        {answering && (
          <div className="space-y-3 text-sm">
            <p className="rounded-xl bg-slate-50 p-3 font-medium text-ink">Q. {answering.question}</p>
            <textarea rows={5} value={curatedAnswer} onChange={e => setCuratedAnswer(e.target.value)} placeholder="학생에게 안내할 정확한 답변을 적어 주세요." className="w-full rounded-xl border border-line p-3 text-sm" />
            <Button className="w-full" onClick={() => run(async () => {
              const r = await adminPost<{ active: boolean }>({
                op: 'curated.upsert',
                question: answering.question,
                answer: curatedAnswer,
                dept: answering.dept_hint ?? '전체',
                resolveLogIds: [answering.id],
              });
              setAnswering(null);
              toast(r.active ? '지정 답변을 반영했어요.' : '담당자 승인 뒤 반영돼요.');
              await refreshLogs();
            })}>{canPublish ? '바로 반영' : '승인 요청'}</Button>
          </div>
        )}
      </Modal>
    </Page>
  );
}
