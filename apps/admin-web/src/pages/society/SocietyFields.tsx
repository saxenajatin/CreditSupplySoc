import { useFieldArray } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { societyProfileSchema } from '@cssl/shared-validation';
import { fieldError, type AnyForm } from '../../lib/form';
import { Button, Field, Input, Select, Textarea } from '../../components/ui';

/** Form schema: activities are edited as one-per-line text and converted on submit. */
export const societyFormSchema = societyProfileSchema.omit({ authorizedActivities: true }).extend({
  activitiesText: z.string().max(5000).optional().default(''),
});

export function toSocietyPayload(v: Record<string, unknown>) {
  const { activitiesText, ...rest } = v as { activitiesText?: string } & Record<string, unknown>;
  return {
    ...rest,
    authorizedActivities: (activitiesText ?? '').split('\n').map((s) => s.trim()).filter(Boolean),
  };
}

export function societyDefaults(s?: Record<string, unknown> | null) {
  return {
    name: s?.name ?? '', nameGu: s?.nameGu ?? '', shortName: s?.shortName ?? '', registrationNo: s?.registrationNo ?? '',
    registrationDate: s?.registrationDate ?? '', societyType: s?.societyType ?? '', registeredAddress: s?.registeredAddress ?? '',
    registeredAddressGu: s?.registeredAddressGu ?? '', state: s?.state ?? 'Gujarat', district: s?.district ?? '',
    areaOfOperation: s?.areaOfOperation ?? '', activitiesText: ((s?.authorizedActivities as string[]) ?? []).join('\n'),
    pan: s?.pan ?? '', tan: s?.tan ?? '', gstin: s?.gstin ?? '', otherRegistrations: s?.otherRegistrations ?? [],
    phone: s?.phone ?? '', email: s?.email ?? '', website: s?.website ?? '', fyStartMonth: s?.fyStartMonth ?? 4,
    timezone: s?.timezone ?? 'Asia/Kolkata', dateFormat: s?.dateFormat ?? 'DD/MM/YYYY',
  };
}

export function SocietyFields({ form, prefix = '', disabled }: { form: AnyForm; prefix?: string; disabled?: boolean }) {
  const { t } = useTranslation();
  const p = (k: string) => `${prefix}${k}`;
  const reg = (k: string) => form.register(p(k));
  const err = (k: string) => fieldError(form, p(k));
  const others = useFieldArray({ control: form.control, name: p('otherRegistrations') });
  return (
    <fieldset disabled={disabled} className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <Field label={t('common:name')} required error={err('name')}><Input {...reg('name')} /></Field>
      <Field label={t('common:nameGu')} error={err('nameGu')}><Input lang="gu" {...reg('nameGu')} /></Field>
      <Field label={t('settings:shortName')} error={err('shortName')}><Input {...reg('shortName')} /></Field>
      <Field label={t('settings:societyType')} required error={err('societyType')}><Input {...reg('societyType')} /></Field>
      <Field label={t('settings:registrationNo')} required error={err('registrationNo')}><Input {...reg('registrationNo')} /></Field>
      <Field label={t('settings:registrationDate')} required error={err('registrationDate')}><Input type="date" {...reg('registrationDate')} /></Field>
      <Field label={t('settings:registeredAddress')} required error={err('registeredAddress')} className="md:col-span-2"><Textarea {...reg('registeredAddress')} /></Field>
      <Field label={t('common:addressGu')} error={err('registeredAddressGu')} className="md:col-span-2"><Textarea lang="gu" {...reg('registeredAddressGu')} /></Field>
      <Field label={t('settings:state')} required error={err('state')}><Input {...reg('state')} /></Field>
      <Field label={t('settings:district')} required error={err('district')}><Input {...reg('district')} /></Field>
      <Field label={t('settings:areaOfOperation')} error={err('areaOfOperation')} className="md:col-span-2"><Textarea {...reg('areaOfOperation')} /></Field>
      <Field label={t('settings:authorizedActivities')} hint={t('settings:authorizedActivitiesHint')} className="md:col-span-2"><Textarea rows={4} {...reg('activitiesText')} /></Field>
      <Field label={t('settings:pan')} error={err('pan')}><Input className="uppercase" maxLength={10} {...reg('pan')} /></Field>
      <Field label={t('settings:tan')} error={err('tan')}><Input className="uppercase" maxLength={10} {...reg('tan')} /></Field>
      <Field label={t('settings:gstin')} error={err('gstin')}><Input className="uppercase" maxLength={15} {...reg('gstin')} /></Field>
      <Field label={t('common:mobile')} error={err('phone')}><Input inputMode="numeric" {...reg('phone')} /></Field>
      <Field label={t('common:email')} error={err('email')}><Input type="email" {...reg('email')} /></Field>
      <Field label={t('settings:website')} error={err('website')}><Input {...reg('website')} /></Field>
      <Field label={t('settings:fyStartMonth')} error={err('fyStartMonth')}>
        <Select {...form.register(p('fyStartMonth'), { valueAsNumber: true })}>
          {Array.from({ length: 12 }, (_, i) => <option key={i + 1} value={i + 1}>{t(`settings:months.${i + 1}`)}</option>)}
        </Select>
      </Field>
      <Field label={t('settings:dateFormat')} error={err('dateFormat')}>
        <Select {...reg('dateFormat')}>
          {['DD/MM/YYYY', 'DD-MM-YYYY', 'YYYY-MM-DD', 'DD MMM YYYY'].map((f) => <option key={f} value={f}>{f}</option>)}
        </Select>
      </Field>
      <Field label={t('settings:timezone')} error={err('timezone')}><Input {...reg('timezone')} /></Field>
      <div className="md:col-span-2">
        <div className="mb-2 text-sm font-medium text-slate-700">{t('settings:otherRegistrations')}</div>
        <div className="space-y-2">
          {others.fields.map((f, i) => (
            <div key={f.id} className="flex gap-2">
              <Input placeholder={t('common:name')} {...form.register(p(`otherRegistrations.${i}.name`))} />
              <Input placeholder={t('settings:registrationNo')} {...form.register(p(`otherRegistrations.${i}.number`))} />
              <Button type="button" variant="ghost" onClick={() => others.remove(i)}>{t('common:remove')}</Button>
            </div>
          ))}
          <Button type="button" variant="secondary" onClick={() => others.append({ name: '', number: '' })}>{t('common:add')}</Button>
        </div>
      </div>
    </fieldset>
  );
}
