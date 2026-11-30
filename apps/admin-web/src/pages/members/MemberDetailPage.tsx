import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import {
  DOCUMENT_TYPES, MEMBER_STATUS_ACTIONS, memberDocumentMetaSchema, memberStatusChangeSchema, memberUpdateSchema, nomineesReplaceSchema, shareTxnSchema,
} from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import {
  Alert, AuthImage, Badge, Button, Card, DataTable, DescList, Field, FileButton, Input, Modal, PageHeader, Select, Spinner, statusTone, Tabs, Textarea, useSuccess,
} from '../../components/ui';
import { useBranches } from '../society/BranchesPage';
import { AddressFields, NomineeFields, PaymentFields } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Member = any;
type Tab = 'profile' | 'kyc' | 'nominees' | 'shares' | 'ledger' | 'history';

function useMember(id: string) {
  return useQuery({ queryKey: ['member', id], queryFn: () => api.get<Member>(`/members/${id}`) });
}

function useInvalidateMember(id: string) {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['member', id] }), qc.invalidateQueries({ queryKey: ['members'] }), qc.invalidateQueries({ queryKey: ['approvals-count'] })]);
}

// ── Profile edit ───────────────────────────────────────────────────────────
function EditProfile({ m, onDone }: { m: Member; onDone: () => void }) {
  const { t } = useTranslation();
  const success = useSuccess();
  const errorText = useErrorText();
  const invalidate = useInvalidateMember(m.id);
  const [error, setError] = useState<string | null>(null);
  const perm = m.addresses.find((a: any) => a.addressType === 'PERMANENT');
  const corr = m.addresses.find((a: any) => a.addressType === 'CORRESPONDENCE');
  const addr = (a: any) => a && { line1: a.line1, line2: a.line2 ?? '', villageCity: a.villageCity, taluka: a.taluka ?? '', district: a.district, state: a.state, pincode: a.pincode };
  const form = useZodForm(memberUpdateSchema, {
    branchId: m.branchId, memberType: m.memberType, title: m.title ?? '', firstName: m.firstName, middleName: m.middleName ?? '', lastName: m.lastName,
    fullNameGu: m.fullNameGu ?? '', relativeName: m.relativeName ?? '', relativeRelation: m.relativeRelation ?? '', gender: m.gender, birthDate: m.birthDate,
    maritalStatus: m.maritalStatus ?? '', occupation: m.occupation ?? '', monthlyIncome: m.monthlyIncome ?? '', mobile: m.mobile,
    alternateMobile: m.alternateMobile ?? '', email: m.email ?? '', pan: m.pan?.startsWith('X') ? '' : (m.pan ?? ''), preferredLanguage: m.preferredLanguage,
    permanentAddress: addr(perm), correspondenceAddress: addr(corr) ?? null, remarks: m.remarks ?? '',
  });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.put(`/members/${m.id}`, v);
      success(t('common:savedSuccessfully'));
      await invalidate();
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('members:firstName')} required error={fieldError(form, 'firstName')}><Input {...form.register('firstName')} /></Field>
        <Field label={t('members:middleName')}><Input {...form.register('middleName')} /></Field>
        <Field label={t('members:lastName')} required error={fieldError(form, 'lastName')}><Input {...form.register('lastName')} /></Field>
        <Field label={t('members:fullNameGu')}><Input lang="gu" {...form.register('fullNameGu')} /></Field>
        <Field label={t('members:relativeName')}><Input {...form.register('relativeName')} /></Field>
        <Field label={t('members:gender')}><Select {...form.register('gender')}>{['MALE', 'FEMALE', 'OTHER'].map((k) => <option key={k} value={k}>{t(`members:genders.${k}`)}</option>)}</Select></Field>
        <Field label={t('members:birthDate')} error={fieldError(form, 'birthDate')}><Input type="date" {...form.register('birthDate')} /></Field>
        <Field label={t('common:mobile')} error={fieldError(form, 'mobile')}><Input inputMode="numeric" {...form.register('mobile')} /></Field>
        <Field label={t('members:alternateMobile')} error={fieldError(form, 'alternateMobile')}><Input inputMode="numeric" {...form.register('alternateMobile')} /></Field>
        <Field label={t('common:email')} error={fieldError(form, 'email')}><Input {...form.register('email')} /></Field>
        <Field label={t('members:pan')} error={fieldError(form, 'pan')}><Input className="uppercase" {...form.register('pan')} /></Field>
        <Field label={t('members:occupation')}><Input {...form.register('occupation')} /></Field>
        <Field label={t('members:monthlyIncome')} error={fieldError(form, 'monthlyIncome')}><Input inputMode="decimal" {...form.register('monthlyIncome')} /></Field>
        <Field label={t('members:preferredLanguage')}><Select {...form.register('preferredLanguage')}><option value="gu">{t('common:gujarati')}</option><option value="en">{t('common:english')}</option></Select></Field>
      </div>
      <h3 className="text-sm font-semibold">{t('members:permanentAddress')}</h3>
      <AddressFields form={form} prefix="permanentAddress" />
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

// ── Status change ──────────────────────────────────────────────────────────
function StatusChange({ m, onDone }: { m: Member; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const branches = useBranches();
  const invalidate = useInvalidateMember(m.id);
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const available = MEMBER_STATUS_ACTIONS.filter((a) =>
    a === 'REACTIVATE' ? m.status === 'SUSPENDED' : a === 'SUSPEND' || a === 'TRANSFER' ? m.status === 'ACTIVE' : ['ACTIVE', 'SUSPENDED'].includes(m.status));
  const form = useZodForm(memberStatusChangeSchema, { action: available[0], effectiveDate: new Date().toISOString().slice(0, 10), reason: '', toBranchId: '', refund: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' } });
  const action = form.watch('action');
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const body = { ...v, refund: v.action === 'CLOSE' && m.shareHolding.shares > 0 ? v.refund : undefined, toBranchId: v.action === 'TRANSFER' ? v.toBranchId : null };
      const r = await api.post<{ status: string }>(`/members/${m.id}/status-change`, body, key);
      success(r.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately'));
      await invalidate();
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Field label={t('members:statusChange')}><Select {...form.register('action')}>{available.map((a) => <option key={a} value={a}>{t(`members:statusActions.${a}`)}</option>)}</Select></Field>
      <Field label={t('members:effectiveDate')} required error={fieldError(form, 'effectiveDate')}><Input type="date" {...form.register('effectiveDate')} /></Field>
      {action === 'TRANSFER' && (
        <Field label={t('members:toBranch')} required error={fieldError(form, 'toBranchId')}>
          <Select {...form.register('toBranchId')} placeholder={t('common:selectPlaceholder')}>{branches.data?.filter((b) => b.id !== m.branchId && b.status === 'ACTIVE').map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}</Select>
        </Field>
      )}
      <Field label={t('common:reason')} required error={fieldError(form, 'reason')}><Textarea {...form.register('reason')} /></Field>
      {action === 'CLOSE' && (
        <>
          <Alert tone="warning">{t('members:closeNote', { amount: fmt.money(m.shareHolding.amount) })}</Alert>
          {m.shareHolding.shares > 0 && <><h3 className="text-sm font-semibold">{t('members:refundPayment')}</h3><PaymentFields form={form} prefix="refund" branchId={m.branchId} /></>}
        </>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" variant={action === 'CLOSE' || action === 'MARK_DECEASED' ? 'danger' : 'primary'} loading={form.formState.isSubmitting}>{t('common:submit')}</Button>
      </div>
    </form>
  );
}

// ── Share transaction ──────────────────────────────────────────────────────
function ShareTxn({ m, txnType, onDone }: { m: Member; txnType: 'ADDITIONAL' | 'REFUND'; onDone: () => void }) {
  const { t } = useTranslation();
  const success = useSuccess();
  const errorText = useErrorText();
  const invalidate = useInvalidateMember(m.id);
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(shareTxnSchema, { txnType, shareCount: 1, valueDate: new Date().toISOString().slice(0, 10), payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' }, remarks: '' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = await api.post<{ status: string }>(`/members/${m.id}/share-transactions`, v, key);
      success(r.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately'));
      await invalidate();
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('members:sharesApplied')} required error={fieldError(form, 'shareCount')}><Input type="number" min={1} {...form.register('shareCount', { valueAsNumber: true })} /></Field>
        <Field label={t('members:valueDate')} required error={fieldError(form, 'valueDate')}><Input type="date" {...form.register('valueDate')} /></Field>
      </div>
      <PaymentFields form={form} prefix="payment" branchId={m.branchId} />
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:submit')}</Button>
      </div>
    </form>
  );
}

// ── KYC tab ────────────────────────────────────────────────────────────────
const docSchema = memberDocumentMetaSchema.extend({ fileId: z.string().uuid('validation:required') });

function KycTab({ m }: { m: Member }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const me = useAuth((s) => s.me);
  const notifyError = useNotifyError();
  const success = useSuccess();
  const invalidate = useInvalidateMember(m.id);
  const [adding, setAdding] = useState(false);
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const form = useZodForm(docSchema, { documentType: 'PAN', documentNo: '', issueDate: '', expiryDate: '', remarks: '', fileId: '' });
  const verify = useMutation({
    mutationFn: (p: { docId: string; status: 'VERIFIED' | 'REJECTED' }) => api.put(`/members/${m.id}/documents/${p.docId}/verification`, { status: p.status }),
    onSuccess: async () => { success(t('common:savedSuccessfully')); await invalidate(); },
    onError: notifyError,
  });
  const remove = useMutation({
    mutationFn: (docId: string) => api.del(`/members/${m.id}/documents/${docId}`),
    onSuccess: invalidate,
    onError: notifyError,
  });
  const setImage = async (kind: 'photo' | 'signature', fileId: string) => {
    try {
      await api.put(`/members/${m.id}/${kind}`, { fileId });
      success(t('common:savedSuccessfully'));
      await invalidate();
    } catch (e) {
      notifyError(e);
    }
  };
  const onSubmit = form.handleSubmit(async (v) => {
    try {
      await api.post(`/members/${m.id}/documents`, v);
      success(t('common:savedSuccessfully'));
      setAdding(false);
      form.reset();
      setFileName('');
      await invalidate();
    } catch (e) {
      if (!applyServerErrors(form, e)) notifyError(e);
    }
  });
  const manage = can('members.documents.manage');
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {(['photo', 'signature'] as const).map((k) => (
          <Card key={k} title={t(`members:${k}`)}>
            <div className="flex items-center gap-4">
              <AuthImage fileId={k === 'photo' ? m.photoFileId : m.signatureFileId} alt={t(`members:${k}`)} className={k === 'photo' ? 'h-28 w-24 rounded object-cover' : 'h-16 w-40 object-contain'} />
              {manage && <FileButton label={t(k === 'photo' ? 'members:uploadPhoto' : 'members:uploadSignature')} accept="image/jpeg,image/png,image/webp" purpose={`member-${k}`} onError={notifyError} onUploaded={(f) => void setImage(k, f.id)} />}
            </div>
          </Card>
        ))}
      </div>
      <Card title={t('members:documents')} actions={manage && <Button onClick={() => setAdding(true)}>{t('members:addDocument')}</Button>}>
        <DataTable rows={m.documents} rowKey={(d: any) => d.id} columns={[
          { key: 't', header: t('members:documentType'), render: (d: any) => t(`members:documentTypes.${d.documentType}`) },
          { key: 'n', header: t('members:documentNo'), render: (d: any) => <span className="font-mono">{d.documentNoMasked ?? '—'}</span> },
          { key: 'e', header: t('members:expiryDate'), render: (d: any) => d.expiryDate ? <span className={d.expiryDate < today ? 'text-red-600' : ''}>{fmt.date(d.expiryDate)}</span> : '—' },
          { key: 'v', header: t('members:verification'), render: (d: any) => <Badge tone={statusTone(d.verificationStatus)}>{t(`members:verificationStatuses.${d.verificationStatus}`)}</Badge> },
          {
            key: 'a', header: '', render: (d: any) => (
              <div className="flex flex-wrap gap-1">
                <Button variant="ghost" onClick={async () => { try { setPreview(await api.blobUrl(`/files/${d.fileId}`)); } catch (e) { notifyError(e); } }}>{t('common:view')}</Button>
                {can('members.kyc.verify') && d.verificationStatus === 'PENDING' && d.uploadedBy !== me?.user.id && (
                  <>
                    <Button variant="ghost" onClick={() => verify.mutate({ docId: d.id, status: 'VERIFIED' })}>{t('members:verify')}</Button>
                    <Button variant="ghost" onClick={() => verify.mutate({ docId: d.id, status: 'REJECTED' })}>{t('members:rejectDoc')}</Button>
                  </>
                )}
                {manage && d.verificationStatus !== 'VERIFIED' && <Button variant="ghost" onClick={() => remove.mutate(d.id)}>{t('common:remove')}</Button>}
              </div>
            ),
          },
        ]} />
      </Card>
      <Modal open={adding} title={t('members:addDocument')} onClose={() => setAdding(false)}>
        <form onSubmit={onSubmit} className="space-y-3" noValidate>
          <Field label={t('members:documentType')} required>
            <Select {...form.register('documentType')}>{DOCUMENT_TYPES.filter((d) => d !== 'PHOTO' && d !== 'SIGNATURE').map((d) => <option key={d} value={d}>{t(`members:documentTypes.${d}`)}</option>)}</Select>
          </Field>
          <Field label={t('members:documentNo')} error={fieldError(form, 'documentNo')}><Input autoComplete="off" {...form.register('documentNo')} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('members:issueDate')} error={fieldError(form, 'issueDate')}><Input type="date" {...form.register('issueDate')} /></Field>
            <Field label={t('members:expiryDate')} error={fieldError(form, 'expiryDate')}><Input type="date" {...form.register('expiryDate')} /></Field>
          </div>
          <Field label={t('members:file')} hint={t('members:fileHint')} error={fieldError(form, 'fileId')}>
            <div className="flex items-center gap-3">
              <FileButton label={t('common:upload')} accept="image/jpeg,image/png,image/webp,application/pdf" purpose="member-document" onError={notifyError}
                onUploaded={(f) => { form.setValue('fileId', f.id, { shouldValidate: true }); setFileName(f.originalName); }} />
              <span className="text-sm text-slate-600">{fileName}</span>
            </div>
          </Field>
          <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setAdding(false)}>{t('common:cancel')}</Button>
            <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
          </div>
        </form>
      </Modal>
      <Modal open={!!preview} title={t('common:view')} wide onClose={() => { if (preview) URL.revokeObjectURL(preview); setPreview(null); }}>
        {preview && <iframe title="document" src={preview} className="h-[60vh] w-full" />}
      </Modal>
    </div>
  );
}

// ── Nominees tab ───────────────────────────────────────────────────────────
function NomineesTab({ m }: { m: Member }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const errorText = useErrorText();
  const success = useSuccess();
  const invalidate = useInvalidateMember(m.id);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(nomineesReplaceSchema, {
    nominees: m.nominees.map((n: any) => ({ name: n.name, nameGu: n.nameGu ?? '', relationship: n.relationship, birthDate: n.birthDate ?? '', sharePercent: n.sharePercent, mobile: n.mobile ?? '', address: n.address ?? '', guardianName: n.guardianName ?? '', guardianRelation: n.guardianRelation ?? '' })),
  });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.put(`/members/${m.id}/nominees`, v);
      success(t('common:savedSuccessfully'));
      setEditing(false);
      await invalidate();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <Card title={t('terms:nominees')} actions={can('members.update') && !['CLOSED', 'REJECTED', 'DECEASED'].includes(m.status) && <Button variant="secondary" onClick={() => setEditing(true)}>{t('common:edit')}</Button>}>
      <DataTable rows={m.nominees} rowKey={(n: any) => n.id} columns={[
        { key: 'n', header: t('common:name'), render: (n: any) => fmt.local(n.name, n.nameGu) },
        { key: 'r', header: t('members:relationship'), render: (n: any) => n.relationship },
        { key: 'b', header: t('members:birthDate'), render: (n: any) => fmt.date(n.birthDate) },
        { key: 'g', header: t('members:guardianName'), render: (n: any) => n.guardianName },
        { key: 's', header: t('members:sharePercent'), align: 'right', render: (n: any) => `${fmt.num(n.sharePercent, 2)}%` },
      ]} />
      <Modal open={editing} title={t('terms:nominees')} onClose={() => setEditing(false)} wide>
        <form onSubmit={onSubmit} className="space-y-3" noValidate>
          {error && <Alert tone="error">{error}</Alert>}
          <NomineeFields form={form} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditing(false)}>{t('common:cancel')}</Button>
            <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
          </div>
        </form>
      </Modal>
    </Card>
  );
}

// ── Ledger tab ─────────────────────────────────────────────────────────────
function LedgerTab({ m, openPdf }: { m: Member; openPdf: (doc: string, extra?: Record<string, string>) => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const q = useQuery({ queryKey: ['member-ledger', m.id, from, to], queryFn: () => api.get<any[]>(`/members/${m.id}/ledger`, { from, to }) });
  return (
    <Card title={t('terms:memberLedger')} actions={m.memberNo && <Button variant="secondary" onClick={() => openPdf('statement', { from, to })}>{t('common:exportPdf')}</Button>}>
      <div className="mb-3 flex flex-wrap gap-2">
        <Input type="date" className="w-auto" aria-label={t('common:from')} value={from} onChange={(e) => setFrom(e.target.value)} />
        <Input type="date" className="w-auto" aria-label={t('common:to')} value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <DataTable rows={q.data} loading={q.isLoading} rowKey={(r: any) => `${r.voucherId}-${r.accountCode}`} empty={t('members:ledgerEmpty')} columns={[
        { key: 'd', header: t('common:date'), render: (r: any) => fmt.date(r.valueDate) },
        { key: 'v', header: t('accounting:voucherNo'), render: (r: any) => <Link className="font-mono text-brand-600 underline" to={`/accounting/vouchers/${r.voucherId}`}>{r.voucherNo}</Link> },
        { key: 'a', header: t('accounting:account'), render: (r: any) => <div>{fmt.local(r.accountName, r.accountNameGu)}<div className="text-xs text-slate-500">{r.narration}</div></div> },
        { key: 'dr', header: t('accounting:debit'), align: 'right', render: (r: any) => (r.debit !== '0' ? fmt.money(r.debit) : '') },
        { key: 'cr', header: t('accounting:credit'), align: 'right', render: (r: any) => (r.credit !== '0' ? fmt.money(r.credit) : '') },
        { key: 'b', header: t('terms:balance'), align: 'right', render: (r: any) => fmt.money(r.balance) },
      ]} />
    </Card>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────
export function MemberDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const notifyError = useNotifyError();
  const q = useMember(id);
  const [tab, setTab] = useState<Tab>('profile');
  const [modal, setModal] = useState<null | 'edit' | 'status' | 'buy' | 'refund'>(null);
  const [pdfLang, setPdfLang] = useState<string>('');
  const [pdf, setPdf] = useState<string | null>(null);

  if (q.isLoading || !q.data) return <Spinner />;
  const m = q.data;
  const openPdf = async (doc: string, extra: Record<string, string> = {}) => {
    try {
      setPdf(await api.blobUrl(`/members/${m.id}/pdf/${doc}`, { lang: pdfLang || undefined, ...extra }));
    } catch (e) {
      notifyError(e);
    }
  };
  const active = m.status === 'ACTIVE';
  const perm = m.addresses.find((a: any) => a.addressType === 'PERMANENT');
  const addrText = (a: any) => a && [a.line1, a.line2, a.villageCity, a.taluka, a.district, a.state, a.pincode].filter(Boolean).join(', ');

  return (
    <div className="space-y-4">
      <PageHeader
        title={<span className="flex items-center gap-3"><AuthImage fileId={m.photoFileId} alt="" className="h-12 w-12 rounded-full object-cover" /><span>{fmt.local(m.fullName, m.fullNameGu)}<span className="ml-2 font-mono text-base text-slate-500">{m.memberNo ?? m.applicationNo}</span></span></span>}
        subtitle={<Badge tone={statusTone(m.status)}>{t(`members:statuses.${m.status}`)}</Badge>}
        actions={<>
          {can('members.update') && !['CLOSED', 'REJECTED', 'DECEASED'].includes(m.status) && <Button variant="secondary" onClick={() => setModal('edit')}>{t('common:edit')}</Button>}
          {can('members.status.change') && ['ACTIVE', 'SUSPENDED'].includes(m.status) && <Button variant="secondary" onClick={() => setModal('status')}>{t('members:statusChange')}</Button>}
          {m.memberNo && (
            <div className="flex items-center gap-1">
              <Select aria-label={t('members:pdfLanguage')} className="w-auto py-1.5" value={pdfLang} onChange={(e) => setPdfLang(e.target.value)}>
                <option value="">{t('members:pdfLanguage')}</option>
                {(['en', 'gu', 'en+gu'] as const).map((l) => <option key={l} value={l}>{t(`settings:docLang.${l}`)}</option>)}
              </Select>
              <Button variant="secondary" onClick={() => void openPdf('id-card')}>{t('members:pdf.idCard')}</Button>
              <Button variant="secondary" onClick={() => void openPdf('certificate')}>{t('members:pdf.certificate')}</Button>
            </div>
          )}
        </>}
      />
      {m.pendingApprovals?.map((a: any) => (
        <Alert key={a.id} tone="warning"><Link className="underline" to={`/approvals/${a.id}`}>{t('members:pendingApproval', { action: t(`approvals:actionCodes.${a.actionCode}`) })}</Link></Alert>
      ))}
      <Tabs value={tab} onChange={setTab} tabs={(['profile', 'kyc', 'nominees', 'shares', 'ledger', 'history'] as Tab[]).map((k) => ({ key: k, label: t(`members:tabs.${k}`) }))} />

      {tab === 'profile' && (
        <Card>
          <DescList items={[
            [t('members:memberNo'), m.memberNo],
            [t('members:applicationNo'), m.applicationNo],
            [t('nav:branch'), fmt.local(m.branch.name, m.branch.nameGu)],
            [t('members:memberType'), t(`members:memberTypes.${m.memberType}`)],
            [t('members:applicationDate'), fmt.date(m.applicationDate)],
            [t('members:admissionDate'), fmt.date(m.admissionDate)],
            [t('members:relativeName'), m.relativeName ? `${m.relativeName}${m.relativeRelation ? ` (${t(`members:relations.${m.relativeRelation}`)})` : ''}` : null],
            [t('members:gender'), t(`members:genders.${m.gender}`)],
            [t('members:birthDate'), fmt.date(m.birthDate)],
            [t('common:mobile'), m.mobile],
            [t('members:alternateMobile'), m.alternateMobile],
            [t('common:email'), m.email],
            [t('members:pan'), m.pan],
            [t('members:aadhaar'), m.aadhaarMasked],
            [t('members:occupation'), m.occupation],
            [t('members:monthlyIncome'), m.monthlyIncome ? fmt.money(m.monthlyIncome) : null],
            [t('members:preferredLanguage'), m.preferredLanguage === 'gu' ? t('common:gujarati') : t('common:english')],
            [t('members:permanentAddress'), addrText(perm)],
            [t('common:remarks'), m.remarks],
          ]} />
        </Card>
      )}
      {tab === 'kyc' && <KycTab m={m} />}
      {tab === 'nominees' && <NomineesTab m={m} />}
      {tab === 'shares' && (
        <div className="space-y-4">
          <Card title={t('members:shareHolding')} actions={can('members.shares.manage') && active && (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setModal('buy')}>{t('members:buyShares')}</Button>
              <Button variant="secondary" onClick={() => setModal('refund')}>{t('members:refundShares')}</Button>
            </div>
          )}>
            <div className="text-2xl font-bold">{t('members:sharesCount', { count: m.shareHolding.shares })} · {fmt.money(m.shareHolding.amount)}</div>
          </Card>
          <Card title={t('members:shareTxns')}>
            <DataTable rows={m.shareTxns} rowKey={(s: any) => s.id} columns={[
              { key: 'd', header: t('members:valueDate'), render: (s: any) => fmt.date(s.valueDate) },
              { key: 't', header: t('members:txnType'), render: (s: any) => t(`members:txnTypes.${s.txnType}`) },
              { key: 'c', header: t('members:certificateNo'), render: (s: any) => s.certificateNo },
              { key: 'n', header: t('terms:share'), align: 'right', render: (s: any) => fmt.num(s.shareCount) },
              { key: 'a', header: t('terms:amount'), align: 'right', render: (s: any) => fmt.money(s.amount) },
              { key: 'm', header: t('terms:paymentMode'), render: (s: any) => t(`common:paymentModes.${s.paymentMode}`) },
              { key: 's', header: t('common:status'), render: (s: any) => <Badge tone={statusTone(s.txnStatus)}>{t(`members:txnStatuses.${s.txnStatus}`)}</Badge> },
            ]} />
          </Card>
          <Card title={t('members:fees')}>
            <DataTable rows={m.fees} rowKey={(f: any) => f.id} columns={[
              { key: 'd', header: t('members:valueDate'), render: (f: any) => fmt.date(f.valueDate) },
              { key: 't', header: t('members:txnType'), render: (f: any) => t(`members:feeTypes.${f.feeType}`) },
              { key: 'a', header: t('terms:amount'), align: 'right', render: (f: any) => fmt.money(f.amount) },
              { key: 's', header: t('common:status'), render: (f: any) => <Badge tone={statusTone(f.txnStatus)}>{t(`members:txnStatuses.${f.txnStatus}`)}</Badge> },
            ]} />
          </Card>
        </div>
      )}
      {tab === 'ledger' && <LedgerTab m={m} openPdf={(d, e) => void openPdf(d, e)} />}
      {tab === 'history' && (
        <Card title={t('members:statusHistory')}>
          <DataTable rows={m.statusHistory} rowKey={(h: any) => h.id} columns={[
            { key: 'd', header: t('members:effectiveDate'), render: (h: any) => fmt.date(h.effectiveDate) },
            { key: 'f', header: t('members:fromStatus'), render: (h: any) => (h.fromStatus ? t(`members:statuses.${h.fromStatus}`) : '—') },
            { key: 't', header: t('members:toStatus'), render: (h: any) => t(`members:statuses.${h.toStatus}`) },
            { key: 'r', header: t('common:reason'), render: (h: any) => h.reason },
            { key: 'a', header: t('users:when'), render: (h: any) => fmt.dateTime(h.changedAt) },
          ]} />
        </Card>
      )}

      <Modal open={modal === 'edit'} title={t('common:edit')} onClose={() => setModal(null)} wide>{modal === 'edit' && <EditProfile m={m} onDone={() => setModal(null)} />}</Modal>
      <Modal open={modal === 'status'} title={t('members:statusChange')} onClose={() => setModal(null)} wide>{modal === 'status' && <StatusChange m={m} onDone={() => setModal(null)} />}</Modal>
      <Modal open={modal === 'buy' || modal === 'refund'} title={modal === 'refund' ? t('members:refundShares') : t('members:buyShares')} onClose={() => setModal(null)} wide>
        {(modal === 'buy' || modal === 'refund') && <ShareTxn m={m} txnType={modal === 'buy' ? 'ADDITIONAL' : 'REFUND'} onDone={() => setModal(null)} />}
      </Modal>
      <Modal open={!!pdf} title={t('common:view')} wide onClose={() => { if (pdf) URL.revokeObjectURL(pdf); setPdf(null); }}>
        {pdf && <iframe title="pdf" src={pdf} className="h-[70vh] w-full" />}
      </Modal>
    </div>
  );
}
