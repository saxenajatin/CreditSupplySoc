import { File, Paths } from 'expo-file-system';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import type { ReceiptPaper } from '@cssl/shared-validation';
import { downloadBytes } from './api';
import { KEYS, secureGet, secureSet } from './secure';

export type ReceiptLang = 'en' | 'gu' | 'en+gu';
export type { ReceiptPaper };

/** Choices offered in Settings, in display order (the server accepts the same values). */
export const RECEIPT_PAPER_CHOICES: readonly ReceiptPaper[] = ['58mm', '80mm', 'a5'];

/** Paper used for printing; a 58 mm Bluetooth thermal printer is the usual field printer, so it is the default. */
export async function getReceiptPaper(): Promise<ReceiptPaper> {
  const saved = await secureGet(KEYS.receiptPaper);
  return RECEIPT_PAPER_CHOICES.find((p) => p === saved) ?? '58mm';
}

export async function setReceiptPaper(paper: ReceiptPaper): Promise<void> {
  await secureSet(KEYS.receiptPaper, paper);
}

/**
 * The receipt is the server's PDF (receipt number, QR code for public verification, member signature), so it is
 * only available once the server has posted the collection. The file goes to the app's cache folder.
 */
async function receiptFile(collectionId: string, receiptNo: string, lang: ReceiptLang, paper: ReceiptPaper): Promise<File> {
  const bytes = await downloadBytes(`/agents/me/collections/${collectionId}/receipt`, { lang, paper });
  const file = new File(Paths.cache, `receipt-${receiptNo.replace(/[^\w-]+/g, '-')}-${lang.replace('+', '-')}-${paper}.pdf`);
  file.create({ overwrite: true });
  await file.write(bytes);
  return file;
}

/** Share by WhatsApp, e-mail, Bluetooth etc. (the phone's share sheet). Shared receipts are A5 pages, easy to read on a phone. */
export async function shareReceipt(collectionId: string, receiptNo: string, lang: ReceiptLang, dialogTitle: string) {
  const file = await receiptFile(collectionId, receiptNo, lang, 'a5');
  await Sharing.shareAsync(file.uri, { mimeType: 'application/pdf', dialogTitle, UTI: 'com.adobe.pdf' });
}

/**
 * Print through the Android print service on the paper chosen in Settings. A Bluetooth thermal printer appears there
 * once its print-service app is installed; the receipt is a PDF, so Gujarati prints as graphics on any printer.
 */
export async function printReceipt(collectionId: string, receiptNo: string, lang: ReceiptLang) {
  const file = await receiptFile(collectionId, receiptNo, lang, await getReceiptPaper());
  await Print.printAsync({ uri: file.uri });
}
