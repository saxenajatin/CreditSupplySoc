import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt } from '../../lib/hooks';
import { Badge, DataTable, Field, Input, PageHeader } from '../../components/ui';

interface Row { id: string; documentType: string; expiryDate: string; documentNoMasked: string | null; member: { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null; mobile: string } }

export function ExpiringDocumentsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const [days, setDays] = useState('');
  const q = useQuery({ queryKey: ['expiring', days], queryFn: () => api.get<Row[]>('/members/documents/expiring', { days: days || undefined }) });
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div>
      <PageHeader title={t('members:expiringTitle')} />
      <div className="mb-3 max-w-xs"><Field label={t('settings:documentExpiryAlertDays')}><Input type="number" min={0} max={365} value={days} onChange={(e) => setDays(e.target.value)} /></Field></div>
      <DataTable<Row>
        rows={q.data} loading={q.isLoading} rowKey={(r) => r.id} onRowClick={(r) => navigate(`/members/${r.member.id}`)}
        columns={[
          { key: 'm', header: t('members:memberNo'), render: (r) => <span className="font-mono">{r.member.memberNo}</span> },
          { key: 'n', header: t('members:fullName'), render: (r) => fmt.local(r.member.fullName, r.member.fullNameGu) },
          { key: 'p', header: t('common:mobile'), render: (r) => r.member.mobile },
          { key: 't', header: t('members:documentType'), render: (r) => t(`members:documentTypes.${r.documentType}`) },
          { key: 'e', header: t('members:expiresOn'), render: (r) => <span>{fmt.date(r.expiryDate)} {r.expiryDate < today && <Badge tone="red">{t('members:expired')}</Badge>}</span> },
        ]}
      />
    </div>
  );
}
