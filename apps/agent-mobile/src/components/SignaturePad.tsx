import { useMemo, useRef, useState } from 'react';
import { PanResponder, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { SIGNATURE_BOX } from '@cssl/shared-validation';
import { Button, Text, colors } from './ui';

const MAX_LENGTH = 19_000; // under the server limit of 20 000 characters

/**
 * Member signature captured with a finger. The result is SVG path data with move/line commands and whole
 * numbers only, in a 1000 × 400 box — exactly what the server accepts and draws on the receipt.
 */
export function SignaturePad({ value, onChange }: { value: string | null; onChange: (path: string | null) => void }) {
  const { t } = useTranslation();
  const [size, setSize] = useState({ w: 1, h: 1 });
  const path = useRef<string>(value ?? '');
  const [, redraw] = useState(0);
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const point = (x: number, y: number) => {
    const { w, h } = sizeRef.current;
    const px = Math.max(0, Math.min(SIGNATURE_BOX.width, Math.round((x / w) * SIGNATURE_BOX.width)));
    const py = Math.max(0, Math.min(SIGNATURE_BOX.height, Math.round((y / h) * SIGNATURE_BOX.height)));
    return `${px} ${py}`;
  };

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          if (path.current.length > MAX_LENGTH) return;
          path.current += `${path.current ? ' ' : ''}M ${point(e.nativeEvent.locationX, e.nativeEvent.locationY)}`;
          redraw((n) => n + 1);
        },
        onPanResponderMove: (e) => {
          if (path.current.length > MAX_LENGTH) return;
          path.current += ` L ${point(e.nativeEvent.locationX, e.nativeEvent.locationY)}`;
          redraw((n) => n + 1);
        },
        onPanResponderRelease: () => onChange(path.current.includes('L') ? path.current : null),
      }),
    [],
  );

  const onLayout = (e: LayoutChangeEvent) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });

  return (
    <View>
      <View onLayout={onLayout} {...responder.panHandlers}
        style={{ aspectRatio: SIGNATURE_BOX.width / SIGNATURE_BOX.height, borderWidth: 1, borderColor: colors.border, borderRadius: 8, backgroundColor: '#fff' }}
        accessibilityLabel={t('collect.signatureArea')}>
        <Svg width="100%" height="100%" viewBox={`0 0 ${SIGNATURE_BOX.width} ${SIGNATURE_BOX.height}`}>
          {path.current ? <Path d={path.current} stroke={colors.text} strokeWidth={6} fill="none" strokeLinecap="round" strokeLinejoin="round" /> : null}
        </Svg>
        {!path.current && <Text muted style={{ position: 'absolute', alignSelf: 'center', top: '42%' }} pointerEvents="none">{t('collect.signHere')}</Text>}
      </View>
      <Button variant="ghost" title={t('collect.clearSignature')} disabled={!path.current}
        onPress={() => { path.current = ''; redraw((n) => n + 1); onChange(null); }} />
    </View>
  );
}
