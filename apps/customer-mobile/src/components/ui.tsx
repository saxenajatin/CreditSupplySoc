import { forwardRef, type ComponentRef, type ReactNode } from 'react';
import {
  ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text as RNText, TextInput, View,
  type StyleProp, type TextInputProps, type TextProps, type TextStyle, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export const colors = {
  brand: '#1e3a5f',
  brandLight: '#e8eef6',
  text: '#0f172a',
  muted: '#64748b',
  border: '#cbd5e1',
  bg: '#f1f5f9',
  card: '#ffffff',
  green: '#15803d',
  greenBg: '#dcfce7',
  amber: '#b45309',
  amberBg: '#fef3c7',
  red: '#b91c1c',
  redBg: '#fee2e2',
};

/** Noto Sans Gujarati covers Gujarati and Latin, so one family serves both languages (rules §11). */
export const fonts = { regular: 'NotoSansGujarati_400Regular', semibold: 'NotoSansGujarati_600SemiBold', bold: 'NotoSansGujarati_700Bold' };

export function Text({ style, weight = 'regular', muted, ...rest }: TextProps & { weight?: keyof typeof fonts; muted?: boolean }) {
  return <RNText {...rest} style={[{ fontFamily: fonts[weight], color: muted ? colors.muted : colors.text, fontSize: 15 }, style]} />;
}

export function Title({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text weight="bold" style={[{ fontSize: 20, marginBottom: 8 }, style]}>{children}</Text>;
}

export function Screen({ children, scroll = true, refreshing, onRefresh, padded = true }: {
  children: ReactNode; scroll?: boolean; refreshing?: boolean; onRefresh?: () => void; padded?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const style = [{ padding: padded ? 16 : 0, paddingBottom: (padded ? 16 : 0) + insets.bottom }];
  if (!scroll) return <View style={[{ flex: 1, backgroundColor: colors.bg }, ...style]}>{children}</View>;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={style} keyboardShouldPersistTaps="handled"
      refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} /> : undefined}>
      {children}
    </ScrollView>
  );
}

export function Card({ children, style, title, right }: { children: ReactNode; style?: StyleProp<ViewStyle>; title?: ReactNode; right?: ReactNode }) {
  return (
    <View style={[s.card, style]}>
      {(title || right) && (
        <View style={s.cardHead}>
          {typeof title === 'string' ? <Text weight="semibold" style={{ fontSize: 16, flex: 1 }}>{title}</Text> : <View style={{ flex: 1 }}>{title}</View>}
          {right}
        </View>
      )}
      {children}
    </View>
  );
}

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
export function Button({ title, onPress, variant = 'primary', disabled, loading, style, icon }: {
  title: string; onPress: () => void; variant?: Variant; disabled?: boolean; loading?: boolean; style?: StyleProp<ViewStyle>; icon?: ReactNode;
}) {
  const off = disabled || loading;
  const bg = { primary: colors.brand, secondary: colors.card, danger: colors.red, ghost: 'transparent' }[variant];
  const fg = variant === 'primary' || variant === 'danger' ? '#fff' : colors.brand;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!off, busy: !!loading }} disabled={off} onPress={onPress}
      style={({ pressed }) => [s.btn, { backgroundColor: bg, opacity: off ? 0.5 : pressed ? 0.85 : 1 }, variant === 'secondary' && s.btnOutline, style]}>
      {loading ? <ActivityIndicator color={fg} /> : <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>{icon}<Text weight="semibold" style={{ color: fg, fontSize: 16 }}>{title}</Text></View>}
    </Pressable>
  );
}

export function Field({ label, error, hint, children, required }: { label: string; error?: string | null; hint?: string; children: ReactNode; required?: boolean }) {
  return (
    <View style={{ marginBottom: 12 }}>
      <Text weight="semibold" style={{ marginBottom: 4, fontSize: 14 }}>{label}{required ? ' *' : ''}</Text>
      {children}
      {error ? <Text style={{ color: colors.red, fontSize: 13, marginTop: 2 }}>{error}</Text> : hint ? <Text muted style={{ fontSize: 13, marginTop: 2 }}>{hint}</Text> : null}
    </View>
  );
}

export type InputRef = ComponentRef<typeof TextInput>;
export const Input = forwardRef<InputRef, TextInputProps & { invalid?: boolean }>(function Input({ style, invalid, ...rest }, ref) {
  return <TextInput ref={ref} placeholderTextColor={colors.muted} {...rest} style={[s.input, invalid && { borderColor: colors.red }, style]} />;
});

type Tone = 'green' | 'amber' | 'red' | 'slate' | 'blue';
const tones: Record<Tone, [string, string]> = {
  green: [colors.greenBg, colors.green], amber: [colors.amberBg, colors.amber], red: [colors.redBg, colors.red],
  slate: ['#e2e8f0', '#334155'], blue: [colors.brandLight, colors.brand],
};
export function Badge({ label, tone = 'slate' }: { label: string; tone?: Tone }) {
  const [bg, fg] = tones[tone];
  return <View style={{ backgroundColor: bg, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start' }}><Text weight="semibold" style={{ color: fg, fontSize: 12 }}>{label}</Text></View>;
}

export function Banner({ tone = 'blue', children, action }: { tone?: Tone; children: ReactNode; action?: ReactNode }) {
  const [bg, fg] = tones[tone];
  return (
    <View style={{ backgroundColor: bg, borderRadius: 8, padding: 12, marginBottom: 12, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={{ flex: 1 }}>{typeof children === 'string' ? <Text style={{ color: fg }}>{children}</Text> : children}</View>
      {action}
    </View>
  );
}

export function Segmented<K extends string>({ value, onChange, options }: { value: K; onChange: (k: K) => void; options: { key: K; label: string }[] }) {
  return (
    <View style={s.seg}>
      {options.map((o) => (
        <Pressable key={o.key} accessibilityRole="tab" accessibilityState={{ selected: value === o.key }} onPress={() => onChange(o.key)}
          style={[s.segItem, value === o.key && { backgroundColor: colors.brand }]}>
          <Text weight="semibold" numberOfLines={options.length > 4 ? 2 : 1}
            style={{ color: value === o.key ? '#fff' : colors.brand, fontSize: options.length > 4 ? 12 : 14, textAlign: 'center' }}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function Row({ label, value, bold }: { label: string; value: ReactNode; bold?: boolean }) {
  return (
    <View style={s.row}>
      <Text muted style={{ flex: 1, fontSize: 14 }}>{label}</Text>
      {typeof value === 'string' || typeof value === 'number' ? <Text weight={bold ? 'bold' : 'semibold'} style={{ textAlign: 'right' }}>{value}</Text> : value}
    </View>
  );
}

export function ListItem({ title, subtitle, right, onPress, footer }: { title: ReactNode; subtitle?: ReactNode; right?: ReactNode; onPress?: () => void; footer?: ReactNode }) {
  const body = (
    <View style={s.item}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1 }}>
          {typeof title === 'string' ? <Text weight="semibold">{title}</Text> : title}
          {typeof subtitle === 'string' ? <Text muted style={{ fontSize: 13 }}>{subtitle}</Text> : subtitle}
        </View>
        {right}
      </View>
      {footer}
    </View>
  );
  return onPress ? <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>{body}</Pressable> : body;
}

export function Empty({ text }: { text: string }) {
  return <View style={{ padding: 24, alignItems: 'center' }}><Text muted style={{ textAlign: 'center' }}>{text}</Text></View>;
}

export function Loading() {
  return <View style={{ padding: 32, alignItems: 'center' }}><ActivityIndicator color={colors.brand} size="large" /></View>;
}


export const s = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: 10, padding: 14, marginBottom: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  cardHead: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, gap: 8 },
  btn: { minHeight: 48, borderRadius: 8, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  btnOutline: { borderWidth: 1, borderColor: colors.brand },
  input: { minHeight: 48, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 12, fontSize: 16, backgroundColor: '#fff', color: colors.text, fontFamily: fonts.regular },
  seg: { flexDirection: 'row', borderWidth: 1, borderColor: colors.brand, borderRadius: 8, overflow: 'hidden', marginBottom: 12 },
  segItem: { flex: 1, paddingVertical: 10, paddingHorizontal: 2, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, gap: 8 },
  item: { backgroundColor: colors.card, padding: 14, borderBottomWidth: 1, borderBottomColor: colors.border },
});

/** Heading above a group of cards or list rows. */
export function SectionTitle({ children }: { children: ReactNode }) {
  return <Text weight="bold" style={{ fontSize: 13, color: colors.muted, textTransform: 'uppercase', marginTop: 8, marginBottom: 6, marginHorizontal: 2 }}>{children}</Text>;
}

/** A failed load with a retry button (pull to refresh also retries). */
export function ErrorView({ message, retry, retryLabel }: { message: string; retry: () => void; retryLabel: string }) {
  return (
    <View style={{ padding: 16 }}>
      <Banner tone="red">{message}</Banner>
      <Button variant="secondary" title={retryLabel} onPress={retry} />
    </View>
  );
}
