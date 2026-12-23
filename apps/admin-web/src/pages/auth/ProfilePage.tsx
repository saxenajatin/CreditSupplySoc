import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { Badge, Button, Card, DataTable, DescList, PageHeader } from '../../components/ui';
import { LanguageSwitcher } from '../../components/LanguageSwitcher';
import { ChangePasswordForm } from './ChangePasswordPage';

interface Session { id: string; clientApp: string; deviceName: string | null; ipAddress: string | null; userAgent: string | null; createdAt: string; lastSeenAt: string; current: boolean }

export function ProfilePage() {
  const { t } = useTranslation();
  const me = useAuth((s) => s.me);
  const fmt = useFmt();
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api.get<Session[]>('/auth/sessions') });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/auth/sessions/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }),
    onError: notifyError,
  });
  return (
    <div className="space-y-5">
      <PageHeader title={t('auth:profile')} />
      <Card title={fmt.local(me?.user.fullName, me?.user.fullNameGu)} actions={<LanguageSwitcher />}>
        <DescList items={[
          [t('users:username'), me?.user.username],
          [t('users:roles'), (me?.roleNames?.map((r) => fmt.local(r.name, r.nameGu)) ?? me?.roles ?? []).join(', ')],
          [t('common:language'), me?.user.preferredLanguage === 'gu' ? t('common:gujarati') : t('common:english')],
        ]} />
      </Card>
      <Card title={t('auth:changePassword')}><div className="max-w-md"><ChangePasswordForm /></div></Card>
      <Card title={t('auth:sessions')}>
        <DataTable<Session>
          rows={sessions.data}
          loading={sessions.isLoading}
          rowKey={(r) => r.id}
          columns={[
            { key: 'device', header: t('auth:device'), render: (r) => <div>{r.clientApp} {r.current && <Badge tone="blue">{t('auth:thisDevice')}</Badge>}<div className="text-xs text-slate-500">{r.deviceName ?? r.userAgent?.slice(0, 60)}</div></div> },
            { key: 'ip', header: t('auth:ipAddress'), render: (r) => r.ipAddress },
            { key: 'seen', header: t('auth:lastSeen'), render: (r) => fmt.dateTime(r.lastSeenAt) },
            { key: 'a', header: '', render: (r) => !r.current && <Button variant="secondary" loading={revoke.isPending && revoke.variables === r.id} onClick={() => revoke.mutate(r.id)}>{t('auth:revoke')}</Button> },
          ]}
        />
      </Card>
    </div>
  );
}
