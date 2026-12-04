import { useTranslation } from 'react-i18next';
import { QueueInputError, type QueueError } from '@cssl/agent-sync';
import { ApiError, NetworkError } from './api';
import { SessionError } from './session';
import { useFmt } from './format';

/** Error parameters that are amounts (shown as money). */
const MONEY_PARAMS = new Set(['available', 'minBalance', 'min', 'max', 'limit', 'held', 'book', 'physical']);

/** Translate any error the app meets into the current language. Never shows raw codes or English inside Gujarati. */
export function useErrorText() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const params = (p?: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(p ?? {}).map(([k, v]) => [k, MONEY_PARAMS.has(k) && typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? fmt.money(v) : v]));
  const fromCode = (code: string | undefined, p?: Record<string, unknown>, details?: { field: string; code: string }[]) => {
    if (code === 'VALIDATION_FAILED' && details?.length) return details.map((d) => t(d.code.includes(':') ? d.code : `validation:${d.code}`)).join('\n');
    return t(`errors:${code ?? 'INTERNAL'}`, { ...params(p), defaultValue: t('errors:INTERNAL') });
  };
  return (err: unknown): string => {
    if (err instanceof NetworkError) return t('common.noConnection');
    if (err instanceof SessionError) return t(`session.errors.${err.code}`, err.params as Record<string, string>);
    if (err instanceof QueueInputError) return err.issues.map((i) => t(i.message.includes(':') ? i.message : `validation:${i.message}`)).join('\n');
    if (err instanceof ApiError) {
      const text = fromCode(err.code, err.params, err.details);
      return err.status >= 500 && err.traceId ? `${text} (${t('common:traceId', { traceId: err.traceId })})` : text;
    }
    return t('errors:INTERNAL');
  };
}

/** Why a queued collection is waiting or was refused. */
export function useQueueErrorText() {
  const { t } = useTranslation();
  const errorText = useErrorText();
  return (e: QueueError | null): string | null => {
    if (!e) return null;
    if (e.kind === 'NETWORK') return t('queue.waitingNetwork');
    if (e.kind === 'AUTH') return t('queue.waitingSignIn');
    if (e.kind === 'SERVER') return t('queue.waitingServer');
    return errorText(new ApiError(e.httpStatus ?? 422, e.code ?? 'INTERNAL', e.params, e.details));
  };
}
