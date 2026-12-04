import { useTranslation } from 'react-i18next';
import { ApiError, NetworkError } from './api';
import { SessionError } from './session';
import { useFmt } from './format';

/** Error parameters that are amounts (shown as money). */
const MONEY_PARAMS = new Set(['available', 'minBalance', 'min', 'max', 'limit']);

/** Translate any error the app meets into the current language. Never shows raw codes or English inside Gujarati. */
export function useErrorText() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const params = (p?: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(p ?? {}).map(([k, v]) => [k, MONEY_PARAMS.has(k) && typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? fmt.money(v) : v]));
  return (err: unknown): string => {
    if (err instanceof NetworkError) return t('customer:common.noConnection');
    if (err instanceof SessionError) return t(`customer:session.errors.${err.code}`, err.params as Record<string, string>);
    if (err instanceof ApiError) {
      // The OTP service is not set up on the server yet: say so plainly instead of a generic failure.
      if (err.params?.reason === 'OTP_PROVIDER_NOT_CONFIGURED') return t('customer:session.errors.OTP_UNAVAILABLE');
      if (err.code === 'VALIDATION_FAILED' && err.details?.length) {
        return [...new Set(err.details.map((d) => t(d.code.includes(':') ? d.code : `validation:${d.code}`)))].join('\n');
      }
      const text = t(`errors:${err.code}`, { ...params(err.params), defaultValue: t('errors:INTERNAL') });
      return err.status >= 500 && err.traceId ? `${text} (${t('common:traceId', { traceId: err.traceId })})` : text;
    }
    return t('errors:INTERNAL');
  };
}
