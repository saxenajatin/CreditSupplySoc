import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import fs from 'node:fs';
import path from 'node:path';
import type { Browser } from 'playwright-core';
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
      this.browser = chromium
        .launch({
          headless: true,
          channel: this.env.PDF_BROWSER_PATH ? undefined : (this.env.PDF_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chromium')),
          executablePath: this.env.PDF_BROWSER_PATH,
          args: ['--no-sandbox', '--disable-dev-shm-usage'],
        })
        .catch((e) => {
          this.browser = null;
          throw e;
        });
    }
    return this.browser;
  }

  async render(html: string, opts: { landscape?: boolean; format?: 'A4' | 'A5'; width?: string; height?: string } = {}): Promise<Buffer> {
    const browser = await this.getBrowser();
    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      const page = await context.newPage();
      // Block every network request: documents are self-contained.
      await page.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()));
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate('document.fonts.ready').catch(() => undefined);
      const pdf = await page.pdf({
        format: opts.width ? undefined : (opts.format ?? 'A4'),
        width: opts.width,
        height: opts.height,
        landscape: opts.landscape,
        printBackground: true,
        margin: opts.width ? { top: '0', bottom: '0', left: '0', right: '0' } : { top: '14mm', bottom: '14mm', left: '12mm', right: '12mm' },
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
