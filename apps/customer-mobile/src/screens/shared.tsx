import { useCallback, useMemo, useState } from 'react';
import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Badge, Banner, Button, Segmented } from '../components/ui';
import { sharePdf } from '../lib/docs';
import { useErrorText } from '../lib/errors';
import { useFmt } from '../lib/format';
import { PERIODS, accountTone, localToday, periodRange, type Period } from '../lib/logic';

/** Busy / error state around one async action; the error is already translated. */
export function useSubmit() {
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, [errorText]);
  return { busy, error, setError, run };
}

export function confirm(title: string, message: string, ok: string, cancel: string, onOk: () => void) {
  Alert.alert(title, message, [{ text: cancel, style: 'cancel' }, { text: ok, style: 'destructive', onPress: onOk }]);
}

/** Statement period chooser (this month, 3 / 6 months, financial year to date). */
export function usePeriod(initial: Period = '3m') {
  const { t } = useTranslation();
  const [period, setPeriod] = useState<Period>(initial);
  const range = useMemo(() => periodRange(period, localToday()), [period]);
  const picker = (
    <Segmented<Period> value={period} onChange={setPeriod} options={PERIODS.map((p) => ({ key: p, label: t(`customer:periods.${p}`) }))} />
  );
  return { period, range, picker };
}

/** Download one of the society's PDFs in the app's language and open the share sheet. */
export function PdfButton({ path, name, query, title }: { path: string; name: string; query?: Record<string, string | null | undefined>; title?: string }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const { busy, error, run } = useSubmit();
  return (
    <>
      {error && <Banner tone="red">{error}</Banner>}
      <Button variant="secondary" title={title ?? t('customer:common.downloadPdf')} loading={busy}
        onPress={() => void run(() => sharePdf(path, name, { ...query, lang: fmt.lang }, t('customer:common.shareTitle')))} />
    </>
  );
}

export function StatusBadge({ ns, status }: { ns: 'savings' | 'rd' | 'fd' | 'loans'; status: string }) {
  const { t } = useTranslation();
  return <Badge tone={accountTone(status)} label={t(`${ns}:statuses.${status}`)} />;
}
