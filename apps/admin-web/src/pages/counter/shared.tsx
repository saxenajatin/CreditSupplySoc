import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useNotifyError } from '../../lib/hooks';
import { Button, Field, Modal, Select } from '../../components/ui';

export type CounterAccountType = 'RD' | 'LOAN' | 'SAVINGS';
export type ReceiptPaper = 'a5' | '58mm' | '80mm';
export type ReceiptLang = 'en' | 'gu' | 'en+gu';
export const RECEIPT_PAPERS: ReceiptPaper[] = ['a5', '58mm', '80mm'];
export const RECEIPT_LANGS: ReceiptLang[] = ['en+gu', 'en', 'gu'];

export interface CounterAccount {
  accountType: CounterAccountType; accountId: string; branchId: string; accountNo: string | null; status: string; product: string; productGu: string | null;
  installmentAmount: string | null; canCollect: boolean;
  due: { dueAmount: string; dueCount: number; nextDueDate: string | null; nextDueAmount: string | null } | null;
}

export interface CounterAccounts {
  today: string;
  member: { id: string; memberNo: string; fullName: string; fullNameGu: string | null; status: string; branchId: string };
  accounts: CounterAccount[];
}

interface MemberRef { id: string; memberNo: string; fullName: string; fullNameGu: string | null; mobile?: string | null }

export interface CounterReceiptRow {
  id: string; receiptNo: string; branchId: string; memberId: string; valueDate: string; paymentMode: 'CASH' | 'BANK_TRANSFER' | 'CHEQUE' | 'UPI';
  paymentRef: string | null; totalAmount: string; lineCount: number; remarks: string | null; postedAt: string; createdByName: string | null; member: MemberRef;
}

export interface CounterReceiptDetail extends CounterReceiptRow {
  branch: { code: string; name: string; nameGu: string | null };
  bankAccount: { id: string; bankName: string; accountNo: string } | null;
  lines: {
    id: string; lineNo: number; accountType: CounterAccountType; accountId: string; amount: string; lateFee: string; total: string; voucherNo: string | null;
    account: { accountNo: string | null; product: string; productGu: string | null } | null;
  }[];
}

/** Paper and language pickers plus a button that opens the receipt PDF in a preview dialog. */
export function ReceiptPdfPicker({ receiptId }: { receiptId: string }) {
  const { t } = useTranslation();
  const notifyError = useNotifyError();
  const [paper, setPaper] = useState<ReceiptPaper>('a5');
  const [lang, setLang] = useState<ReceiptLang>('en+gu');
  const [busy, setBusy] = useState(false);
  const [pdf, setPdf] = useState<string | null>(null);
  useEffect(() => () => { if (pdf) URL.revokeObjectURL(pdf); }, [pdf]);
  const open = async () => {
    setBusy(true);
    try {
      setPdf(await api.blobUrl(`/counter/receipts/${receiptId}/pdf`, { paper, lang }));
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-end gap-3">
      <Field label={t('counter:paper')}>
        <Select value={paper} onChange={(e) => setPaper(e.target.value as ReceiptPaper)}>
          {RECEIPT_PAPERS.map((p) => <option key={p} value={p}>{t(`counter:papers.${p}`)}</option>)}
        </Select>
      </Field>
      <Field label={t('counter:receiptLanguage')}>
        <Select value={lang} onChange={(e) => setLang(e.target.value as ReceiptLang)}>
          {RECEIPT_LANGS.map((l) => <option key={l} value={l}>{t(`counter:languages.${l}`)}</option>)}
        </Select>
      </Field>
      <Button type="button" loading={busy} onClick={() => void open()}>{t('counter:printReceipt')}</Button>
      <Modal open={!!pdf} wide title={t('counter:receipt')} onClose={() => setPdf(null)}>
        {pdf && <iframe title="pdf" src={pdf} className="h-[70vh] w-full" />}
      </Modal>
    </div>
  );
}
