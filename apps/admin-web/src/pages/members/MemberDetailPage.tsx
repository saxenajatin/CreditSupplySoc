import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import {
  DOCUMENT_TYPES, MEMBER_STATUS_ACTIONS, TDS_FORM_TYPES, memberDocumentMetaSchema, memberStatusChangeSchema, memberUpdateSchema, nomineesReplaceSchema,
  shareTxnSchema, tdsDeclarationSchema,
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
import { OpenAccountForm, SavingsStatusBadge, type SavingsAccountRow } from '../savings/shared';
import { OpenRdForm, RdStatusBadge, type RdAccountRow } from '../rd/shared';
import { FdStatusBadge, OpenFdForm, useInterestLabel, type FdAccountRow } from '../fd/shared';
import { ApplyLoanForm, DpdBadge, LoanStatusBadge, type LoanRow } from '../loans/shared';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Member = any;
type Tab = 'profile' | 'kyc' | 'nominees' | 'shares' | 'savings' | 'rd' | 'fd' | 'loans' | 'ledger' | 'history';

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

// ── RD tab ─────────────────────────────────────────────────────────────────
function RdTab({ m }: { m: Member }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const navigate = useNavigate();
  const [opening, setOpening] = useState(false);
  const q = useQuery({
    queryKey: ['rd-accounts', 'member', m.id],
    queryFn: () => api.get<{ data: RdAccountRow[] }>('/rd/accounts', { memberId: m.id, pageSize: 100 }),
  });
  return (
    <Card title={t('terms:recurringDeposit')} actions={can('rd.open') && m.status === 'ACTIVE' && <Button onClick={() => setOpening(true)}>{t('rd:openAccount')}</Button>}>
      <DataTable<RdAccountRow> rows={q.data?.data} loading={q.isLoading} rowKey={(a) => a.id} empty={t('rd:noAccounts')}
        onRowClick={(a) => navigate(`/rd/accounts/${a.id}`)} columns={[
          { key: 'n', header: t('rd:accountNo'), render: (a) => <span className="font-mono">{a.accountNo ?? '—'}</span> },
          { key: 's', header: t('rd:scheme'), render: (a) => `${a.scheme.code} · ${fmt.local(a.scheme.name, a.scheme.nameGu)}` },
          { key: 'i', header: t('rd:installmentAmount'), align: 'right', render: (a) => `${fmt.money(a.installmentAmount)} × ${fmt.num(a.installmentCount)}` },
          { key: 'd', header: t('rd:maturityDate'), render: (a) => fmt.date(a.maturityDate) },
          { key: 'b', header: t('terms:balance'), align: 'right', render: (a) => fmt.money(a.balance) },
          { key: 'st', header: t('common:status'), render: (a) => <RdStatusBadge status={a.status} isDefault={a.isDefault} /> },
        ]} />
      <Modal open={opening} wide title={t('rd:openAccount')} onClose={() => setOpening(false)}>
        {opening && <OpenRdForm memberId={m.id} onDone={(id) => { setOpening(false); if (id) navigate(`/rd/accounts/${id}`); }} />}
      </Modal>
    </Card>
  );
}

// ── FD tab ─────────────────────────────────────────────────────────────────
interface Declaration {
  id: string; formType: string; declarationDate: string; referenceNo: string | null; remarks: string | null; status: string;
  financialYear: { id: string; code: string };
}

function DeclarationForm({ m, onDone }: { m: Member; onDone: () => void }) {
  const { t } = useTranslation();
  const success = useSuccess();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const years = useQuery({
    queryKey: ['fd-declaration-years'],
    queryFn: () => api.get<{ id: string; code: string; startDate: string; endDate: string }[]>('/fd/tds-declarations/financial-years'),
  });
  const today = new Date().toISOString().slice(0, 10);
  const current = years.data?.find((y) => y.startDate <= today && y.endDate >= today);
  const form = useZodForm(tdsDeclarationSchema, { memberId: m.id, financialYearId: '', formType: 'FORM_15G', declarationDate: today, referenceNo: '', remarks: '' });
  useEffect(() => {
    if (current && !form.getValues('financialYearId')) form.setValue('financialYearId', current.id);
  }, [current?.id]);
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.post('/fd/tds-declarations', v);
      success(t('fd:declarationAdded'));
      await qc.invalidateQueries({ queryKey: ['fd-declarations', m.id] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('fd:financialYear')} required error={fieldError(form, 'financialYearId')}>
          <Select {...form.register('financialYearId')} placeholder={t('common:selectPlaceholder')}>
            {years.data?.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}
          </Select>
        </Field>
        <Field label={t('fd:formType')} required error={fieldError(form, 'formType')}>
          <Select {...form.register('formType')}>{TDS_FORM_TYPES.map((f) => <option key={f} value={f}>{t(`fd:formTypes.${f}`)}</option>)}</Select>
        </Field>
        <Field label={t('fd:declarationDate')} required error={fieldError(form, 'declarationDate')}><Input type="date" {...form.register('declarationDate')} /></Field>
        <Field label={t('fd:referenceNo')} error={fieldError(form, 'referenceNo')}><Input {...form.register('referenceNo')} /></Field>
      </div>
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

function FdTab({ m }: { m: Member }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const navigate = useNavigate();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const qc = useQueryClient();
  const interestLabel = useInterestLabel();
  const [opening, setOpening] = useState(false);
  const [declaring, setDeclaring] = useState(false);
  const q = useQuery({
    queryKey: ['fd-accounts', 'member', m.id],
    queryFn: () => api.get<{ data: FdAccountRow[] }>('/fd/accounts', { memberId: m.id, pageSize: 100 }),
  });
  const declarations = useQuery({ queryKey: ['fd-declarations', m.id], queryFn: () => api.get<Declaration[]>('/fd/tds-declarations', { memberId: m.id }) });
  const revoke = useMutation({
    mutationFn: (id: string) => api.put(`/fd/tds-declarations/${id}/revoke`, {}),
    onSuccess: async () => {
      success(t('fd:revoked'));
      await qc.invalidateQueries({ queryKey: ['fd-declarations', m.id] });
    },
    onError: notifyError,
  });
  const manageTds = can('fd.tds.manage');
  return (
    <div className="space-y-4">
      <Card title={t('terms:fixedDeposit')} actions={can('fd.open') && m.status === 'ACTIVE' && <Button onClick={() => setOpening(true)}>{t('fd:openAccount')}</Button>}>
        <DataTable<FdAccountRow> rows={q.data?.data} loading={q.isLoading} rowKey={(a) => a.id} empty={t('fd:noAccounts')}
          onRowClick={(a) => navigate(`/fd/accounts/${a.id}`)} columns={[
            { key: 'n', header: t('fd:accountNo'), render: (a) => <span className="font-mono">{a.accountNo ?? '—'}</span> },
            { key: 's', header: t('fd:scheme'), render: (a) => <div>{a.scheme.code}<div className="text-xs text-slate-500">{interestLabel(a.interestType, a.payoutFrequency)}</div></div> },
            { key: 'p', header: t('fd:principal'), align: 'right', render: (a) => fmt.money(a.principal) },
            { key: 'r', header: t('terms:interestRate'), align: 'right', render: (a) => `${fmt.num(a.interestRate, 2)}%` },
            { key: 'd', header: t('fd:maturityDate'), render: (a) => fmt.date(a.maturityDate) },
            { key: 'ma', header: t('fd:maturityAmount'), align: 'right', render: (a) => fmt.money(a.maturityAmount) },
            { key: 'st', header: t('common:status'), render: (a) => <FdStatusBadge status={a.status} /> },
          ]} />
      </Card>
      <Card title={t('fd:declarations')} actions={manageTds && <Button variant="secondary" onClick={() => setDeclaring(true)}>{t('fd:addDeclaration')}</Button>}>
        <p className="mb-2 text-xs text-slate-600">{t('fd:declarationsHelp')}</p>
        <DataTable<Declaration> rows={declarations.data} loading={declarations.isLoading} rowKey={(r) => r.id} empty={t('fd:noDeclarations')} columns={[
          { key: 'y', header: t('fd:financialYear'), render: (r) => r.financialYear.code },
          { key: 'f', header: t('fd:formType'), render: (r) => t(`fd:formTypes.${r.formType}`) },
          { key: 'd', header: t('fd:declarationDate'), render: (r) => fmt.date(r.declarationDate) },
          { key: 'r', header: t('fd:referenceNo'), render: (r) => r.referenceNo },
          { key: 's', header: t('common:status'), render: (r) => <Badge tone={r.status === 'ACTIVE' ? 'green' : 'slate'}>{t(`fd:declarationStatuses.${r.status}`)}</Badge> },
          {
            key: 'a', header: '', render: (r) => manageTds && r.status === 'ACTIVE' && (
              <Button variant="ghost" loading={revoke.isPending && revoke.variables === r.id} onClick={() => revoke.mutate(r.id)}>{t('fd:revoke')}</Button>
            ),
          },
        ]} />
      </Card>
      <Modal open={opening} wide title={t('fd:openAccount')} onClose={() => setOpening(false)}>
        {opening && <OpenFdForm memberId={m.id} onDone={(id) => { setOpening(false); if (id) navigate(`/fd/accounts/${id}`); }} />}
      </Modal>
      <Modal open={declaring} title={t('fd:addDeclaration')} onClose={() => setDeclaring(false)}>
        {declaring && <DeclarationForm m={m} onDone={() => setDeclaring(false)} />}
      </Modal>
    </div>
  );
}

// ── Loans tab ──────────────────────────────────────────────────────────────
interface Guarantee {
  id: string; status: string; consentDate: string | null;
  account: { id: string; applicationNo: string; accountNo: string | null; status: string; loanAmount: string | null; requestedAmount: string; principalOutstanding: string; member: { memberNo: string | null; fullName: string; fullNameGu: string | null } };
}

function LoansTab({ m }: { m: Member }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const navigate = useNavigate();
  const [applying, setApplying] = useState(false);
  const loans = useQuery({ queryKey: ['loan-accounts', 'member', m.id], queryFn: () => api.get<{ data: LoanRow[] }>('/loans/accounts', { memberId: m.id, pageSize: 100 }) });
  const guarantees = useQuery({ queryKey: ['loan-guarantees', m.id], queryFn: () => api.get<Guarantee[]>('/loans/reports/guarantors', { memberId: m.id }) });
  return (
    <div className="space-y-4">
      <Card title={t('loans:memberLoans')} actions={can('loans.apply') && m.status === 'ACTIVE' && <Button onClick={() => setApplying(true)}>{t('loans:newApplication')}</Button>}>
        <DataTable<LoanRow> rows={loans.data?.data} loading={loans.isLoading} rowKey={(a) => a.id} empty={t('loans:noAccounts')} onRowClick={(a) => navigate(`/loans/${a.id}`)} columns={[
          { key: 'n', header: t('loans:accountNo'), render: (a) => <div className="font-mono">{a.accountNo ?? '—'}<div className="text-xs text-slate-500">{a.applicationNo}</div></div> },
          { key: 'p', header: t('loans:product'), render: (a) => a.product.code },
          { key: 'a', header: t('loans:amount'), align: 'right', render: (a) => fmt.money(a.loanAmount ?? a.requestedAmount) },
          { key: 'o', header: t('loans:outstanding'), align: 'right', render: (a) => (a.status === 'ACTIVE' ? fmt.money(a.principalOutstanding) : '—') },
          { key: 'd', header: t('loans:dpd'), render: (a) => (a.status === 'ACTIVE' ? <DpdBadge dpd={a.dpd} assetClass={a.assetClass} /> : null) },
          { key: 'st', header: t('common:status'), render: (a) => <LoanStatusBadge status={a.status} /> },
        ]} />
      </Card>
      <Card title={t('loans:guaranteesGiven')}>
        <DataTable<Guarantee> rows={guarantees.data} loading={guarantees.isLoading} rowKey={(g) => g.id} empty={t('loans:noGuarantees')} onRowClick={(g) => navigate(`/loans/${g.account.id}`)} columns={[
          { key: 'n', header: t('loans:accountNo'), render: (g) => <span className="font-mono">{g.account.accountNo ?? g.account.applicationNo}</span> },
          { key: 'b', header: t('loans:borrower'), render: (g) => `${g.account.member.memberNo ?? ''} · ${fmt.local(g.account.member.fullName, g.account.member.fullNameGu)}` },
          { key: 'a', header: t('loans:amount'), align: 'right', render: (g) => fmt.money(g.account.loanAmount ?? g.account.requestedAmount) },
          { key: 'o', header: t('loans:outstanding'), align: 'right', render: (g) => fmt.money(g.account.principalOutstanding) },
          { key: 's', header: t('loans:loanStatus'), render: (g) => <LoanStatusBadge status={g.account.status} /> },
        ]} />
      </Card>
      <Modal open={applying} wide title={t('loans:newApplication')} onClose={() => setApplying(false)}>
        {applying && <ApplyLoanForm memberId={m.id} onDone={(id) => { setApplying(false); if (id) navigate(`/loans/${id}`); }} />}
      </Modal>
    </div>
  );
}

// ── Savings tab ────────────────────────────────────────────────────────────
function SavingsTab({ m }: { m: Member }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const navigate = useNavigate();
  const [opening, setOpening] = useState(false);
  const q = useQuery({
    queryKey: ['savings-accounts', 'member', m.id],
    queryFn: () => api.get<{ data: SavingsAccountRow[] }>('/savings/accounts', { memberId: m.id, pageSize: 100 }),
  });
  return (
    <Card title={t('terms:savingsAccount')} actions={can('savings.open') && m.status === 'ACTIVE' && <Button onClick={() => setOpening(true)}>{t('savings:openAccount')}</Button>}>
      <DataTable<SavingsAccountRow> rows={q.data?.data} loading={q.isLoading} rowKey={(a) => a.id} empty={t('savings:noAccounts')}
        onRowClick={(a) => navigate(`/savings/accounts/${a.id}`)} columns={[
          { key: 'n', header: t('savings:accountNo'), render: (a) => <span className="font-mono">{a.accountNo ?? '—'}</span> },
          { key: 's', header: t('savings:scheme'), render: (a) => `${a.scheme.code} · ${fmt.local(a.scheme.name, a.scheme.nameGu)}` },
          { key: 'o', header: t('savings:openingDate'), render: (a) => fmt.date(a.openedDate) },
          { key: 'b', header: t('terms:balance'), align: 'right', render: (a) => fmt.money(a.balance) },
          { key: 'st', header: t('common:status'), render: (a) => <SavingsStatusBadge status={a.status} freezeType={a.freezeType} /> },
        ]} />
      <Modal open={opening} wide title={t('savings:openAccount')} onClose={() => setOpening(false)}>
        {opening && <OpenAccountForm memberId={m.id} onDone={(id) => { setOpening(false); if (id) navigate(`/savings/accounts/${id}`); }} />}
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
/** System-written history reasons are stored as SYS:<CODE> (older rows hold the English text); user-entered reasons show as typed. */
const LEGACY_REASONS: Record<string, string> = {
  'Application submitted': 'APPLICATION_SUBMITTED', 'Admission approved': 'ADMISSION_APPROVED', 'Application rejected': 'APPLICATION_REJECTED',
};
function historyReason(t: (k: string) => string, reason: string | null) {
  if (!reason) return null;
  const code = reason.startsWith('SYS:') ? reason.slice(4) : LEGACY_REASONS[reason];
  return code ? t(`members:systemReasons.${code}`) : reason;
}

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
          {can('rd.collect|savings.deposit|loans.repay') && m.status === 'ACTIVE' && <Link to={`/counter?memberId=${m.id}`}><Button>{t('counter:collectPayment')}</Button></Link>}
          {can('members.update') && !['CLOSED', 'REJECTED', 'DECEASED'].includes(m.status) && <Button variant="secondary" onClick={() => setModal('edit')}>{t('common:edit')}</Button>}
          {can('members.status.change') && ['ACTIVE', 'SUSPENDED'].includes(m.status) && <Button variant="secondary" onClick={() => setModal('status')}>{t('members:statusChange')}</Button>}
          {m.memberNo && (
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <Select aria-label={t('members:pdfLanguage')} className="w-auto min-w-0 py-1.5" value={pdfLang} onChange={(e) => setPdfLang(e.target.value)}>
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
      <Tabs value={tab} onChange={setTab} tabs={(['profile', 'kyc', 'nominees', 'shares', 'savings', 'rd', 'fd', 'loans', 'ledger', 'history'] as Tab[])
        .filter((k) => (k !== 'savings' || can('savings.view')) && (k !== 'rd' || can('rd.view')) && (k !== 'fd' || can('fd.view')) && (k !== 'loans' || can('loans.view')))
        .map((k) => ({ key: k, label: t(`members:tabs.${k}`) }))} />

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
      {tab === 'savings' && <SavingsTab m={m} />}
      {tab === 'rd' && <RdTab m={m} />}
      {tab === 'fd' && <FdTab m={m} />}
      {tab === 'loans' && <LoansTab m={m} />}
      {tab === 'ledger' && <LedgerTab m={m} openPdf={(d, e) => void openPdf(d, e)} />}
      {tab === 'history' && (
        <Card title={t('members:statusHistory')}>
          <DataTable rows={m.statusHistory} rowKey={(h: any) => h.id} columns={[
            { key: 'd', header: t('members:effectiveDate'), render: (h: any) => fmt.date(h.effectiveDate) },
            { key: 'f', header: t('members:fromStatus'), render: (h: any) => (h.fromStatus ? t(`members:statuses.${h.fromStatus}`) : '—') },
            { key: 't', header: t('members:toStatus'), render: (h: any) => t(`members:statuses.${h.toStatus}`) },
            { key: 'r', header: t('common:reason'), render: (h: any) => historyReason(t, h.reason) },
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
