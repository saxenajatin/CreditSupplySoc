import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, XCircle } from 'lucide-react';
import { useFmt } from '../../lib/hooks';
import { DescList, Spinner } from '../../components/ui';

interface Named { name: string; nameGu: string | null }
interface VerifiedBase { valid: true; receiptNo: string; valueDate: string; amount: string; paymentMode: string; memberName: string; branch: Named | null; society: Named | null }
/** A collection by a field agent: one account. */
interface VerifiedAgent extends VerifiedBase { kind: 'AGENT'; accountType: string; accountNo: string; agentCode: string; agentName: string }
/** A payment at the branch counter: one or more accounts, no agent. */
interface VerifiedCounter extends VerifiedBase { kind: 'COUNTER'; lines: { accountType: string; accountNo: string; amount: string }[] }
type Verified = VerifiedAgent | VerifiedCounter;

/**
 * Public page opened by scanning the QR code on an agent or counter receipt. No sign-in: it calls the throttled public endpoint
 * directly, which returns only masked details of a posted collection.
 */
export function ReceiptVerifyPage() {
  const { token } = useParams<{ token: string }>();
  const { t } = useTranslation();
  const fmt = useFmt();
  const q = useQuery({
    queryKey: ['public-receipt', token],
    retry: false,
    queryFn: async () => {
      const res = await fetch(`/api/v1/public/receipts/${encodeURIComponent(token ?? '')}`, { headers: { Accept: 'application/json' } });
      if (res.status === 404 || res.status === 400) return { valid: false } as const;
      if (!res.ok) throw new Error(String(res.status));
      return (await res.json()) as Verified | { valid: false };
    },
  });
  return (
    <div className="flex min-h-screen items-start justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="mb-4 text-lg font-semibold text-slate-900">{t('agents:verifyTitle')}</h1>
        {q.isLoading && <Spinner />}
        {q.isError && <p className="text-sm text-red-700">{t('agents:verifyUnavailable')}</p>}
        {q.data && !q.data.valid && (
          <div className="flex items-start gap-3 text-red-800">
            <XCircle className="mt-0.5 h-6 w-6 shrink-0" />
            <div><div className="font-semibold">{t('agents:receiptInvalid')}</div><p className="text-sm">{t('agents:receiptInvalidNote')}</p></div>
          </div>
        )}
        {q.data && q.data.valid && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 text-green-800">
              <CheckCircle2 className="h-6 w-6 shrink-0" />
              <div className="font-semibold">{t('agents:receiptValid')}</div>
            </div>
            <DescList items={[
              [t('agents:society'), q.data.society ? fmt.local(q.data.society.name, q.data.society.nameGu) : null],
              [t('terms:branch'), q.data.branch ? fmt.local(q.data.branch.name, q.data.branch.nameGu) : null],
              [t('terms:receiptNumber'), <span className="font-mono">{q.data.receiptNo}</span>],
              [t('common:date'), fmt.date(q.data.valueDate)],
              [t('terms:amount'), fmt.money(q.data.amount)],
              [t('terms:paymentMode'), t(`common:paymentModes.${q.data.paymentMode}`)],
              ...(q.data.kind === 'COUNTER'
                ? q.data.lines.map((l): [string, string] => [t('agents:account'), `${t(`agents:accountTypes.${l.accountType}`)} · ${l.accountNo} · ${fmt.money(l.amount)}`])
                : [[t('agents:account'), `${t(`agents:accountTypes.${q.data.accountType}`)} · ${q.data.accountNo}`] as [string, string]]),
              [t('agents:member'), q.data.memberName],
              q.data.kind === 'COUNTER'
                ? [t('agents:collectedBy'), t('counter:paidAtBranch')]
                : [t('agents:collectedBy'), `${q.data.agentCode} · ${q.data.agentName}`],
            ]} />
            <p className="text-xs text-slate-500">{t('agents:verifyNote')}</p>
          </div>
        )}
      </div>
    </div>
  );
}
