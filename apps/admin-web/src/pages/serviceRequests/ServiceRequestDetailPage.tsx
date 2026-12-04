import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { api, newIdempotencyKey } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, DescList, Field, PageHeader, Spinner, Textarea, useSuccess } from '../../components/ui';
import { requestTone, type ServiceRequestRow } from './ServiceRequestsPage';

interface Message {
  id: string; authorType: 'STAFF' | 'CUSTOMER'; body: string | null; statusTo: string | null; createdAt: string;
  authorName: string | null; authorNameGu: string | null;
}
interface Detail extends ServiceRequestRow { messages: Message[] }

const ACCOUNT_LINKS: Record<string, string> = { SAVINGS: '/savings/accounts/', RD: '/rd/accounts/', FD: '/fd/accounts/', LOAN: '/loans/' };
const CLOSED = ['RESOLVED', 'REJECTED', 'CANCELLED'];
type Target = 'IN_PROGRESS' | 'RESOLVED' | 'REJECTED';

export function ServiceRequestDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const fmt = useFmt();
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const manage = useAuth((s) => s.can('serviceRequests.manage'));
  const [reply, setReply] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  // One key per attempt: a double click or a network retry never posts twice.
  const [replyKey, setReplyKey] = useState(newIdempotencyKey);
  const [statusKey, setStatusKey] = useState(newIdempotencyKey);
  const q = useQuery({ queryKey: ['service-request', id], queryFn: () => api.get<Detail>(`/service-requests/${id}`) });
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['service-request', id] });
    await qc.invalidateQueries({ queryKey: ['service-requests'] });
    await qc.invalidateQueries({ queryKey: ['service-requests-open'] });
  };
  const send = useMutation({
    mutationFn: () => api.post(`/service-requests/${id}/messages`, { body: reply.trim() }, replyKey),
    onSuccess: async () => {
      success(t('serviceRequests:replySent'));
      setReply('');
      setReplyKey(newIdempotencyKey());
      await refresh();
    },
    onError: notifyError,
  });
  const setStatus = useMutation({
    mutationFn: (status: Target) => api.post(`/service-requests/${id}/status`, { status, message: statusMessage.trim() || null }, `${statusKey}-${status}`),
    onSuccess: async () => {
      success(t('serviceRequests:statusUpdated'));
      setStatusMessage('');
      setStatusKey(newIdempotencyKey());
      await refresh();
    },
    onError: notifyError,
  });

  if (q.isLoading || !q.data) return <Spinner />;
  const r = q.data;
  const closed = CLOSED.includes(r.status);
  const accountLink = r.accountType && r.accountId ? `${ACCOUNT_LINKS[r.accountType]}${r.accountId}` : null;
  const needsMessage = !statusMessage.trim();
  const busy = (s: Target) => setStatus.isPending && setStatus.variables === s;
  const details: [string, ReactNode][] = [
    [t('serviceRequests:member'), r.member
      ? <span>{fmt.local(r.member.fullName, r.member.fullNameGu)}<span className="block text-xs text-slate-500">{r.member.memberNo} · {r.member.mobile}</span></span>
      : '—'],
    [t('serviceRequests:branch'), r.branch ? fmt.local(r.branch.name, r.branch.nameGu) : '—'],
    [t('serviceRequests:account'), r.accountType
      ? <span>{t(`serviceRequests:accountTypes.${r.accountType}`)} {accountLink ? <Link className="text-brand-700 underline" to={accountLink}>{r.accountNo}</Link> : r.accountNo}</span>
      : '—'],
  ];
  if (r.fromDate) details.push([t('serviceRequests:period'), `${fmt.date(r.fromDate)} – ${fmt.date(r.toDate)}`]);
  details.push([t('serviceRequests:raisedOn'), fmt.dateTime(r.createdAt)], [t('serviceRequests:updatedOn'), fmt.dateTime(r.updatedAt)]);
  if (r.closedAt) details.push([t('serviceRequests:closedOn'), fmt.dateTime(r.closedAt)]);

  return (
    <div className="space-y-4">
      <PageHeader
        title={<span className="flex items-center gap-2">{r.requestNo}<Badge tone={requestTone(r.status)}>{t(`serviceRequests:statuses.${r.status}`)}</Badge></span>}
        subtitle={t(`serviceRequests:types.${r.requestType}`)}
        actions={r.member && <Link className="text-sm text-brand-700 underline" to={`/members/${r.member.id}`}>{t('serviceRequests:openMember')}</Link>}
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card title={t('serviceRequests:subject')} className="lg:col-span-2">
          <h2 className="mb-2 font-semibold">{r.subject}</h2>
          <p className="whitespace-pre-wrap text-sm text-slate-700">{r.description}</p>
          {r.resolution && (
            <div className="mt-4"><Alert tone={r.status === 'RESOLVED' ? 'success' : 'warning'}><strong>{t('serviceRequests:resolution')}:</strong> {r.resolution}</Alert></div>
          )}
        </Card>
        <Card><DescList items={details} /></Card>
      </div>

      <Card title={t('serviceRequests:conversation')}>
        {r.messages.length === 0 && <p className="text-sm text-slate-500">{t('serviceRequests:noMessages')}</p>}
        <ol className="space-y-3">
          {r.messages.map((m) => (
            <li key={m.id} className={clsx('max-w-2xl rounded-lg border p-3 text-sm', m.authorType === 'STAFF' ? 'ml-auto border-brand-100 bg-brand-50' : 'border-slate-200 bg-white')}>
              <div className="mb-1 flex flex-wrap justify-between gap-2 text-xs text-slate-500">
                <span className="font-semibold">
                  {m.authorType === 'STAFF' ? (fmt.local(m.authorName, m.authorNameGu) || t('serviceRequests:staff')) : t('serviceRequests:memberAuthor')}
                </span>
                <span>{fmt.dateTime(m.createdAt)}</span>
              </div>
              {m.statusTo && (
                <div className="mb-1"><Badge tone={requestTone(m.statusTo)}>{t('serviceRequests:statusChangedTo', { status: t(`serviceRequests:statuses.${m.statusTo}`) })}</Badge></div>
              )}
              {m.body && <p className="whitespace-pre-wrap">{m.body}</p>}
            </li>
          ))}
        </ol>
        {closed && <div className="mt-4"><Alert tone="info">{t('serviceRequests:closedNote')}</Alert></div>}
        {!closed && manage && (
          <form className="mt-4 space-y-2" onSubmit={(e) => { e.preventDefault(); if (reply.trim()) send.mutate(); }}>
            <Field label={t('serviceRequests:reply')}>
              <Textarea value={reply} maxLength={2000} placeholder={t('serviceRequests:replyPlaceholder')} onChange={(e) => setReply(e.target.value)} />
            </Field>
            <Button type="submit" loading={send.isPending} disabled={!reply.trim()}>{t('serviceRequests:send')}</Button>
          </form>
        )}
      </Card>

      {!closed && manage && (
        <Card title={t('common:status')}>
          <div className="mb-3"><Alert tone="info">{t('serviceRequests:staffOnlyNote')}</Alert></div>
          <Field label={t('serviceRequests:statusMessage')} hint={t('serviceRequests:statusMessageHint')}>
            <Textarea value={statusMessage} maxLength={2000} onChange={(e) => setStatusMessage(e.target.value)} />
          </Field>
          <div className="mt-3 flex flex-wrap gap-2">
            {r.status === 'OPEN' && (
              <Button variant="secondary" loading={busy('IN_PROGRESS')} onClick={() => setStatus.mutate('IN_PROGRESS')}>{t('serviceRequests:markInProgress')}</Button>
            )}
            <Button disabled={needsMessage} loading={busy('RESOLVED')} onClick={() => setStatus.mutate('RESOLVED')}>{t('serviceRequests:resolve')}</Button>
            <Button variant="danger" disabled={needsMessage} loading={busy('REJECTED')} onClick={() => setStatus.mutate('REJECTED')}>{t('serviceRequests:reject')}</Button>
          </div>
        </Card>
      )}
    </div>
  );
}
