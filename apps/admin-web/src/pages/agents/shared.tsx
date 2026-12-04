import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { FileText } from 'lucide-react';
import { agentCollectionSchema, collectionVerifySchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { Alert, Badge, Button, Field, Input, Select, Textarea, useSuccess } from '../../components/ui';
import { useBankAccounts } from '../accounting/BankAccountsPage';

export interface AgentRef { id: string; agentCode: string; user: { fullName: string; fullNameGu: string | null } }

export interface AgentRow {
  id: string; agentCode: string; userId: string; branchId: string; areaId: string | null; commissionPlanId: string | null; cashLimit: string | null;
  joiningDate: string; status: 'ACTIVE' | 'INACTIVE'; remarks: string | null; allocatedAccounts: number; cashHeld: string;
  user: { id: string; username: string; fullName: string; fullNameGu: string | null; mobile: string | null; status: string };
  area: { id: string; code: string; name: string; nameGu: string | null } | null;
  plan: { id: string; code: string; name: string; nameGu: string | null } | null;
  branch: { id: string; code: string; name: string; nameGu: string | null };
}

export interface AgentDetail extends AgentRow {
  shortageOutstanding: string; pendingDigital: number;
  pendingSettlement: { id: string; settlementNo: string; expectedAmount: string } | null;
}

export interface AccountInfo {
  accountNo: string | null; status: string; memberId: string; memberNo: string | null; memberName: string; memberNameGu: string | null;
  product: string; productGu: string | null; installmentAmount: string | null;
}

export interface AllocationRow {
  id: string; agentId: string; accountType: AccountType; accountId: string; fromDate: string; toDate: string | null; activeSlot: number | null;
  reason: string | null; endReason: string | null; account: AccountInfo | null;
}

export type AccountType = 'RD' | 'LOAN' | 'SAVINGS';

export interface CollectionRow {
  id: string; clientTxnId: string; agentId: string; branchId: string; accountType: AccountType; accountId: string; amount: string; lateFee: string;
  paymentMode: 'CASH' | 'UPI' | 'BANK_TRANSFER'; paymentRef: string | null; valueDate: string; collectedAt: string;
  status: 'PENDING_VERIFICATION' | 'POSTED' | 'REJECTED'; receiptNo: string | null; voucherId: string | null; rejectionReason: string | null;
  settlementId: string | null; commissionId: string | null; remarks: string | null; agent?: AgentRef; account: AccountInfo | null;
}

export interface SettlementRow {
  id: string; settlementNo: string; agentId: string; branchId: string; settlementDate: string; expectedAmount: string; receivedAmount: string;
  shortage: string; excess: string; collectionCount: number; status: 'PENDING_APPROVAL' | 'SETTLED' | 'REJECTED'; voucherId: string | null;
  approvalId: string | null; remarks: string | null; createdAt: string; decidedAt: string | null; agent: AgentRef;
}

export interface Area { id: string; branchId: string; code: string; name: string; nameGu: string | null; description: string | null; status: 'ACTIVE' | 'INACTIVE'; agentCount: number }
export interface Plan { id: string; code: string; name: string; nameGu: string | null; rule: CommissionRule; roundingMode: string; roundingUnit: string; status: 'ACTIVE' | 'INACTIVE'; agentCount: number }

export type SimpleRule =
  | { type: 'FIXED_PER_TRANSACTION'; amount: string; min?: string | null; max?: string | null }
  | { type: 'PERCENT_OF_COLLECTION'; ratePercent: string; min?: string | null; max?: string | null }
  | { type: 'SLAB'; mode: 'FLAT' | 'INCREMENTAL'; slabs: { upTo?: string | null; ratePercent: string }[]; min?: string | null; max?: string | null };
export type CommissionRule = SimpleRule | { type: 'PRODUCT_WISE'; rules: Partial<Record<AccountType, SimpleRule | null>>; defaultRule?: SimpleRule | null; min?: string | null; max?: string | null };

export const ACCOUNT_TYPES: AccountType[] = ['RD', 'LOAN', 'SAVINGS'];

export const useAgentFeatures = () => useQuery({ queryKey: ['agent-features'], queryFn: () => api.get<{ digitalCollectionsEnabled: boolean }>('/agents/features') });
export const useAgents = (branchId?: string | null) =>
  useQuery({ queryKey: ['agents', branchId ?? ''], queryFn: () => api.get<AgentRow[]>('/agents', { branchId }) });
export const useAreas = (branchId?: string | null) =>
  useQuery({ queryKey: ['agent-areas', branchId ?? ''], queryFn: () => api.get<Area[]>('/agents/areas', { branchId }) });
export const usePlans = () => useQuery({ queryKey: ['commission-plans'], queryFn: () => api.get<Plan[]>('/agents/plans') });

export function statusBadge(t: (k: string) => string, kind: 'collection' | 'settlement' | 'commission', status: string) {
  const tone = ['POSTED', 'SETTLED', 'PAID'].includes(status) ? 'green' : status === 'APPROVED' ? 'blue' : status === 'REJECTED' ? 'red' : 'amber';
  return <Badge tone={tone}>{t(`agents:${kind}Statuses.${status}`)}</Badge>;
}

/** Member, account number and product of an allocated / collected account. */
export function AccountCell({ type, account }: { type: AccountType; account: AccountInfo | null }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  if (!account) return <span>—</span>;
  return (
    <div>
      <div>{fmt.local(account.memberName, account.memberNameGu)} <span className="font-mono text-xs text-slate-500">{account.memberNo}</span></div>
      <div className="text-xs text-slate-500">{t(`agents:accountTypes.${type}`)} · <span className="font-mono">{account.accountNo ?? '—'}</span></div>
    </div>
  );
}

/** Open the receipt PDF (posted collections) in a new tab. */
export function ReceiptButton({ collectionId, mine }: { collectionId: string; mine?: boolean }) {
  const { t } = useTranslation();
  const notifyError = useNotifyError();
  const [busy, setBusy] = useState(false);
  return (
    <Button variant="ghost" loading={busy} aria-label={t('agents:receipt')} title={t('agents:receipt')} onClick={async (e) => {
      e.stopPropagation();
      setBusy(true);
      try {
        const url = await api.blobUrl(mine ? `/agents/me/collections/${collectionId}/receipt` : `/agents/collections/${collectionId}/receipt`, { lang: 'en+gu' });
        window.open(url, '_blank', 'noopener');
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } catch (err) {
        notifyError(err);
      } finally {
        setBusy(false);
      }
    }}>
      <FileText className="h-4 w-4" />
    </Button>
  );
}

/**
 * Record a collection for an agent's allocated account. Cash posts at once to agent clearing; UPI / bank transfer
 * (when enabled) waits for verification. The client transaction id is generated once per form, so a retried submit
 * can never post twice.
 */
export function CollectionForm({ agentId, onDone }: { agentId?: string; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const features = useAgentFeatures();
  const agents = useAgents();
  const [clientTxnId] = useState(newIdempotencyKey);
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(agentCollectionSchema, {
    clientTxnId, agentId: agentId ?? '', accountType: 'RD', accountId: '', amount: '', lateFee: '0', valueDate: new Date().toISOString().slice(0, 10),
    paymentMode: 'CASH', paymentRef: '', remarks: '',
  });
  const selectedAgent = form.watch('agentId');
  const accountType = form.watch('accountType') as AccountType;
  const mode = form.watch('paymentMode');
  const allocations = useQuery({
    queryKey: ['agent-allocations', selectedAgent, false],
    enabled: !!selectedAgent,
    queryFn: () => api.get<AllocationRow[]>(`/agents/${selectedAgent}/allocations`),
  });
  const accounts = allocations.data?.filter((a) => a.accountType === accountType) ?? [];
  const account = accounts.find((a) => a.accountId === form.watch('accountId'));

  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = await api.post<{ status: string; duplicate: boolean; receiptNo: string | null }>('/agents/collections', v, key);
      success(r.status === 'POSTED' ? t('agents:collectionPosted', { receiptNo: r.receiptNo }) : t('agents:collectionPending'));
      await Promise.all([qc.invalidateQueries({ queryKey: ['agent-collections'] }), qc.invalidateQueries({ queryKey: ['agent'] }), qc.invalidateQueries({ queryKey: ['agents'] })]);
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });

  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {!agentId && (
          <Field label={t('agents:agent')} required error={fieldError(form, 'agentId')} className="sm:col-span-2">
            <Select {...form.register('agentId')} placeholder={t('common:selectPlaceholder')}>
              {agents.data?.filter((a) => a.status === 'ACTIVE').map((a) => <option key={a.id} value={a.id}>{a.agentCode} · {fmt.local(a.user.fullName, a.user.fullNameGu)}</option>)}
            </Select>
          </Field>
        )}
        <Field label={t('agents:accountType')} required>
          <Select {...form.register('accountType', { onChange: () => form.setValue('accountId', '') })}>
            {ACCOUNT_TYPES.map((k) => <option key={k} value={k}>{t(`agents:accountTypes.${k}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('agents:account')} required error={fieldError(form, 'accountId')} hint={selectedAgent && !accounts.length ? t('agents:noAllocatedAccounts') : undefined}>
          <Select {...form.register('accountId')} placeholder={t('common:selectPlaceholder')}>
            {accounts.map((a) => <option key={a.accountId} value={a.accountId}>{a.account?.accountNo} · {a.account ? fmt.local(a.account.memberName, a.account.memberNameGu) : ''}</option>)}
          </Select>
        </Field>
        <Field label={t('terms:amount')} required error={fieldError(form, 'amount')}
          hint={account?.account?.installmentAmount ? t('agents:installmentHint', { amount: fmt.money(account.account.installmentAmount) }) : undefined}>
          <Input inputMode="decimal" {...form.register('amount')} />
        </Field>
        {accountType === 'RD' && (
          <Field label={t('agents:lateFee')} error={fieldError(form, 'lateFee')}><Input inputMode="decimal" {...form.register('lateFee')} /></Field>
        )}
        <Field label={t('agents:valueDate')} error={fieldError(form, 'valueDate')}><Input type="date" {...form.register('valueDate')} /></Field>
        <Field label={t('terms:paymentMode')} required error={fieldError(form, 'paymentMode')}>
          <Select {...form.register('paymentMode')}>
            <option value="CASH">{t('common:paymentModes.CASH')}</option>
            {features.data?.digitalCollectionsEnabled && <option value="UPI">{t('common:paymentModes.UPI')}</option>}
            {features.data?.digitalCollectionsEnabled && <option value="BANK_TRANSFER">{t('common:paymentModes.BANK_TRANSFER')}</option>}
          </Select>
        </Field>
        {mode !== 'CASH' && (
          <Field label={t('common:paymentRef')} required error={fieldError(form, 'paymentRef')}><Input {...form.register('paymentRef')} /></Field>
        )}
      </div>
      {mode !== 'CASH' && <Alert>{t('agents:digitalNote')}</Alert>}
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('agents:recordCollection')}</Button>
      </div>
    </form>
  );
}

/** Verify (post to a bank account) or reject a pending digital collection. */
export function VerifyForm({ collection, onDone }: { collection: CollectionRow; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const banks = useBankAccounts();
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(collectionVerifySchema, { decision: 'VERIFY', bankAccountId: '', valueDate: new Date().toISOString().slice(0, 10), reason: '' });
  const decision = form.watch('decision');
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.post(`/agents/collections/${collection.id}/verify`, v, `${key}-${v.decision}`);
      success(v.decision === 'VERIFY' ? t('agents:verified') : t('agents:rejectedMsg'));
      await qc.invalidateQueries({ queryKey: ['agent-collections'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
        <AccountCell type={collection.accountType} account={collection.account} />
        <div className="mt-1">{fmt.money(collection.amount)} · {t(`common:paymentModes.${collection.paymentMode}`)} · <span className="font-mono">{collection.paymentRef}</span> · {fmt.date(collection.valueDate)}</div>
      </div>
      <Field label={t('agents:decision')}>
        <Select {...form.register('decision')}>
          <option value="VERIFY">{t('agents:decisionVerify')}</option>
          <option value="REJECT">{t('agents:decisionReject')}</option>
        </Select>
      </Field>
      {decision === 'VERIFY' ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('common:bankAccount')} required error={fieldError(form, 'bankAccountId')}>
            <Select {...form.register('bankAccountId')} placeholder={t('common:selectPlaceholder')}>
              {banks.data?.filter((b) => b.branchId === collection.branchId).map((b) => <option key={b.id} value={b.id}>{b.bankName} · {b.accountNo}</option>)}
            </Select>
          </Field>
          <Field label={t('agents:postingDate')} error={fieldError(form, 'valueDate')} hint={t('agents:postingDateHint')}><Input type="date" {...form.register('valueDate')} /></Field>
        </div>
      ) : (
        <Field label={t('common:reason')} required error={fieldError(form, 'reason')}><Textarea {...form.register('reason')} /></Field>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" variant={decision === 'REJECT' ? 'danger' : 'primary'} loading={form.formState.isSubmitting}>{t('common:submit')}</Button>
      </div>
    </form>
  );
}
