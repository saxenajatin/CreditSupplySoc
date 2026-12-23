import { useEffect, useState } from 'react';
import { Image, Linking, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { formErrorMap, nomineesReplaceSchema } from '@cssl/shared-validation';
import { Badge, Banner, Button, Card, Empty, ErrorView, Field, Input, ListItem, Loading, Row, Screen, SectionTitle, Text, colors } from '../components/ui';
import { api, authHeaders } from '../lib/api';
import { API_URL } from '../lib/config';
import { useProfile, useSupport, type Nominee, type Profile } from '../lib/data';
import { useErrorText } from '../lib/errors';
import { useFmt } from '../lib/format';
import { SessionError } from '../lib/session';
import { evenShares, nomineeShareTotal, parseDisplayDate, toDisplayDate } from '../lib/logic';
import type { StackProps } from '../navigation';
import { useSubmit } from './shared';

/** Longest side of the uploaded profile photo, in pixels. */
const PHOTO_MAX_PX = 1024;

function Photo({ fileId, size = 96 }: { fileId: string | null; size?: number }) {
  const box = { width: size, height: size, borderRadius: size / 2, backgroundColor: colors.brandLight };
  if (!fileId) return <View style={box} />;
  // The photo is served only with the member's own session (GET /files/:id checks it is theirs).
  return <Image source={{ uri: `${API_URL}/files/${fileId}`, headers: authHeaders() }} style={box} accessibilityIgnoresInvertColors />;
}

export function ProfileScreen({ navigation }: StackProps<'Profile'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const q = useProfile();
  const photo = useSubmit();
  const m = q.data;

  const pick = (source: 'camera' | 'library') => void photo.run(async () => {
    if (source === 'camera') {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) throw new SessionError('CAMERA_DENIED');
    }
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.7 };
    const r = source === 'camera' ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (r.canceled || !r.assets[0]) return;
    const asset = r.assets[0];
    // A phone camera photo cropped square is ~12 MP and several MB: over the API's 5 MB limit and slow on mobile data.
    // Scale it down to a profile-photo size and re-encode as JPEG (a few hundred KB) before uploading.
    const ctx = ImageManipulator.manipulate(asset.uri);
    if (asset.width > PHOTO_MAX_PX) ctx.resize({ width: PHOTO_MAX_PX });
    const image = await ctx.renderAsync();
    const small = await image.saveAsync({ compress: 0.8, format: SaveFormat.JPEG });
    await api.upload('/customers/me/photo', { uri: small.uri, name: 'photo.jpg', type: 'image/jpeg' });
    await qc.invalidateQueries({ queryKey: ['profile'] });
  });

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      {q.isLoading && <Loading />}
      {q.error && <ErrorView message={errorText(q.error)} retry={() => void q.refetch()} retryLabel={t('customer:common.retry')} />}
      {m && (
        <>
          <View style={{ alignItems: 'center', marginBottom: 12 }}>
            <Photo fileId={m.photoFileId} />
            <Text weight="bold" style={{ fontSize: 20, marginTop: 8, textAlign: 'center' }}>{fmt.local(m.fullName, m.fullNameGu)}</Text>
            <Text muted>{t('customer:profile.memberNo', { no: m.memberNo })}</Text>
          </View>
          {photo.error && <Banner tone="red">{photo.error}</Banner>}
          {m.selfService.photo && (
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
              <Button style={{ flex: 1 }} variant="secondary" title={t('customer:profile.takePhoto')} loading={photo.busy} onPress={() => pick('camera')} />
              <Button style={{ flex: 1 }} variant="secondary" title={t('customer:profile.choosePhoto')} disabled={photo.busy} onPress={() => pick('library')} />
            </View>
          )}

          <Card title={t('customer:profile.personal')}>
            <Row label={t('customer:profile.branch')} value={fmt.local(m.branch.name, m.branch.nameGu)} />
            <Row label={t('customer:profile.memberType')} value={t(`members:memberTypes.${m.memberType}`)} />
            <Row label={t('customer:profile.status')} value={t(`members:statuses.${m.status}`)} />
            {m.admissionDate && <Row label={t('customer:profile.admissionDate')} value={fmt.date(m.admissionDate)} />}
            {m.relativeName && <Row label={m.relativeRelation ? t(`members:relations.${m.relativeRelation}`) : t('customer:profile.relative')} value={m.relativeName} />}
            {m.birthDate && <Row label={t('customer:profile.birthDate')} value={fmt.date(m.birthDate)} />}
            {m.gender && <Row label={t('customer:profile.gender')} value={t(`members:genders.${m.gender}`)} />}
            {m.occupation && <Row label={t('customer:profile.occupation')} value={m.occupation} />}
          </Card>
          <Card title={t('customer:profile.contact')}>
            <Row label={t('customer:profile.mobile')} value={m.mobile} />
            {m.alternateMobile && <Row label={t('customer:profile.alternateMobile')} value={m.alternateMobile} />}
            {m.email && <Row label={t('customer:profile.email')} value={m.email} />}
            {m.addresses.map((a) => (
              <View key={a.addressType} style={{ marginTop: 6 }}>
                <Text muted style={{ fontSize: 14 }}>{t(`customer:profile.addressTypes.${a.addressType}`)}</Text>
                <Text>{[a.line1, a.line2, a.villageCity, a.taluka, a.district, a.state, a.pincode].filter(Boolean).join(', ')}</Text>
              </View>
            ))}
          </Card>
          <Card title={t('customer:profile.kyc')}>
            <Row label={t('customer:profile.pan')} value={m.panMasked ?? '—'} />
            <Row label={t('customer:profile.aadhaar')} value={m.aadhaarMasked ?? '—'} />
            {m.documents.map((d) => (
              <Row key={d.id} label={`${t(`members:documentTypes.${d.documentType}`)}${d.documentNoMasked ? ` · ${d.documentNoMasked}` : ''}`}
                value={<View style={{ alignItems: 'flex-end' }}>
                  <Badge tone={d.verificationStatus === 'VERIFIED' ? 'green' : d.verificationStatus === 'REJECTED' ? 'red' : 'amber'} label={t(`members:verificationStatuses.${d.verificationStatus}`)} />
                  {d.expiryDate && <Text muted style={{ fontSize: 12 }}>{t('customer:profile.expires', { date: fmt.date(d.expiryDate) })}</Text>}
                </View>} />
            ))}
          </Card>
          <Card title={t('customer:nominees.title')} right={m.selfService.nominees ? <Button variant="ghost" title={t('customer:common.edit')} onPress={() => navigation.navigate('Nominees')} /> : undefined}>
            {!m.nominees.length && <Text muted>{t('customer:nominees.none')}</Text>}
            {m.nominees.map((n, i) => (
              <Row key={i} label={`${fmt.local(n.name, n.nameGu)} · ${n.relationship}`} value={`${fmt.num(n.sharePercent, 2)}%`} />
            ))}
          </Card>
          <Banner tone="blue">{t('customer:profile.changesAtSociety')}</Banner>
        </>
      )}
    </Screen>
  );
}

interface NomineeDraft { name: string; nameGu: string; relationship: string; birthDate: string; sharePercent: string; mobile: string; address: string; guardianName: string; guardianRelation: string }
const blank = (): NomineeDraft => ({ name: '', nameGu: '', relationship: '', birthDate: '', sharePercent: '', mobile: '', address: '', guardianName: '', guardianRelation: '' });
const toDraft = (n: Nominee): NomineeDraft => ({
  name: n.name, nameGu: n.nameGu ?? '', relationship: n.relationship, birthDate: toDisplayDate(n.birthDate), sharePercent: n.sharePercent,
  mobile: n.mobile ?? '', address: n.address ?? '', guardianName: n.guardianName ?? '', guardianRelation: n.guardianRelation ?? '',
});

/** The member updates their own nominees (no staff approval, when the society allows it). Shares must total 100%. */
export function NomineesScreen({ navigation }: StackProps<'Nominees'>) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useProfile();
  const [rows, setRows] = useState<NomineeDraft[] | null>(null);
  const { busy, error, setError, run } = useSubmit();
  useEffect(() => {
    if (q.data && rows === null) setRows(q.data.nominees.length ? q.data.nominees.map(toDraft) : [blank()]);
  }, [q.data, rows]);
  if (q.isLoading || !rows) return <Loading />;
  const profile = q.data as Profile;
  if (!profile.selfService.nominees) return <Screen><Banner tone="amber">{t('customer:nominees.disabled')}</Banner></Screen>;

  const set = (i: number, k: keyof NomineeDraft, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const total = nomineeShareTotal(rows.map((r) => r.sharePercent));
  const save = () => {
    const dates = rows.map((r) => (r.birthDate.trim() ? parseDisplayDate(r.birthDate) : null));
    if (rows.some((r, i) => r.birthDate.trim() && !dates[i])) return setError(t('validation:date'));
    const parsed = nomineesReplaceSchema.safeParse({
      nominees: rows.map((r, i) => ({
        name: r.name.trim(), nameGu: r.nameGu.trim() || null, relationship: r.relationship.trim(), birthDate: dates[i], sharePercent: r.sharePercent.trim(),
        mobile: r.mobile.trim() || null, address: r.address.trim() || null, guardianName: r.guardianName.trim() || null, guardianRelation: r.guardianRelation.trim() || null,
      })),
    }, { errorMap: formErrorMap });
    if (!parsed.success) return setError([...new Set(parsed.error.issues.map((x) => t(x.message.includes(':') ? x.message : `validation:${x.message}`)))].join('\n'));
    if (parsed.data.nominees.length && !total.ok) return setError(t('customer:nominees.totalMustBe100', { total: total.total }));
    void run(async () => {
      await api.put('/customers/me/nominees', parsed.data);
      await qc.invalidateQueries({ queryKey: ['profile'] });
      navigation.goBack();
    });
  };
  return (
    <Screen>
      <Text muted style={{ marginBottom: 8 }}>{t('customer:nominees.hint')}</Text>
      {rows.map((r, i) => (
        <Card key={i} title={t('customer:nominees.nominee', { no: i + 1 })}
          right={<Button variant="ghost" title={t('customer:common.remove')} onPress={() => setRows(rows.filter((_, j) => j !== i))} />}>
          <Field label={t('customer:nominees.name')} required><Input value={r.name} onChangeText={(v) => set(i, 'name', v)} maxLength={150} /></Field>
          <Field label={t('customer:nominees.nameGu')}><Input value={r.nameGu} onChangeText={(v) => set(i, 'nameGu', v)} maxLength={150} /></Field>
          <Field label={t('customer:nominees.relationship')} required><Input value={r.relationship} onChangeText={(v) => set(i, 'relationship', v)} maxLength={40} /></Field>
          <Field label={t('customer:nominees.share')} required>
            <Input value={r.sharePercent} onChangeText={(v) => set(i, 'sharePercent', v.replace(/[^\d.]/g, ''))} keyboardType="decimal-pad" maxLength={6} />
          </Field>
          <Field label={t('customer:nominees.birthDate')} hint={t('customer:nominees.dateHint')}>
            <Input value={r.birthDate} onChangeText={(v) => set(i, 'birthDate', v)} keyboardType="numbers-and-punctuation" maxLength={10} placeholder="DD/MM/YYYY" />
          </Field>
          <Field label={t('customer:nominees.mobile')}><Input value={r.mobile} onChangeText={(v) => set(i, 'mobile', v.replace(/\D/g, ''))} keyboardType="phone-pad" maxLength={10} /></Field>
          <Field label={t('customer:nominees.address')}><Input value={r.address} onChangeText={(v) => set(i, 'address', v)} maxLength={500} multiline /></Field>
          <Field label={t('customer:nominees.guardianName')} hint={t('customer:nominees.guardianHint')}><Input value={r.guardianName} onChangeText={(v) => set(i, 'guardianName', v)} maxLength={150} /></Field>
          <Field label={t('customer:nominees.guardianRelation')}><Input value={r.guardianRelation} onChangeText={(v) => set(i, 'guardianRelation', v)} maxLength={40} /></Field>
        </Card>
      ))}
      {rows.length < 5 && <Button variant="secondary" title={t('customer:nominees.add')} onPress={() => setRows([...rows, blank()])} />}
      {rows.length > 1 && (
        <Button variant="ghost" style={{ marginTop: 8 }} title={t('customer:nominees.splitEvenly')}
          onPress={() => { const s = evenShares(rows.length); setRows(rows.map((r, i) => ({ ...r, sharePercent: s[i] }))); }} />
      )}
      <Card style={{ marginTop: 12 }}>
        <Row label={t('customer:nominees.total')} value={<Text weight="bold" style={{ color: total.ok || !rows.length ? colors.green : colors.red }}>{`${total.total}%`}</Text>} />
        {error && <Banner tone="red">{error}</Banner>}
        <Button title={t('customer:common.save')} onPress={save} loading={busy} />
      </Card>
    </Screen>
  );
}

/** Society and branch contacts; calls and e-mails open the phone's own apps. */
export function SupportScreen({ navigation }: StackProps<'Support'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const q = useSupport();
  const open = (url: string) => void Linking.openURL(url).catch(() => undefined);
  const contact = (phone: string | null, email: string | null, website?: string | null) => (
    <>
      {phone && <ListItem title={t('customer:support.call')} subtitle={phone} onPress={() => open(`tel:${phone.replace(/[^\d+]/g, '')}`)} />}
      {email && <ListItem title={t('customer:support.email')} subtitle={email} onPress={() => open(`mailto:${email}`)} />}
      {website && <ListItem title={t('customer:support.website')} subtitle={website} onPress={() => open(/^https?:\/\//.test(website) ? website : `https://${website}`)} />}
    </>
  );
  const s = q.data;
  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      {q.isLoading && <Loading />}
      {q.error && <ErrorView message={errorText(q.error)} retry={() => void q.refetch()} retryLabel={t('customer:common.retry')} />}
      {s && (
        <>
          <SectionTitle>{t('customer:support.branch')}</SectionTitle>
          <Card title={fmt.local(s.branch.name, s.branch.nameGu)}>
            {(s.branch.address || s.branch.addressGu) && <Text style={{ marginBottom: 6 }}>{fmt.local(s.branch.address, s.branch.addressGu)}</Text>}
            {contact(s.branch.phone, s.branch.email)}
            {!s.branch.phone && !s.branch.email && <Empty text={t('customer:support.noContact')} />}
          </Card>
          {s.society && (
            <>
              <SectionTitle>{t('customer:support.society')}</SectionTitle>
              <Card title={fmt.local(s.society.name, s.society.nameGu)}>
                {(s.society.registeredAddress || s.society.registeredAddressGu) && <Text style={{ marginBottom: 6 }}>{fmt.local(s.society.registeredAddress, s.society.registeredAddressGu)}</Text>}
                {contact(s.society.phone, s.society.email, s.society.website)}
              </Card>
            </>
          )}
          <Button title={t('customer:support.raise')} onPress={() => navigation.navigate('NewRequest', { requestType: 'SUPPORT' })} />
          <Button variant="secondary" style={{ marginTop: 8 }} title={t('customer:support.complaint')} onPress={() => navigation.navigate('NewRequest', { requestType: 'COMPLAINT' })} />
        </>
      )}
    </Screen>
  );
}
