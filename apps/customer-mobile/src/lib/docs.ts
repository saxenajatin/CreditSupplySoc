import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { downloadBytes } from './api';

export type DocLang = 'en' | 'gu' | 'en+gu';

/**
 * Fetch one of the society's PDFs (statement, passbook, receipt…) and open the phone's share sheet, from which the
 * member can view, save or send it. The file goes to the app's cache folder only.
 */
export async function sharePdf(path: string, name: string, query: Record<string, string | null | undefined>, dialogTitle: string) {
  const bytes = await downloadBytes(path, query);
  const file = new File(Paths.cache, `${name.replace(/[^\w-]+/g, '-')}.pdf`);
  file.create({ overwrite: true });
  await file.write(bytes);
  await Sharing.shareAsync(file.uri, { mimeType: 'application/pdf', dialogTitle, UTI: 'com.adobe.pdf' });
}
