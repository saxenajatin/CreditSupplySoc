import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { memberCreateSchema } from '@cssl/shared-validation';
import { api, ApiError, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { addAmounts, multiplyAmount } from '../../lib/money';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Alert, Badge, Button, Card, Checkbox, Field, Input, PageHeader, Select, Spinner, Textarea, useSuccess } from '../../components/ui';
import { AddressFields, NomineeFields, PaymentFields } from './shared';

interface Terms {
  configured: boolean; today: string; shareFaceValue: string; admissionFee: string; membershipFee: string; minSharesOnAdmission: number;
  maxSharesPerMember: number; requireNominee: boolean; requirePan: boolean;
}
interface Duplicate { id: string; memberNo: string | null; applicationNo: string; fullName: string; status: string; matchedOn: string[] }

const emptyAddress = { line1: '', line2: '', villageCity: '', taluka: '', district: '', state: 'Gujarat', pincode: '' };

export function MemberRegisterPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const success = useSuccess();
  const errorText = useErrorText();
  const me = useAuth((s) => s.me);
  const uiBranch = useUi((s) => s.branchId);
  const terms = useQuery({ queryKey: ['admission-terms'], queryFn: () => api.get<Terms>('/members/admission-terms') });
  const [sameAddress, setSameAddress] = useState(true);
  const [duplicates, setDuplicates] = useState<Duplicate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One idempotency key per filled-in form; a retry after a network error never creates two applications.
  const [idemKey, setIdemKey] = useState(newIdempotencyKey);

  const defaultBranch = uiBranch ?? me?.user.homeBranchId ?? me?.branches[0]?.id ?? '';
  const form = useZodForm(memberCreateSchema, {
    branchId: defaultBranch, memberType: 'REGULAR', title: '', firstName: '', middleName: '', lastName: '', fullNameGu: '',
    relativeName: '', relativeRelation: '', gender: '', birthDate: '', maritalStatus: '', occupation: '', monthlyIncome: '',
    mobile: '', alternateMobile: '', email: '', pan: '', aadhaar: '', aadhaarConsent: false, preferredLanguage: 'gu',
    permanentAddress: emptyAddress, correspondenceAddress: null, applicationDate: new Date().toISOString().slice(0, 10),
    nominees: [{ name: '', relationship: '', sharePercent: '100' }], sharesApplied: 1, payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' },
    remarks: '', overrideDuplicate: false, overrideReason: '',
  });

  if (terms.isLoading) return <Spinner />;
  if (!terms.data?.configured) return <div className="space-y-4"><PageHeader title={t('members:newMember')} /><Alert tone="warning">{t('members:rulesMissing')}</Alert></div>;
  const tm = terms.data;
  const shares = Number(form.watch('sharesApplied')) || 0;
  const shareAmount = Number.isInteger(shares) && shares >= 0 ? multiplyAmount(tm.shareFaceValue, shares) : '0.00';
  const total = addAmounts(shareAmount, tm.admissionFee, tm.membershipFee);
  const aadhaar = form.watch('aadhaar');
  const branchId = form.watch('branchId');

  const payload = (v: Record<string, unknown>) => ({ ...v, correspondenceAddress: sameAddress ? null : v.correspondenceAddress });

  const checkDuplicates = async () => {
    const ok = await form.trigger(['firstName', 'lastName', 'birthDate', 'mobile', 'pan', 'branchId']);
    if (!ok) return;
    try {
      setDuplicates(await api.post<Duplicate[]>('/members/duplicate-check', payload(form.getValues())));
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  };

  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const res = await api.post<{ id: string; applicationNo: string; approval: { status: string } }>('/members', payload(v), idemKey);
      success(`${t('members:applicationSubmitted', { no: res.applicationNo })} ${res.approval.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately')}`);
      navigate(`/members/${res.id}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'MEMBER_DUPLICATE') setDuplicates((e.params?.matches as Duplicate[]) ?? []);
      if (!(e instanceof ApiError && e.code === 'NETWORK')) setIdemKey(newIdempotencyKey());
      if (!applyServerErrors(form, e)) setError(errorText(e));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  return (
    <div className="space-y-5">
      <PageHeader title={t('members:newMember')} />
      {error && <Alert tone="error">{error}</Alert>}
      <form onSubmit={onSubmit} className="space-y-5" noValidate>
        <Card title={t('members:sections.personal')}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label={t('nav:branch')} required error={fieldError(form, 'branchId')}>
              <Select {...form.register('branchId')} placeholder={t('common:selectPlaceholder')}>{me?.branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}</Select>
            </Field>
            <Field label={t('members:memberType')}>
              <Select {...form.register('memberType')}>{['REGULAR', 'NOMINAL', 'ASSOCIATE'].map((k) => <option key={k} value={k}>{t(`members:memberTypes.${k}`)}</option>)}</Select>
            </Field>
            <Field label={t('members:applicationDate')} required error={fieldError(form, 'applicationDate')}><Input type="date" max={tm.today} {...form.register('applicationDate')} /></Field>
            <Field label={t('members:title')}><Select {...form.register('title')} placeholder="—">{['Shri', 'Smt', 'Kum', 'Dr'].map((x) => <option key={x} value={x}>{t(`members:titles.${x}`)}</option>)}</Select></Field>
            <Field label={t('members:firstName')} required error={fieldError(form, 'firstName')}><Input {...form.register('firstName')} /></Field>
            <Field label={t('members:middleName')}><Input {...form.register('middleName')} /></Field>
            <Field label={t('members:lastName')} required error={fieldError(form, 'lastName')}><Input {...form.register('lastName')} /></Field>
            <Field label={t('members:fullNameGu')}><Input lang="gu" {...form.register('fullNameGu')} /></Field>
            <Field label={t('members:relativeName')}><Input {...form.register('relativeName')} /></Field>
            <Field label={t('members:relativeRelation')}>
              <Select {...form.register('relativeRelation')} placeholder="—">{['FATHER', 'HUSBAND', 'MOTHER', 'GUARDIAN'].map((k) => <option key={k} value={k}>{t(`members:relations.${k}`)}</option>)}</Select>
            </Field>
            <Field label={t('members:gender')} required error={fieldError(form, 'gender')}>
              <Select {...form.register('gender')} placeholder={t('common:selectPlaceholder')}>{['MALE', 'FEMALE', 'OTHER'].map((k) => <option key={k} value={k}>{t(`members:genders.${k}`)}</option>)}</Select>
            </Field>
            <Field label={t('members:birthDate')} required error={fieldError(form, 'birthDate')}><Input type="date" {...form.register('birthDate')} /></Field>
            <Field label={t('members:maritalStatus')}><Input {...form.register('maritalStatus')} /></Field>
            <Field label={t('members:occupation')}><Input {...form.register('occupation')} /></Field>
            <Field label={t('members:monthlyIncome')} error={fieldError(form, 'monthlyIncome')}><Input inputMode="decimal" {...form.register('monthlyIncome')} /></Field>
            <Field label={t('members:preferredLanguage')}>
              <Select {...form.register('preferredLanguage')}><option value="gu">{t('common:gujarati')}</option><option value="en">{t('common:english')}</option></Select>
            </Field>
          </div>
        </Card>

        <Card title={t('members:sections.contact')}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label={t('common:mobile')} required error={fieldError(form, 'mobile')}><Input inputMode="numeric" maxLength={10} {...form.register('mobile')} /></Field>
            <Field label={t('members:alternateMobile')} error={fieldError(form, 'alternateMobile')}><Input inputMode="numeric" maxLength={10} {...form.register('alternateMobile')} /></Field>
            <Field label={t('common:email')} error={fieldError(form, 'email')}><Input type="email" {...form.register('email')} /></Field>
            <Field label={t('members:pan')} required={tm.requirePan} error={fieldError(form, 'pan')}><Input className="uppercase" maxLength={10} {...form.register('pan')} /></Field>
            <Field label={t('members:aadhaar')} hint={t('members:aadhaarHint')} error={fieldError(form, 'aadhaar')}><Input inputMode="numeric" autoComplete="off" maxLength={14} {...form.register('aadhaar')} /></Field>
            {aadhaar && <Checkbox className="self-end" label={t('members:aadhaarConsent')} {...form.register('aadhaarConsent')} />}
            {fieldError(form, 'aadhaarConsent') && <p className="text-xs text-red-600 sm:col-span-3">{t(fieldError(form, 'aadhaarConsent')!.message!)}</p>}
          </div>
          <div className="mt-3 flex items-center gap-3">
            <Button type="button" variant="secondary" onClick={() => void checkDuplicates()}>{t('members:checkDuplicates')}</Button>
            {duplicates && duplicates.length === 0 && <span className="text-sm text-green-700">{t('members:noDuplicates')}</span>}
          </div>
          {duplicates && duplicates.length > 0 && (
            <div className="mt-3 space-y-2">
              <Alert tone="warning">
                <div className="font-semibold">{t('members:duplicatesFound')}</div>
                <ul className="mt-1 list-disc pl-5">
                  {duplicates.map((d) => (
                    <li key={d.id}>
                      <a className="underline" href={`/members/${d.id}`} target="_blank" rel="noreferrer">{d.memberNo ?? d.applicationNo} · {d.fullName}</a>{' '}
                      <Badge>{t(`members:statuses.${d.status}`)}</Badge> — {t('members:matchedOn')}: {d.matchedOn.map((m) => t(`settings:duplicateCheck.${m}`)).join(', ')}
                    </li>
                  ))}
                </ul>
              </Alert>
              <Checkbox label={t('members:overrideDuplicate')} {...form.register('overrideDuplicate')} />
              {form.watch('overrideDuplicate') && <Field label={t('members:overrideReason')} required><Textarea {...form.register('overrideReason')} /></Field>}
            </div>
          )}
        </Card>

        <Card title={t('members:sections.address')}>
          <h3 className="mb-2 text-sm font-semibold">{t('members:permanentAddress')}</h3>
          <AddressFields form={form} prefix="permanentAddress" />
          <Checkbox className="mt-4" label={t('members:sameAsPermanent')} checked={sameAddress}
            onChange={(e) => { setSameAddress(e.target.checked); if (!e.target.checked) form.setValue('correspondenceAddress', { ...emptyAddress }); }} />
          {!sameAddress && <div className="mt-3"><h3 className="mb-2 text-sm font-semibold">{t('members:correspondenceAddress')}</h3><AddressFields form={form} prefix="correspondenceAddress" /></div>}
        </Card>

        <Card title={t('members:sections.nominees')}>
          {fieldError(form, 'nominees') && <p className="mb-2 text-xs text-red-600">{t(fieldError(form, 'nominees')!.message!)}</p>}
          <NomineeFields form={form} />
        </Card>

        <Card title={t('members:sections.shares')}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label={t('members:sharesApplied')} required error={fieldError(form, 'sharesApplied')} hint={`${tm.minSharesOnAdmission} – ${tm.maxSharesPerMember}`}>
              <Input type="number" min={tm.minSharesOnAdmission} max={tm.maxSharesPerMember} {...form.register('sharesApplied', { valueAsNumber: true })} />
            </Field>
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-2 text-sm sm:max-w-md">
            <dt>{t('members:faceValue')}</dt><dd className="num text-right">{fmt.money(tm.shareFaceValue)}</dd>
            <dt>{t('members:shareAmount')}</dt><dd className="num text-right">{fmt.money(shareAmount)}</dd>
            <dt>{t('settings:admissionFee')}</dt><dd className="num text-right">{fmt.money(tm.admissionFee)}</dd>
            <dt>{t('settings:membershipFee')}</dt><dd className="num text-right">{fmt.money(tm.membershipFee)}</dd>
            <dt className="font-bold">{t('members:totalPayable')}</dt><dd className="num text-right font-bold">{fmt.money(total)}</dd>
          </dl>
          <div className="mt-4"><PaymentFields form={form} prefix="payment" branchId={branchId} /></div>
          <div className="mt-3"><Alert>{t('members:admissionNote')}</Alert></div>
          <Field label={t('common:remarks')} className="mt-3"><Textarea {...form.register('remarks')} /></Field>
        </Card>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => navigate('/members')}>{t('common:cancel')}</Button>
          <Button type="submit" loading={form.formState.isSubmitting}>{t('members:submitApplication')}</Button>
        </div>
      </form>
    </div>
  );
}
