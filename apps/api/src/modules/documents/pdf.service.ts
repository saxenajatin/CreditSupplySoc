import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import fs from 'node:fs';
import path from 'node:path';
import type { Browser, LaunchOptions } from 'playwright-core';
import { ENV, Env } from '../../config/env';

function fontFace(family: string, pkg: string, file: string, weight: number) {
  const dir = path.dirname(require.resolve(`${pkg}/package.json`));
  const data = fs.readFileSync(path.join(dir, 'files', file)).toString('base64');
  return `@font-face{font-family:'${family}';font-weight:${weight};font-style:normal;src:url(data:font/woff2;base64,${data}) format('woff2');}`;
}

/**
 * HTML → PDF through headless Chromium (rules §10): Chromium's HarfBuzz shaping renders Gujarati
 * conjuncts correctly, which PDF libraries without complex-script shaping do not.
 * Fonts (Noto Sans / Noto Sans Gujarati / Noto Serif Gujarati) are embedded as data URIs so output is
 * identical on every server.
 */
@Injectable()
export class PdfService implements OnModuleDestroy {
  private readonly logger = new Logger('PDF');
  private browser: Promise<Browser> | null = null;
  private fontsCss: string | null = null;

  constructor(@Inject(ENV) private readonly env: Env) {}

  fonts(): string {
    if (!this.fontsCss) {
      this.fontsCss = [
        fontFace('Noto Sans', '@fontsource/noto-sans', 'noto-sans-latin-400-normal.woff2', 400),
        fontFace('Noto Sans', '@fontsource/noto-sans', 'noto-sans-latin-700-normal.woff2', 700),
        fontFace('Noto Sans Gujarati', '@fontsource/noto-sans-gujarati', 'noto-sans-gujarati-gujarati-400-normal.woff2', 400),
        fontFace('Noto Sans Gujarati', '@fontsource/noto-sans-gujarati', 'noto-sans-gujarati-gujarati-700-normal.woff2', 700),
        fontFace('Noto Serif Gujarati', '@fontsource/noto-serif-gujarati', 'noto-serif-gujarati-gujarati-400-normal.woff2', 400),
        fontFace('Noto Serif Gujarati', '@fontsource/noto-serif-gujarati', 'noto-serif-gujarati-gujarati-700-normal.woff2', 700),
      ].join('\n');
    }
    return this.fontsCss;
  }

  private async getBrowser(): Promise<Browser> {
    if (!this.browser) {
      const { chromium } = await import('playwright-core');
      this.browser = this.launchOptions()
        .then((opts) => chromium.launch(opts))
        .catch((e) => {
          this.browser = null;
          throw e;
        });
    }
    return this.browser;
  }

  /**
   * Serverless hosts (Vercel, AWS Lambda) have no system browser: use the Lambda-ready Chromium build that ships in
   * @sparticuz/chromium. Elsewhere use PDF_BROWSER_PATH, or a browser channel (Edge on Windows, Chromium on Linux).
   */
  private async launchOptions(): Promise<LaunchOptions> {
    if (!this.env.PDF_BROWSER_PATH && (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME)) {
      // ESM-only package: a real import() (TypeScript compiles a plain import() to require() in CommonJS).
      // Not traced by the bundler, so vercel.json includes the package files explicitly.
      const importEsm = new Function('m', 'return import(m)') as (m: string) => Promise<typeof import('@sparticuz/chromium')>;
      const sparticuz = (await importEsm('@sparticuz/chromium')).default;
      return { headless: true, executablePath: await sparticuz.executablePath(), args: sparticuz.args };
    }
    return {
      headless: true,
      channel: this.env.PDF_BROWSER_PATH ? undefined : (this.env.PDF_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chromium')),
      executablePath: this.env.PDF_BROWSER_PATH,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    };
  }

  /**
   * `rollWidthMm` renders one page as tall as the content on a paper roll of that width (thermal receipt
   * printers); `width`/`height` give a fixed page size; otherwise `format`.
   */
  async render(
    html: string,
    opts: { landscape?: boolean; format?: 'A4' | 'A5'; width?: string; height?: string; rollWidthMm?: number; pageNumbers?: boolean } = {},
  ): Promise<Buffer> {
    const browser = await this.getBrowser();
    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      const page = await context.newPage();
      // Block every network request: documents are self-contained.
      await page.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()));
      let width = opts.width;
      let height = opts.height;
      if (opts.rollWidthMm) {
        // Lay the page out at the roll width, then cut the page at the content's height.
        await page.setViewportSize({ width: Math.round((opts.rollWidthMm * 96) / 25.4), height: 600 });
        await page.emulateMedia({ media: 'print' });
      }
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate('document.fonts.ready').catch(() => undefined);
      if (opts.rollWidthMm) {
        const box = await page.locator('body').boundingBox();
        const contentMm = Math.ceil((((box?.y ?? 0) + (box?.height ?? 0)) * 25.4) / 96);
        width = `${opts.rollWidthMm}mm`;
        // +2 mm so rounding never spills a sliver onto a second page.
        height = `${Math.max(contentMm + 2, 40)}mm`;
      }
      const pdf = await page.pdf({
        format: width ? undefined : (opts.format ?? 'A4'),
        width,
        height,
        landscape: opts.landscape,
        printBackground: true,
        // "n / total" at the foot of each page: digits only, so it needs no language.
        displayHeaderFooter: !!opts.pageNumbers && !width,
        headerTemplate: '<span></span>',
        footerTemplate: '<div style="width:100%;font-size:8px;color:#666;text-align:center"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
        margin: width ? { top: '0', bottom: '0', left: '0', right: '0' } : { top: '14mm', bottom: '14mm', left: '12mm', right: '12mm' },
      });
      return Buffer.from(pdf);
    } finally {
      await context.close();
    }
  }

  async onModuleDestroy() {
    if (this.browser) {
      try {
        await (await this.browser).close();
      } catch (e) {
        this.logger.warn(`Browser close failed: ${(e as Error).message}`);
      }
    }
  }
}
