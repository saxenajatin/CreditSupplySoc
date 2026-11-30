import { HttpStatus, Injectable } from '@nestjs/common';
import QRCode from 'qrcode';
import { createTranslator, formatCurrency, formatDate, resources, type DatePattern, type Language } from '@cssl/i18n';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../../common/errors';
import { StorageService } from '../files/storage.service';
import { SocietyClock } from '../society/society-clock.service';
import { PdfService } from './pdf.service';

export type DocLanguage = 'en' | 'gu' | 'en+gu';
const t = createTranslator(resources);

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

interface LedgerRow {
  value_date: Date;
  voucher_no: string;
  narration: string;
  account_name: string;
  account_name_gu: string | null;
  debit: { toFixed(): string };
  credit: { toFixed(): string };
  balance: string;
}

/**
 * Bilingual PDF documents (rules §10). Every label comes from @cssl/i18n; `en+gu` prints both.
 * Gujarati digits follow the society's numeral setting. Stored values are never altered for display.
 */
@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pdf: PdfService,
    private readonly storage: StorageService,
    private readonly clock: SocietyClock,
  ) {}

  private async context(requested?: DocLanguage) {
    const society = await this.prisma.society.findFirst();
    if (!society) throw new AppError('SOCIETY_NOT_CONFIGURED', HttpStatus.CONFLICT);
    const lang = (requested ?? society.document_language) as DocLanguage;
    const langs: Language[] = lang === 'en+gu' ? ['en', 'gu'] : [lang];
    const numerals = society.gujarati_numerals ? ('gujr' as const) : ('latn' as const);
    const pattern = society.date_format as DatePattern;
    const L = (key: string, params: Record<string, string | number> = {}) =>
      langs.map((l) => `<span class="l-${l}">${esc(t(l, key, params))}</span>`).join('<span class="sep"> / </span>');
    const date = (iso: string | Date | null | undefined, l: Language = langs[0]) =>
      iso ? formatDate(typeof iso === 'string' ? iso : iso.toISOString().slice(0, 10), { lang: l, numerals, pattern }) : '';
    const money = (v: string, l: Language = langs[0]) => formatCurrency(v, { lang: l, numerals });
    const logo = society.logo_file_id ? await this.dataUri(society.logo_file_id) : null;
    const societyName = langs.map((l) => (l === 'gu' && society.name_gu ? society.name_gu : society.name));
    return { society, lang, langs, L, date, money, logo, societyName: [...new Set(societyName)] };
  }

  private async dataUri(fileId: string): Promise<string | null> {
    try {
      const f = await this.storage.read(fileId);
      return `data:${f.contentType};base64,${f.buffer.toString('base64')}`;
    } catch {
      return null;
    }
  }

  private shell(body: string, extraCss = '') {
    return `<!doctype html><html><head><meta charset="utf-8"><style>
${this.pdf.fonts()}
*{box-sizing:border-box}
body{font-family:'Noto Sans','Noto Sans Gujarati',sans-serif;font-size:11px;color:#111;margin:0;line-height:1.5}
.l-gu{font-family:'Noto Sans Gujarati','Noto Sans',sans-serif}
.sep{color:#888}
h1,h2,h3{margin:0}
table{width:100%;border-collapse:collapse}
th,td{border:1px solid #bbb;padding:4px 6px;vertical-align:top;text-align:left}
th{background:#f1f3f5;font-weight:700}
.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.muted{color:#555}
.head{display:flex;gap:12px;align-items:center;border-bottom:2px solid #1f3a5f;padding-bottom:8px;margin-bottom:10px}
.head img{height:56px}
.society{font-size:16px;font-weight:700;color:#1f3a5f}
.foot{margin-top:16px;font-size:9px;color:#666}
${extraCss}
</style></head><body>${body}</body></html>`;
  }

  private header(c: Awaited<ReturnType<DocumentsService['context']>>, title: string) {
    return `<div class="head">${c.logo ? `<img src="${c.logo}">` : ''}<div>
      ${c.societyName.map((n) => `<div class="society">${esc(n)}</div>`).join('')}
      <div class="muted">${c.L('documents:registrationNo')}: ${esc(c.society.registration_no)}</div>
      <h2 style="margin-top:4px">${title}</h2></div></div>`;
  }

  async memberDocument(
    doc: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    member: any,
    lang: DocLanguage | undefined,
    opts: { from?: string | null; to?: string | null; ledger?: LedgerRow[] },
  ): Promise<{ buffer: Buffer; filename: string }> {
    if (!member.member_no) throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const c = await this.context(lang);
    const today = await this.clock.today();
    const name = (l: Language) => (l === 'gu' && member.full_name_gu ? member.full_name_gu : member.full_name);
    const addr = member.addresses?.find((a: { address_type: string }) => a.address_type === 'PERMANENT');
    const addressText = addr ? [addr.line1, addr.line2, addr.village_city, addr.taluka, addr.district, addr.state, addr.pincode].filter(Boolean).join(', ') : '';
    const photo = member.photo_file_id ? await this.dataUri(member.photo_file_id) : null;
    const signature = member.signature_file_id ? await this.dataUri(member.signature_file_id) : null;
    const branchName = (l: Language) => (l === 'gu' && member.branch?.name_gu ? member.branch.name_gu : member.branch?.name);

    switch (doc) {
      case 'id-card': {
        const qr = await QRCode.toDataURL(`CSSL-MEMBER:${member.member_no}`, { margin: 0, width: 140 });
        const rows: [string, string][] = [
          ['documents:memberNo', member.member_no],
          ['documents:name', c.langs.map(name).filter((v, i, a) => a.indexOf(v) === i).join(' / ')],
          ['documents:birthDate', c.date(member.birth_date)],
          ['documents:mobile', member.mobile],
          ['documents:admissionDate', c.date(member.admission_date)],
          ['documents:branch', c.langs.map(branchName).filter((v, i, a) => a.indexOf(v) === i).join(' / ')],
        ];
        const html = this.shell(
          `<div class="card">
            <div class="top">${c.logo ? `<img class="logo" src="${c.logo}">` : ''}<div>${c.societyName.map((n) => `<div class="sname">${esc(n)}</div>`).join('')}<div class="title">${c.L('documents:memberIdCard')}</div></div></div>
            <div class="body">
              <div class="photo">${photo ? `<img src="${photo}">` : ''}</div>
              <table class="info">${rows.map(([k, v]) => `<tr><td class="k">${c.L(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
            </div>
            <div class="bottom"><img class="qr" src="${qr}"><div class="sig">${signature ? `<img src="${signature}">` : ''}<div>${c.L('documents:memberSignature')}</div></div><div class="sig"><div style="height:22px"></div><div>${c.L('documents:authorisedSignatory')}</div></div></div>
            <div class="valid">${c.L('documents:validity')}</div>
          </div>`,
          `.card{width:86mm;height:54mm;padding:2.5mm;font-size:6.5px;line-height:1.3;border:0.3mm solid #1f3a5f;border-radius:2mm;overflow:hidden}
           .top{display:flex;gap:2mm;align-items:center;border-bottom:0.3mm solid #1f3a5f;padding-bottom:1mm}.logo{height:8mm}
           .sname{font-weight:700;font-size:7.5px;color:#1f3a5f}.title{font-weight:700}
           .body{display:flex;gap:2mm;margin-top:1.5mm}.photo{width:18mm;height:22mm;border:0.2mm solid #999;flex:none}.photo img{width:100%;height:100%;object-fit:cover}
           .info td{border:none;padding:0.2mm 0.8mm}.info .k{color:#444;white-space:nowrap}
           .bottom{display:flex;justify-content:space-between;align-items:flex-end;margin-top:1mm}.qr{width:10mm}.sig{text-align:center}.sig img{height:6mm}
           .valid{text-align:center;color:#555;font-size:5.5px}`,
        );
        return { buffer: await this.pdf.render(html, { width: '86mm', height: '54mm' }), filename: `member-id-${member.member_no}.pdf` };
      }
      case 'certificate': {
        const holding = member.shareHolding ?? { shares: 0 };
        const allot = member.share_txns?.find((s: { txn_type: string }) => s.txn_type === 'ALLOTMENT');
        const face = allot ? allot.face_value.toFixed() : '0';
        const paras = c.langs
          .map((l) => {
            const societyName = l === 'gu' && c.society.name_gu ? c.society.name_gu : c.society.name;
            return `<p class="l-${l} para">${esc(
              t(l, 'documents:certificateBody', {
                name: name(l),
                society: societyName,
                memberNo: member.member_no,
                date: c.date(member.admission_date, l),
                shares: holding.shares,
                faceValue: c.money(face, l),
              }),
            )}</p>`;
          })
          .join('');
        const html = this.shell(
          `<div class="frame">${this.header(c, c.L('documents:membershipCertificate'))}
            ${paras}
            <div class="sigs"><div>${c.L('documents:secretary')}</div><div>${c.L('documents:chairman')}</div></div>
            <div class="foot">${c.L('documents:date')}: ${c.date(today)}</div></div>`,
          `.frame{border:3px double #1f3a5f;padding:18mm 14mm;min-height:250mm}
           .para{font-size:14px;line-height:1.9;margin:18px 0;text-align:justify}
           .l-gu.para{font-family:'Noto Serif Gujarati','Noto Sans','Noto Sans Gujarati',sans-serif}
           .sigs{display:flex;justify-content:space-between;margin-top:60px;font-weight:700}`,
        );
        return { buffer: await this.pdf.render(html), filename: `membership-certificate-${member.member_no}.pdf` };
      }
      case 'statement': {
        const ledger = opts.ledger ?? [];
        const period =
          opts.from || opts.to ? c.L('documents:period', { from: opts.from ? c.date(opts.from) : '—', to: opts.to ? c.date(opts.to) : c.date(today) }) : c.L('documents:allTime');
        const accName = (r: LedgerRow) => c.langs.map((l) => (l === 'gu' && r.account_name_gu ? r.account_name_gu : r.account_name)).filter((v, i, a) => a.indexOf(v) === i).join(' / ');
        const body = ledger.length
          ? ledger
              .map(
                (r) => `<tr><td>${c.date(r.value_date)}</td><td>${esc(r.voucher_no)}</td><td>${esc(accName(r))}<div class="muted">${esc(r.narration)}</div></td>
                <td class="num">${r.debit.toFixed() !== '0' ? c.money(r.debit.toFixed()) : ''}</td><td class="num">${r.credit.toFixed() !== '0' ? c.money(r.credit.toFixed()) : ''}</td><td class="num">${c.money(r.balance)}</td></tr>`,
              )
              .join('')
          : `<tr><td colspan="6" class="muted">${c.L('documents:noTransactions')}</td></tr>`;
        const html = this.shell(
          `${this.header(c, c.L('documents:memberStatement'))}
           <table style="margin-bottom:8px"><tr><td><b>${c.L('documents:memberNo')}</b>: ${esc(member.member_no)}</td><td><b>${c.L('documents:name')}</b>: ${esc(c.langs.map(name).filter((v, i, a) => a.indexOf(v) === i).join(' / '))}</td></tr>
           <tr><td colspan="2"><b>${c.L('documents:address')}</b>: ${esc(addressText)}</td></tr><tr><td colspan="2">${period}</td></tr></table>
           <table><thead><tr><th>${c.L('documents:date')}</th><th>${c.L('documents:voucherNo')}</th><th>${c.L('documents:particulars')}</th><th class="num">${c.L('documents:debit')}</th><th class="num">${c.L('documents:credit')}</th><th class="num">${c.L('documents:balance')}</th></tr></thead><tbody>${body}</tbody></table>
           <div class="foot">${c.L('documents:generatedOn', { date: c.date(today) })} · ${c.L('documents:computerGenerated')}</div>`,
        );
        return { buffer: await this.pdf.render(html), filename: `member-statement-${member.member_no}.pdf` };
      }
      default:
        throw new AppError('NOT_FOUND', HttpStatus.NOT_FOUND, { document: doc });
    }
  }
}
