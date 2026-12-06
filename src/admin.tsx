/**
 * 학사 챗봇 관리자 화면 (#/admin, ADR 0036 · 0046).
 *
 * 4개 탭 구성:
 * 1. 문서 목록 : 유형(15개)·상태 필터, 새 문서 등록, 주간 자동 수집 버튼(super_admin)
 * 2. 미리보기·공개 : 본문 오타 수정 + 학번 겹침 경고(int4range) + 대체 구판 선택 + 즉시 '공개'
 * 3. 답 못 한 질문 : 거절·👎 미해결 질문 목록 → 담당자 지정 답 등록·즉시 반영
 * 4. 권한 관리 : 3단계 역할(super_admin / college_admin / dept_admin) 조회·지정·해제
 *
 * 모든 DB 작업은 /api/admin/chatbot에 사용자 JWT를 넘겨 Postgres RLS가 강제한다.
 */
import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, FilePlus2, RefreshCw, Shield, Trash2, Undo2 } from 'lucide-react';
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
  published: '공개',
  archived: '보관(구판)',
  trashed: '휴지통',
};

interface RoleInfo {
  user_id: string;
  role: 'super_admin' | 'college_admin' | 'dept_admin';
  college: string | null;
  dept: string | null;
}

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

export function AdminPage({ toast }: { toast: (m: string) => void }) {
  const [role, setRole] = useState<RoleInfo | null | undefined>(undefined);
  const [tab, setTab] = useState<'docs' | 'logs' | 'roles'>('docs');
  const [statusFilter, setStatusFilter] = useState<string>('preview');
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [logs, setLogs] = useState<UnresolvedLog[]>([]);
  const [roles, setRoles] = useState<RoleInfo[]>([]);
  const [busy, setBusy] = useState(false);

  // 미리보기·수정 모달 상태
  const [editing, setEditing] = useState<DocRow | null>(null);
  const [overlaps, setOverlaps] = useState<DocRow[]>([]);
  const [replaceId, setReplaceId] = useState<number | ''>('');

  // 새 문서 등록 모달
  const [newOpen, setNewOpen] = useState(false);
  const [newForm, setNewForm] = useState({ title: '', category: '15_학과공지', college: '', dept: '전체', yearsLabel: '전체', url: '', parsedText: '' });

  // 미해결 질문 지정 답 모달
  const [answering, setAnswering] = useState<UnresolvedLog | null>(null);
  const [curatedAnswer, setCuratedAnswer] = useState('');

  // 권한 지정 폼
  const [roleForm, setRoleForm] = useState({ userId: '', role: 'dept_admin', college: '', dept: '' });

  useEffect(() => {
    adminPost<{ role: RoleInfo | null }>({ op: 'me' })
      .then(r => setRole(r.role))
      .catch(() => setRole(null));
  }, []);

  const refreshDocs = async (st = statusFilter) => {
    setBusy(true);
    try {
      const r = await adminPost<{ docs: DocRow[] }>({ op: 'docs.list', status: st || undefined });
      setDocs(r.docs ?? []);
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };

  const refreshLogs = async () => {
    setBusy(true);
    try {
      const r = await adminPost<{ logs: UnresolvedLog[] }>({ op: 'logs.unresolved' });
      setLogs(r.logs ?? []);
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };

  const refreshRoles = async () => {
    setBusy(true);
    try {
      const r = await adminPost<{ roles: RoleInfo[] }>({ op: 'roles.list' });
      setRoles(r.roles ?? []);
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    if (!role) return;
    if (tab === 'docs') refreshDocs(statusFilter);
    else if (tab === 'logs') refreshLogs();
    else refreshRoles();
  }, [role, tab, statusFilter]);

  const openDoc = async (id: number) => {
    try {
      const r = await adminPost<{ doc: DocRow; overlaps: DocRow[] }>({ op: 'docs.get', id });
      setEditing(r.doc);
      setOverlaps(r.overlaps ?? []);
      setReplaceId(r.overlaps?.[0]?.id ?? '');
    } catch (e) { toast((e as Error).message); }
  };

  const saveAndPublish = async (publish: boolean) => {
    if (!editing) return;
    setBusy(true);
    try {
      await adminPost({
        op: 'docs.update',
        id: editing.id,
        title: editing.title,
        category: editing.category,
        college: editing.college,
        dept: editing.dept,
        yearsLabel: editing.years_label,
        url: editing.url,
        parsedText: editing.parsed_text ?? '',
      });
      if (publish) {
        const res = await adminPost<{ mode: string; chunks: number }>({
          op: 'docs.publish',
          id: editing.id,
          replaceDocId: replaceId === '' ? null : Number(replaceId),
        });
        toast(res.mode === 'inline' ? `공개했어요 (${res.chunks}개 조각 반영).` : '큰 문서라 백그라운드에서 처리 중이에요.');
        setEditing(null);
      } else {
        toast('수정 내용을 저장했어요.');
      }
      refreshDocs();
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };

  if (role === undefined) {
    return <Page title="학사 문서 관리" narrow><Box className="text-sm text-muted-foreground">권한을 확인하고 있어요...</Box></Page>;
  }
  if (!role) {
    return (
      <Page title="학사 문서 관리" narrow>
        <Box className="space-y-3">
          <p className="font-semibold text-ink">관리자 권한이 있는 계정만 접근할 수 있어요.</p>
          <p className="text-sm text-muted-foreground">단과대 운영자 또는 전체 관리자에게 권한 지정을 요청해 주세요.</p>
          <Button asChild variant="outline"><a href="#/my">마이페이지로 돌아가기</a></Button>
        </Box>
      </Page>
    );
  }

  return (
    <Page title="학사 문서 관리">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Pill tone="brand"><Shield className="size-3.5" />{role.role}</Pill>
          {role.college && <Pill>{role.college}</Pill>}
          {role.dept && <Pill>{role.dept}</Pill>}
        </div>
        <div className="flex flex-wrap gap-2">
          {role.role === 'super_admin' && (
            <Button variant="outline" size="sm" onClick={async () => {
              try { await adminPost({ op: 'sync.trigger' }); toast('자동 수집 작업을 시작했어요.'); }
              catch (e) { toast((e as Error).message); }
            }}>
              <RefreshCw className="mr-1.5 size-3.5" />지금 자동 수집
            </Button>
          )}
          <Button size="sm" onClick={() => setNewOpen(true)}>
            <FilePlus2 className="mr-1.5 size-3.5" />문서 등록
          </Button>
        </div>
      </div>

      <Seg
        value={tab}
        onChange={v => setTab(v as 'docs' | 'logs' | 'roles')}
        items={[
          ['docs', '문서 관리'],
          ['logs', '답 못 한 질문'],
          ...(role.role !== 'dept_admin' ? [['roles', '권한 관리'] as ['roles', string]] : []),
        ]}
      />

      {tab === 'docs' && (
        <Box className="mt-4 space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {(['preview', 'published', 'archived', 'trashed', ''] as const).map(st => (
              <button
                key={st || 'all'}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={cn(
                  'rounded-full px-3 py-1 text-xs font-semibold transition',
                  statusFilter === st ? 'bg-brand text-white' : 'bg-slate-100 text-muted-foreground hover:bg-slate-200',
                )}
              >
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
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button variant="outline" size="sm" onClick={() => openDoc(d.id)}>미리보기·수정</Button>
                    {d.status !== 'trashed' ? (
                      <Button variant="ghost" size="icon-sm" aria-label="휴지통" onClick={async () => {
                        await adminPost({ op: 'docs.trash', id: d.id }); toast('휴지통으로 옮겼어요.'); refreshDocs();
                      }}><Trash2 className="size-4 text-muted-foreground" /></Button>
                    ) : (
                      <>
                        <Button variant="ghost" size="icon-sm" aria-label="복구" onClick={async () => {
                          await adminPost({ op: 'docs.restore', id: d.id }); toast('미리보기로 복구했어요.'); refreshDocs();
                        }}><Undo2 className="size-4" /></Button>
                        {role.role === 'super_admin' && (
                          <Button variant="destructive" size="sm" onClick={async () => {
                            await adminPost({ op: 'docs.purge', id: d.id }); toast('영구 삭제했어요.'); refreshDocs();
                          }}>영구 삭제</Button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Box>
      )}

      {tab === 'logs' && (
        <Box className="mt-4 space-y-3">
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

      {tab === 'roles' && (
        <Box className="mt-4 space-y-4">
          <div className="grid gap-2 sm:grid-cols-4">
            <Input placeholder="사용자 UUID" value={roleForm.userId} onChange={e => setRoleForm(f => ({ ...f, userId: e.target.value }))} />
            <select className="h-9 rounded-md border border-line px-2 text-sm" value={roleForm.role} onChange={e => setRoleForm(f => ({ ...f, role: e.target.value }))}>
              {role.role === 'super_admin' && <option value="super_admin">전체 관리자</option>}
              {role.role === 'super_admin' && <option value="college_admin">단과대 운영자</option>}
              <option value="dept_admin">학과 담당자</option>
            </select>
            <Input placeholder="단과대 (예: 공과대학)" value={roleForm.college} onChange={e => setRoleForm(f => ({ ...f, college: e.target.value }))} />
            <Input placeholder="학과 (dept_admin 필수)" value={roleForm.dept} onChange={e => setRoleForm(f => ({ ...f, dept: e.target.value }))} />
          </div>
          <Button size="sm" onClick={async () => {
            try {
              await adminPost({ op: 'roles.set', ...roleForm });
              toast('권한을 저장했어요.');
              setRoleForm({ userId: '', role: 'dept_admin', college: '', dept: '' });
              refreshRoles();
            } catch (e) { toast((e as Error).message); }
          }}>권한 부여</Button>
          <div className="divide-y divide-line-2 pt-2">
            {roles.map(r => (
              <div key={r.user_id} className="flex items-center justify-between py-2.5 text-sm">
                <span><code>{r.user_id.slice(0, 8)}...</code> · <b>{r.role}</b> {r.college ?? ''} {r.dept ?? ''}</span>
                <Button variant="ghost" size="sm" onClick={async () => {
                  await adminPost({ op: 'roles.set', userId: r.user_id, role: 'remove' });
                  toast('권한을 해제했어요.'); refreshRoles();
                }}>해제</Button>
              </div>
            ))}
          </div>
        </Box>
      )}

      {/* 미리보기·오타 수정·학번 겹침 경고·공개 모달 */}
      <Modal open={!!editing} onClose={() => setEditing(null)} title="문서 미리보기 및 공개">
        {editing && (
          <div className="space-y-3 text-sm">
            {overlaps.length > 0 && (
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
              <select className="h-9 rounded-md border border-line px-2" value={editing.category} onChange={e => setEditing({ ...editing, category: e.target.value })}>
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
            <div className="flex gap-2">
              <Button variant="outline" disabled={busy} onClick={() => saveAndPublish(false)}>임시 저장</Button>
              <Button className="flex-1" disabled={busy} onClick={() => saveAndPublish(true)}>
                <CheckCircle2 className="mr-1.5 size-4" />공개 반영 (2~3초)
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* 새 문서 등록 모달 */}
      <Modal open={newOpen} onClose={() => setNewOpen(false)} title="새 문서 등록">
        <div className="space-y-3 text-sm">
          <p className="text-xs text-muted-foreground">규정·공지 본문을 붙여 넣어 미리보기로 등록한 뒤 공개할 수 있어요.</p>
          <Input placeholder="문서 제목" value={newForm.title} onChange={e => setNewForm(f => ({ ...f, title: e.target.value }))} />
          <div className="grid grid-cols-2 gap-2">
            <select className="h-9 rounded-md border border-line px-2" value={newForm.category} onChange={e => setNewForm(f => ({ ...f, category: e.target.value }))}>
              {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <Input placeholder="적용 학번 (예: 전체, 2026)" value={newForm.yearsLabel} onChange={e => setNewForm(f => ({ ...f, yearsLabel: e.target.value }))} />
            <Input placeholder="단과대" value={newForm.college} onChange={e => setNewForm(f => ({ ...f, college: e.target.value }))} />
            <Input placeholder="학과 (공통은 전체)" value={newForm.dept} onChange={e => setNewForm(f => ({ ...f, dept: e.target.value }))} />
          </div>
          <Input placeholder="공지 원문 URL" value={newForm.url} onChange={e => setNewForm(f => ({ ...f, url: e.target.value }))} />
          <textarea rows={6} placeholder="문서 본문" value={newForm.parsedText} onChange={e => setNewForm(f => ({ ...f, parsedText: e.target.value }))} className="w-full rounded-xl border border-line p-3 text-xs" />
          <Button className="w-full" onClick={async () => {
            try {
              const r = await adminPost<{ doc: DocRow }>({ op: 'docs.create', ...newForm });
              setNewOpen(false);
              toast('미리보기로 등록했어요.');
              if (r.doc?.id) openDoc(r.doc.id);
              refreshDocs('preview');
            } catch (e) { toast((e as Error).message); }
          }}>미리보기로 등록</Button>
        </div>
      </Modal>

      {/* 미해결 질문 지정 답 모달 */}
      <Modal open={!!answering} onClose={() => setAnswering(null)} title="담당자 답변 지정">
        {answering && (
          <div className="space-y-3 text-sm">
            <p className="rounded-xl bg-slate-50 p-3 font-medium text-ink">Q. {answering.question}</p>
            <textarea rows={5} value={curatedAnswer} onChange={e => setCuratedAnswer(e.target.value)} placeholder="학생에게 바로 안내할 정확한 답변을 적어 주세요." className="w-full rounded-xl border border-line p-3 text-sm" />
            <Button className="w-full" onClick={async () => {
              try {
                await adminPost({
                  op: 'curated.upsert',
                  question: answering.question,
                  answer: curatedAnswer,
                  dept: answering.dept_hint ?? '전체',
                  resolveLogIds: [answering.id],
                });
                setAnswering(null);
                toast('지정 답변을 반영했어요.');
                refreshLogs();
              } catch (e) { toast((e as Error).message); }
            }}>승인·즉시 반영</Button>
          </div>
        )}
      </Modal>
    </Page>
  );
}
