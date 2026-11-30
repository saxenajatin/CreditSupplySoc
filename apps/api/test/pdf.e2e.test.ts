/**
 * Bilingual PDF generation (English, Gujarati, English+Gujarati) through headless Chromium.
 * Set PDF_TEST_OUT to a folder to keep the generated files for visual review.
 */
import fs from 'node:fs';
import path from 'node:path';
import { api, bootstrap, login, memberInput, setRules, staff, TestCtx } from './helpers';

let ctx: TestCtx;
let memberId: string;
let maker: ReturnType<typeof api>;

beforeAll(async () => {
  ctx = await bootstrap();
  await setRules(ctx);
  await staff(ctx, 'maker', 'DEPOSIT_OFFICER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  maker = api(ctx, (await login(ctx, 'maker')).accessToken);
  const checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  const created = await maker.post('/members', memberInput(ctx.hoId, ctx.today, { firstName: 'Ramesh', lastName: 'Patel', fullNameGu: 'રમેશભાઈ ક્ષત્રિય પટેલ' }));
  await checker.post(`/approvals/${created.body.approval.approvalId}/decision`, { decision: 'APPROVE' });
  memberId = created.body.id;
});
afterAll(async () => ctx?.close());

const docs = ['id-card', 'certificate', 'statement'] as const;
const langs = ['en', 'gu', 'en+gu'] as const;

describe.each(docs)('%s', (doc) => {
  it.each(langs)('renders a PDF in %s', async (lang) => {
    const res = await maker.get(`/members/${memberId}/pdf/${doc}?lang=${encodeURIComponent(lang)}`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    const body = res.body as Buffer;
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');
    // Gujarati output must embed the Noto Sans Gujarati font.
    if (lang !== 'en') expect(body.toString('latin1')).toMatch(/NotoSansGujarati|Noto Sans Gujarati|NotoSerifGujarati/);
    if (process.env.PDF_TEST_OUT) {
      fs.mkdirSync(process.env.PDF_TEST_OUT, { recursive: true });
      fs.writeFileSync(path.join(process.env.PDF_TEST_OUT, `${doc}-${lang.replace('+', '_')}.pdf`), body);
    }
  });
});
