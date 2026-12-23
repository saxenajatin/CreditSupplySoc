import { HttpStatus, Injectable } from '@nestjs/common';
import QRCode from 'qrcode';
import { SIGNATURE_BOX, SIGNATURE_PATH, type ReceiptPaper } from '@cssl/shared-validation';
import Decimal from 'decimal.js';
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
.nw{white-space:nowrap}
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
                (r) => `<tr><td>${c.date(r.value_date)}</td><td class="nw">${esc(r.voucher_no)}</td><td>${esc(accName(r))}<div class="muted">${esc(r.narration)}</div></td>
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

  /**
   * Savings statement (period with opening and closing balance) or passbook (account particulars and every
   * entry with its running balance). Labels come from the `documents` namespace; amounts are never altered.
   */
  async savingsDocument(
    doc: 'statement' | 'passbook',
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data: { account: any; opening: string; closing: string; lines: SavingsLine[] },
    lang: DocLanguage | undefined,
    opts: { from?: string | null; to?: string | null },
  ): Promise<{ buffer: Buffer; filename: string }> {
    const a = data.account;
    if (!a.account_no) throw new AppError('SAVINGS_ACCOUNT_NOT_ACTIVE', HttpStatus.CONFLICT, { status: a.status });
    const c = await this.context(lang);
    const today = await this.clock.today();
    const both = (en: string | null | undefined, gu: string | null | undefined) =>
      c.langs.map((l) => (l === 'gu' && gu ? gu : en ?? '')).filter((v, i, arr) => v && arr.indexOf(v) === i).join(' / ');
    const txnLabel = (type: string) => c.L(`documents:savingsTxn.${type}`);
    const particulars = (r: SavingsLine) =>
      r.txn_type === 'INTEREST' && r.interest_from_date && r.interest_to_date
        ? `${txnLabel(r.txn_type)} <span class="muted">(${c.date(r.interest_from_date)} – ${c.date(r.interest_to_date)})</span>`
        : `${txnLabel(r.txn_type)}${r.payment_ref ? ` <span class="muted">${esc(r.payment_ref)}</span>` : ''}`;
    const credit = (r: SavingsLine) => r.txn_type === 'DEPOSIT' || r.txn_type === 'INTEREST';
    const rows = data.lines.length
      ? data.lines
          .map(
            (r) => `<tr><td>${c.date(r.value_date)}</td><td class="nw">${esc(r.voucher_no)}</td><td>${particulars(r)}</td>
              <td class="num">${credit(r) ? '' : c.money(r.amount.toFixed())}</td><td class="num">${credit(r) ? c.money(r.amount.toFixed()) : ''}</td>
              <td class="num">${c.money(r.running)}</td></tr>`,
          )
          .join('')
      : `<tr><td colspan="6" class="muted">${c.L('documents:noTransactions')}</td></tr>`;
    const head = `<thead><tr><th>${c.L('documents:date')}</th><th>${c.L('documents:voucherNo')}</th><th>${c.L('documents:particulars')}</th>
      <th class="num">${c.L('documents:withdrawal')}</th><th class="num">${c.L('documents:depositCol')}</th><th class="num">${c.L('documents:balance')}</th></tr></thead>`;
    const info: [string, string][] = [
      ['documents:accountNo', esc(a.account_no)],
      ['documents:memberNo', esc(a.member?.member_no ?? '')],
      ['documents:name', esc(both(a.member?.full_name, a.member?.full_name_gu))],
      ['documents:scheme', esc(both(a.scheme?.name, a.scheme?.name_gu))],
      ['documents:branch', esc(both(a.branch?.name, a.branch?.name_gu))],
      ['documents:openedDate', c.date(a.opened_date)],
    ];
    const infoTable = `<table class="info">${info.map(([k, v]) => `<tr><td class="k">${c.L(k)}</td><td>${v}</td></tr>`).join('')}</table>`;
    const footer = `<div class="foot">${c.L('documents:generatedOn', { date: c.date(today) })} · ${c.L('documents:computerGenerated')}</div>`;

    if (doc === 'statement') {
      const period = c.L('documents:period', { from: opts.from ? c.date(opts.from) : c.date(a.opened_date), to: opts.to ? c.date(opts.to) : c.date(today) });
      const html = this.shell(
        `${this.header(c, c.L('documents:savingsStatement'))}${infoTable}
         <p>${period}</p>
         <table><tbody><tr><td><b>${c.L('documents:openingBalance')}</b></td><td class="num">${c.money(data.opening)}</td>
         <td><b>${c.L('documents:closingBalance')}</b></td><td class="num">${c.money(data.closing)}</td></tr></tbody></table>
         <table style="margin-top:8px">${head}<tbody>${rows}</tbody></table>${footer}`,
        '.info{margin-bottom:8px}.info td{border:none;padding:1px 6px}.info .k{color:#444;width:30%}',
      );
      return { buffer: await this.pdf.render(html), filename: `savings-statement-${a.account_no.replace(/\W+/g, '-')}.pdf` };
    }

    const html = this.shell(
      `<div class="cover">${this.header(c, c.L('documents:savingsPassbook'))}${infoTable}
         <div class="sigs"><div>${c.L('documents:memberSignature')}</div><div>${c.L('documents:authorisedSignatory')}</div></div></div>
       <table class="entries">${head}<tbody>${data.opening !== '0.00' ? `<tr><td colspan="5"><b>${c.L('documents:broughtForward')}</b></td><td class="num">${c.money(data.opening)}</td></tr>` : ''}${rows}</tbody></table>${footer}`,
      `.cover{page-break-after:always}.info{font-size:13px;margin:10px 0}.info td{border:none;padding:3px 6px}.info .k{color:#444;width:35%}
       .sigs{display:flex;justify-content:space-between;margin-top:70px;font-weight:700}.entries td,.entries th{padding:6px}`,
    );
    return { buffer: await this.pdf.render(html), filename: `savings-passbook-${a.account_no.replace(/\W+/g, '-')}.pdf` };
  }

  async rdDocument(
    doc: 'passbook' | 'certificate',
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data: { account: any; txns: RdLine[] },
    lang: DocLanguage | undefined,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const a = data.account;
    if (!a.account_no) throw new AppError('RD_ACCOUNT_NOT_ACTIVE', HttpStatus.CONFLICT, { status: a.status });
    const c = await this.context(lang);
    const today = await this.clock.today();
    const both = (en: string | null | undefined, gu: string | null | undefined) =>
      c.langs.map((l) => (l === 'gu' && gu ? gu : en ?? '')).filter((v, i, arr) => v && arr.indexOf(v) === i).join(' / ');
    const fileNo = a.account_no.replace(/\W+/g, '-');
    const installments = `${a.installment_count} × ${c.money(a.installment_amount.toFixed(2))} (${c.L(`documents:rdFrequency.${a.frequency}`)})`;
    const info: [string, string][] = [
      ['documents:accountNo', esc(a.account_no)],
      ['documents:memberNo', esc(a.member?.member_no ?? '')],
      ['documents:name', esc(both(a.member?.full_name, a.member?.full_name_gu))],
      ['documents:scheme', esc(both(a.scheme?.name, a.scheme?.name_gu))],
      ['documents:branch', esc(both(a.branch?.name, a.branch?.name_gu))],
      ['documents:openedDate', c.date(a.opened_date)],
      ['documents:installments', installments],
      ['documents:interestRate', `${esc(a.terms.interestRate)}%`],
      ['documents:maturityDate', c.date(a.maturity_date)],
      ['documents:projectedMaturity', a.projected_maturity ? c.money(a.projected_maturity.toFixed(2)) : ''],
    ];
    const infoTable = `<table class="info">${info.map(([k, v]) => `<tr><td class="k">${c.L(k)}</td><td>${v}</td></tr>`).join('')}</table>`;
    const footer = `<div class="foot">${c.L('documents:generatedOn', { date: c.date(today) })} · ${c.L('documents:computerGenerated')}</div>`;

    if (doc === 'certificate') {
      const paras = c.langs
        .map((l) => {
          const societyName = l === 'gu' && c.society.name_gu ? c.society.name_gu : c.society.name;
          return `<p class="l-${l} para">${esc(
            t(l, 'documents:rdCertificateBody', {
              name: l === 'gu' && a.member?.full_name_gu ? a.member.full_name_gu : a.member?.full_name,
              memberNo: a.member?.member_no ?? '',
              accountNo: a.account_no,
              society: societyName,
              openedDate: c.date(a.opened_date, l),
              count: a.installment_count,
              frequency: t(l, `documents:rdFrequency.${a.frequency}`),
              amount: c.money(a.installment_amount.toFixed(2), l),
              rate: a.terms.interestRate,
              maturityDate: c.date(a.maturity_date, l),
              maturityAmount: c.money((a.projected_maturity ?? 0).toFixed(2), l),
            }),
          )}</p>`;
        })
        .join('');
      const html = this.shell(
        `<div class="frame">${this.header(c, c.L('documents:rdCertificate'))}${infoTable}${paras}
          <div class="sigs"><div>${c.L('documents:secretary')}</div><div>${c.L('documents:chairman')}</div></div>
          <div class="foot">${c.L('documents:date')}: ${c.date(today)} · ${c.L('documents:computerGenerated')}</div></div>`,
        `.frame{border:3px double #1f3a5f;padding:14mm 12mm;min-height:250mm}
         .info{margin:8px 0}.info td{border:none;padding:2px 6px}.info .k{color:#444;width:35%}
         .para{font-size:13px;line-height:1.8;margin:14px 0;text-align:justify}
         .l-gu.para{font-family:'Noto Serif Gujarati','Noto Sans','Noto Sans Gujarati',sans-serif}
         .sigs{display:flex;justify-content:space-between;margin-top:60px;font-weight:700}`,
      );
      return { buffer: await this.pdf.render(html), filename: `rd-certificate-${fileNo}.pdf` };
    }

    const schedule = (a.schedule as RdScheduleLine[])
      .map(
        (s) => `<tr><td class="num">${s.installmentNo}</td><td>${c.date(s.dueDate)}</td><td class="num">${c.money(s.amount)}</td>
          <td>${s.paidDate ? c.date(s.paidDate) : ''}</td><td class="num">${s.paidAmount !== '0.00' ? c.money(s.paidAmount) : ''}</td>
          <td>${c.L(`documents:rdInstallmentStatus.${s.status}`)}</td><td class="num">${s.lateFee !== '0.00' ? c.money(s.lateFee) : ''}</td></tr>`,
      )
      .join('');
    const txnRows = data.txns.length
      ? data.txns
          .map((r) => {
            const credit = r.txn_type !== 'CLOSURE';
            const extra = [
              r.late_fee.toFixed(2) !== '0.00' ? `${c.L('documents:lateFee')} ${c.money(r.late_fee.toFixed(2))}` : '',
              r.penalty.toFixed(2) !== '0.00' ? `${c.L('documents:penalty')} ${c.money(r.penalty.toFixed(2))}` : '',
            ]
              .filter(Boolean)
              .join(' · ');
            return `<tr><td>${c.date(r.value_date)}</td><td class="nw">${esc(r.voucher_no)}</td>
              <td>${c.L(`documents:rdTxn.${r.txn_type}`)}${r.payment_ref ? ` <span class="muted">${esc(r.payment_ref)}</span>` : ''}${extra ? `<div class="muted">${extra}</div>` : ''}</td>
              <td class="num">${credit ? '' : c.money(r.amount.toFixed(2))}</td><td class="num">${credit ? c.money(r.amount.toFixed(2)) : ''}</td>
              <td class="num">${c.money(r.balance_after.toFixed(2))}</td></tr>`;
          })
          .join('')
      : `<tr><td colspan="6" class="muted">${c.L('documents:noTransactions')}</td></tr>`;
    const html = this.shell(
      `<div class="cover">${this.header(c, c.L('documents:rdPassbook'))}${infoTable}
         <div class="sigs"><div>${c.L('documents:memberSignature')}</div><div>${c.L('documents:authorisedSignatory')}</div></div></div>
       <h3>${c.L('documents:installmentSchedule')}</h3>
       <table class="entries"><thead><tr><th class="num">${c.L('documents:installmentNo')}</th><th>${c.L('documents:dueDate')}</th>
         <th class="num">${c.L('documents:installmentAmount')}</th><th>${c.L('documents:paidOn')}</th><th class="num">${c.L('documents:paidAmount')}</th>
         <th>${c.L('documents:status')}</th><th class="num">${c.L('documents:lateFee')}</th></tr></thead><tbody>${schedule}</tbody></table>
       <h3 style="margin-top:12px">${c.L('documents:transactions')}</h3>
       <table class="entries"><thead><tr><th>${c.L('documents:date')}</th><th>${c.L('documents:voucherNo')}</th><th>${c.L('documents:particulars')}</th>
         <th class="num">${c.L('documents:withdrawal')}</th><th class="num">${c.L('documents:depositCol')}</th><th class="num">${c.L('documents:balance')}</th></tr></thead>
         <tbody>${txnRows}</tbody></table>${footer}`,
      `.cover{page-break-after:always}.info{font-size:13px;margin:10px 0}.info td{border:none;padding:3px 6px}.info .k{color:#444;width:35%}
       .sigs{display:flex;justify-content:space-between;margin-top:70px;font-weight:700}.entries td,.entries th{padding:5px}`,
    );
    return { buffer: await this.pdf.render(html), filename: `rd-passbook-${fileNo}.pdf` };
  }

  /** FD receipt: deposit particulars, the receipt text and (for payout deposits) the interest payout schedule. */
  async fdDocument(
    doc: 'receipt',
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    a: any,
    lang: DocLanguage | undefined,
  ): Promise<{ buffer: Buffer; filename: string }> {
    if (!a.account_no) throw new AppError('FD_ACCOUNT_NOT_ACTIVE', HttpStatus.CONFLICT, { status: a.status });
    const c = await this.context(lang);
    const today = await this.clock.today();
    const both = (en: string | null | undefined, gu: string | null | undefined) =>
      c.langs.map((l) => (l === 'gu' && gu ? gu : en ?? '')).filter((v, i, arr) => v && arr.indexOf(v) === i).join(' / ');
    const fileNo = a.account_no.replace(/\W+/g, '-');
    const payout = a.interest_type === 'NON_CUMULATIVE';
    const principal = a.principal.toFixed(2);
    const rate = a.interest_rate.toString();
    const tenure = (l: Language) => t(l, 'documents:tenureValue', { months: a.tenure_months, days: a.tenure_days });
    const kind = (l: Language) =>
      payout ? `${t(l, 'documents:fdInterestType.NON_CUMULATIVE')} (${t(l, `documents:fdPayoutFrequency.${a.payout_frequency}`)})` : t(l, 'documents:fdInterestType.CUMULATIVE');
    const info: [string, string][] = [
      ['documents:accountNo', esc(a.account_no)],
      ['documents:memberNo', esc(a.member?.member_no ?? '')],
      ['documents:name', esc(both(a.member?.full_name, a.member?.full_name_gu))],
      ['documents:scheme', esc(both(a.scheme?.name, a.scheme?.name_gu))],
      ['documents:branch', esc(both(a.branch?.name, a.branch?.name_gu))],
      ['documents:openedDate', c.date(a.opened_date)],
      ['documents:principal', c.money(principal)],
      ['documents:tenure', c.langs.map((l) => `<span class="l-${l}">${esc(tenure(l))}</span>`).join(' / ')],
      ['documents:interestRate', `${esc(rate)}%`],
      ['documents:interestTypeLabel', c.langs.map((l) => `<span class="l-${l}">${esc(kind(l))}</span>`).join(' / ')],
      ['documents:totalInterest', c.money(a.total_interest.toFixed(2))],
      ['documents:maturityDate', c.date(a.maturity_date)],
      ['documents:maturityAmount', c.money(a.maturity_amount.toFixed(2))],
      ...(a.renewed_from ? [['documents:renewedFrom', esc(a.renewed_from.account_no)] as [string, string]] : []),
    ];
    const infoTable = `<table class="info">${info.map(([k, v]) => `<tr><td class="k">${c.L(k)}</td><td>${v}</td></tr>`).join('')}</table>`;
    const paras = c.langs
      .map((l) => {
        const societyName = l === 'gu' && c.society.name_gu ? c.society.name_gu : c.society.name;
        return `<p class="l-${l} para">${esc(
          t(l, payout ? 'documents:fdReceiptBodyPayout' : 'documents:fdReceiptBody', {
            name: l === 'gu' && a.member?.full_name_gu ? a.member.full_name_gu : a.member?.full_name,
            memberNo: a.member?.member_no ?? '',
            accountNo: a.account_no,
            society: societyName,
            openedDate: c.date(a.opened_date, l),
            amount: c.money(principal, l),
            tenure: tenure(l),
            rate,
            interestType: t(l, 'documents:fdInterestType.CUMULATIVE'),
            frequency: payout ? t(l, `documents:fdPayoutFrequency.${a.payout_frequency}`) : '',
            maturityDate: c.date(a.maturity_date, l),
            maturityAmount: c.money(a.maturity_amount.toFixed(2), l),
          }),
        )}</p>`;
      })
      .join('');
    const schedule =
      payout && a.payouts?.length
        ? `<h3>${c.L('documents:payoutSchedule')}</h3>
           <table class="entries"><thead><tr><th class="num">${c.L('documents:payoutNo')}</th><th>${c.L('documents:payoutDate')}</th>
             <th class="num">${c.L('documents:payoutInterest')}</th></tr></thead><tbody>${(a.payouts as FdPayoutLine[])
               .map((p) => `<tr><td class="num">${p.payout_no}</td><td>${c.date(p.payout_date)}</td><td class="num">${c.money(p.interest.toFixed(2))}</td></tr>`)
               .join('')}</tbody></table>`
        : '';
    const html = this.shell(
      `<div class="frame">${this.header(c, c.L('documents:fdReceipt'))}${infoTable}${paras}${schedule}
        <p class="muted note">${c.L('documents:fdTdsNote')}</p>
        <div class="sigs"><div>${c.L('documents:memberSignature')}</div><div>${c.L('documents:authorisedSignatory')}</div></div>
        <div class="foot">${c.L('documents:generatedOn', { date: c.date(today) })} · ${c.L('documents:computerGenerated')}</div></div>`,
      `.frame{border:3px double #1f3a5f;padding:12mm 12mm;min-height:250mm}
       .info{margin:8px 0}.info td{border:none;padding:2px 6px}.info .k{color:#444;width:35%}
       .para{font-size:13px;line-height:1.8;margin:12px 0;text-align:justify}
       .l-gu.para{font-family:'Noto Serif Gujarati','Noto Sans','Noto Sans Gujarati',sans-serif}
       .entries{margin:6px 0 10px}.note{font-size:10px}
       .sigs{display:flex;justify-content:space-between;margin-top:50px;font-weight:700}`,
    );
    void doc;
    return { buffer: await this.pdf.render(html), filename: `fd-receipt-${fileNo}.pdf` };
  }

  /**
   * Loan documents: sanction letter, loan agreement (with the repayment schedule) and closure certificate.
   * The wording is a configurable template, subject to review by the society's auditor and legal advisor.
   */
  async loanDocument(
    doc: 'sanction-letter' | 'agreement' | 'closure-certificate',
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    a: any,
    lang: DocLanguage | undefined,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const c = await this.context(lang);
    const today = await this.clock.today();
    const both = (en: string | null | undefined, gu: string | null | undefined) =>
      c.langs.map((l) => (l === 'gu' && gu ? gu : en ?? '')).filter((v, i, arr) => v && arr.indexOf(v) === i).join(' / ');
    const each = (fn: (l: Language) => string) => c.langs.map((l) => `<span class="l-${l}">${esc(fn(l))}</span>`).join(' / ');
    const ref = a.account_no ?? a.application_no;
    const fileNo = String(ref).replace(/\W+/g, '-');
    const amount = a.loan_amount ? a.loan_amount.toFixed(2) : a.requested_amount.toFixed(2);
    const rate = a.interest_rate ? a.interest_rate.toString() : '';
    const frequency = a.terms?.repaymentFrequency ?? 'MONTHLY';
    const titles = { 'sanction-letter': 'documents:loanSanctionLetter', agreement: 'documents:loanAgreement', 'closure-certificate': 'documents:loanClosureCertificate' };
    const info: [string, string][] = [
      ['documents:applicationNo', esc(a.application_no)],
      ...(a.account_no ? [['documents:loanAccountNo', esc(a.account_no)] as [string, string]] : []),
      ['documents:memberNo', esc(a.member?.member_no ?? '')],
      ['documents:name', esc(both(a.member?.full_name, a.member?.full_name_gu))],
      ['documents:loanProduct', esc(both(a.product?.name, a.product?.name_gu))],
      ['documents:branch', esc(both(a.branch?.name, a.branch?.name_gu))],
      ['documents:loanAmount', c.money(amount)],
      ['documents:interestRate', `${esc(rate)}%`],
      ['documents:installments', `${esc(a.installment_count ?? a.requested_installments)} · ${each((l) => t(l, `documents:loanFrequency.${frequency}`))}`],
      ['documents:sanctionDate', c.date(a.sanction_date)],
    ];
    if (doc !== 'sanction-letter' || a.disbursement_date) {
      if (a.agreement_date) info.push(['documents:agreementDate', `${c.date(a.agreement_date)}${a.agreement_no ? ` (${esc(a.agreement_no)})` : ''}`]);
      if (a.disbursement_date) {
        info.push(['documents:disbursementDate', c.date(a.disbursement_date)]);
        info.push(['documents:installmentAmount', c.money(a.installment_amount.toFixed(2))]);
        info.push(['documents:firstDueDate', c.date(a.first_due_date)]);
        info.push(['documents:maturityDate', c.date(a.maturity_date)]);
      }
    }
    const fee = a.processing_fee ? a.processing_fee.toFixed(2) : '0.00';
    if (fee !== '0.00') info.push(['documents:processingFee', c.money(fee)]);
    if (doc === 'closure-certificate') {
      info.push(['documents:closedDate', c.date(a.closed_date)]);
      info.push(['documents:closureTypeLabel', each((l) => t(l, `documents:loanClosureType.${a.closure_type}`))]);
    }
    const infoTable = `<table class="info">${info.map(([k, v]) => `<tr><td class="k">${c.L(k)}</td><td>${v}</td></tr>`).join('')}</table>`;
    const bodyKey = { 'sanction-letter': 'documents:loanSanctionBody', agreement: 'documents:loanAgreementBody', 'closure-certificate': 'documents:loanClosureBody' }[doc];
    const paras = c.langs
      .map((l) => {
        const societyName = l === 'gu' && c.society.name_gu ? c.society.name_gu : c.society.name;
        return `<p class="l-${l} para">${esc(
          t(l, bodyKey, {
            name: l === 'gu' && a.member?.full_name_gu ? a.member.full_name_gu : a.member?.full_name,
            memberNo: a.member?.member_no ?? '',
            reference: ref,
            society: societyName,
            amount: c.money(amount, l),
            rate,
            installments: String(a.installment_count ?? a.requested_installments),
            frequency: t(l, `documents:loanFrequency.${frequency}`),
            sanctionDate: c.date(a.sanction_date, l),
            closedDate: c.date(a.closed_date, l),
          }),
        )}</p>`;
      })
      .join('');
    const guarantors = (a.guarantors ?? []) as { guarantor: { member_no: string; full_name: string; full_name_gu: string | null } }[];
    const guarantorTable = guarantors.length && doc !== 'closure-certificate'
      ? `<h3>${c.L('documents:guarantorsTitle')}</h3><table class="entries"><thead><tr><th>${c.L('documents:memberNo')}</th><th>${c.L('documents:name')}</th></tr></thead><tbody>${guarantors
          .map((g) => `<tr><td>${esc(g.guarantor.member_no)}</td><td>${esc(both(g.guarantor.full_name, g.guarantor.full_name_gu))}</td></tr>`)
          .join('')}</tbody></table>`
      : '';
    const securities = ((a.collaterals ?? []) as { status: string; security_type: string; description: string; value: { toFixed(n: number): string } }[]).filter((s) => s.status !== 'REMOVED');
    const securityTable = securities.length
      ? `<h3>${c.L('documents:securitiesTitle')}</h3><table class="entries"><thead><tr><th>${c.L('documents:securityType')}</th><th>${c.L('documents:description')}</th><th class="num">${c.L('documents:securityValue')}</th></tr></thead><tbody>${securities
          .map((s) => `<tr><td>${each((l) => t(l, `documents:loanSecurityType.${s.security_type}`))}</td><td>${esc(s.description)}</td><td class="num">${c.money(s.value.toFixed(2))}</td></tr>`)
          .join('')}</tbody></table>${doc === 'closure-certificate' ? `<p>${c.L('documents:securitiesReleased')}</p>` : ''}`
      : '';
    const rows = (a.installments ?? []) as LoanScheduleLine[];
    const schedule = doc === 'agreement' && rows.length
      ? `<h3>${c.L('documents:repaymentSchedule')}</h3><table class="entries"><thead><tr><th class="num">${c.L('documents:installmentNo')}</th><th>${c.L('documents:dueDate')}</th>
           <th class="num">${c.L('documents:principalCol')}</th><th class="num">${c.L('documents:interestCol')}</th><th class="num">${c.L('documents:installmentCol')}</th>
           <th class="num">${c.L('documents:balanceCol')}</th></tr></thead><tbody>${rows
             .map((r) => `<tr><td class="num">${r.installment_no}</td><td>${c.date(r.due_date)}</td><td class="num">${c.money(r.principal.toFixed(2))}</td>
               <td class="num">${c.money(r.interest.toFixed(2))}</td><td class="num">${c.money(r.amount.toFixed(2))}</td><td class="num">${c.money(r.closing.toFixed(2))}</td></tr>`)
             .join('')}</tbody></table>`
      : '';
    const sigs = doc === 'agreement'
      ? `<div class="sigs"><div>${c.L('documents:borrowerSignature')}</div><div>${c.L('documents:guarantorSignature')}</div><div>${c.L('documents:authorisedSignatory')}</div></div>`
      : `<div class="sigs"><div></div><div>${c.L('documents:authorisedSignatory')}</div></div>`;
    const html = this.shell(
      `<div class="frame">${this.header(c, c.L(titles[doc]))}${infoTable}${paras}${guarantorTable}${securityTable}${schedule}
        <p class="muted note">${c.L('documents:loanTemplateNote')}</p>${sigs}
        <div class="foot">${c.L('documents:generatedOn', { date: c.date(today) })} · ${c.L('documents:computerGenerated')}</div></div>`,
      `.frame{border:3px double #1f3a5f;padding:12mm 12mm;min-height:250mm}
       .info{margin:8px 0}.info td{border:none;padding:2px 6px}.info .k{color:#444;width:35%}
       .para{font-size:13px;line-height:1.8;margin:12px 0;text-align:justify}
       .l-gu.para{font-family:'Noto Serif Gujarati','Noto Sans','Noto Sans Gujarati',sans-serif}
       .entries{margin:6px 0 10px}.note{font-size:10px}h3{margin-top:10px}
       .sigs{display:flex;justify-content:space-between;margin-top:50px;font-weight:700}`,
    );
    return { buffer: await this.pdf.render(html), filename: `loan-${doc}-${fileNo}.pdf` };
  }

  /**
   * Period statement of a recurring deposit, fixed deposit or loan: account particulars, the opening and closing
   * position and every transaction dated in the period. The position is read from each row's stored "after" values
   * (balance, interest payable, principal outstanding); nothing is recomputed. `from` defaults to the opening date
   * (the disbursement date for a loan) and `to` to today.
   */
  async accountStatement(
    kind: 'RD' | 'FD' | 'LOAN',
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    a: any,
    txns: StatementTxn[],
    lang: DocLanguage | undefined,
    opts: { from?: string | null; to?: string | null },
  ): Promise<{ buffer: Buffer; filename: string }> {
    if (!a.account_no) {
      const code = kind === 'RD' ? 'RD_ACCOUNT_NOT_ACTIVE' : kind === 'FD' ? 'FD_ACCOUNT_NOT_ACTIVE' : 'LOAN_INVALID_STATUS_TRANSITION';
      throw new AppError(code, HttpStatus.CONFLICT, { status: a.status });
    }
    const c = await this.context(lang);
    const today = await this.clock.today();
    const iso = (d: Date | string | null | undefined) => (d ? (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10)) : null);
    const start = kind === 'LOAN' ? a.disbursement_date : a.opened_date;
    const from = opts.from ?? iso(start) ?? today;
    const to = opts.to ?? today;
    const before = txns.filter((r) => iso(r.value_date)! < from);
    const lines = txns.filter((r) => iso(r.value_date)! >= from && iso(r.value_date)! <= to);
    const upto = txns.filter((r) => iso(r.value_date)! <= to);
    const D = (v: Amount | null | undefined) => new Decimal(v ? v.toFixed(2) : 0);
    const lastOf = (rows: StatementTxn[], f: (r: StatementTxn) => Amount | null | undefined) => (rows.length ? D(f(rows[rows.length - 1])) : new Decimal(0));
    const amt = (v: Decimal) => c.money(v.toFixed(2));
    const blankIfZero = (v: Decimal) => (v.isZero() ? '' : amt(v));
    const sum = (rows: StatementTxn[], f: (r: StatementTxn) => Decimal) => rows.reduce((s, r) => s.plus(f(r)), new Decimal(0));
    const both = (en: string | null | undefined, gu: string | null | undefined) =>
      c.langs.map((l) => (l === 'gu' && gu ? gu : en ?? '')).filter((v, i, arr) => v && arr.indexOf(v) === i).join(' / ');
    const note = (key: string, v: Decimal) => (v.isZero() ? '' : `${c.L(key)} ${amt(v)}`);
    const particulars = (label: string, r: StatementTxn, notes: string[]) => {
      const extra = notes.filter(Boolean).join(' · ');
      return `${label}${r.payment_ref ? ` <span class="muted">${esc(r.payment_ref)}</span>` : ''}${extra ? `<div class="muted">${extra}</div>` : ''}`;
    };
    const lead = (r: StatementTxn) => `<td class="nw">${c.date(r.value_date)}</td><td class="nw">${esc(r.voucher_no)}</td>`;
    const th = (key: string, num = false) => `<th${num ? ' class="num"' : ''}>${c.L(key)}</th>`;
    const leadHead = `${th('documents:date')}${th('documents:voucherNo')}${th('documents:particulars')}`;

    const info: [string, string][] = [
      [kind === 'LOAN' ? 'documents:loanAccountNo' : 'documents:accountNo', esc(a.account_no)],
      ['documents:memberNo', esc(a.member?.member_no ?? '')],
      ['documents:name', esc(both(a.member?.full_name, a.member?.full_name_gu))],
      [kind === 'LOAN' ? 'documents:loanProduct' : 'documents:scheme', esc(kind === 'LOAN' ? both(a.product?.name, a.product?.name_gu) : both(a.scheme?.name, a.scheme?.name_gu))],
      ['documents:branch', esc(both(a.branch?.name, a.branch?.name_gu))],
    ];
    let title: string;
    let summary: [string, Decimal][];
    let head: string;
    let rows: string[];
    let totals = '';
    let cols: number;

    if (kind === 'RD') {
      title = 'documents:rdStatement';
      info.push(
        ['documents:openedDate', c.date(a.opened_date)],
        ['documents:installments', `${a.installment_count} × ${c.money(D(a.installment_amount).toFixed(2))} (${c.L(`documents:rdFrequency.${a.frequency}`)})`],
        ['documents:maturityDate', c.date(a.maturity_date)],
      );
      summary = [['documents:openingBalance', lastOf(before, (r) => r.balance_after)], ['documents:closingBalance', lastOf(upto, (r) => r.balance_after)]];
      head = `${leadHead}${th('documents:withdrawal', true)}${th('documents:depositCol', true)}${th('documents:balance', true)}`;
      const out = (r: StatementTxn) => r.txn_type === 'CLOSURE';
      rows = lines.map((r) => `<tr>${lead(r)}<td>${particulars(c.L(`documents:rdTxn.${r.txn_type}`), r, [note('documents:lateFee', D(r.late_fee)), note('documents:penalty', D(r.penalty))])}</td>
        <td class="num">${out(r) ? amt(D(r.amount)) : ''}</td><td class="num">${out(r) ? '' : amt(D(r.amount))}</td><td class="num">${amt(D(r.balance_after))}</td></tr>`);
      cols = 6;
      if (lines.length) {
        totals = `<tr class="tot"><td colspan="3">${c.L('documents:periodTotal')}</td><td class="num">${blankIfZero(sum(lines.filter(out), (r) => D(r.amount)))}</td>
          <td class="num">${blankIfZero(sum(lines.filter((r) => !out(r)), (r) => D(r.amount)))}</td><td></td></tr>`;
      }
    } else if (kind === 'FD') {
      title = 'documents:fdStatement';
      const payout = a.interest_type === 'NON_CUMULATIVE';
      info.push(
        ['documents:openedDate', c.date(a.opened_date)],
        ['documents:principal', c.money(D(a.principal).toFixed(2))],
        ['documents:interestRate', `${esc(a.interest_rate?.toString() ?? '')}%`],
        ['documents:maturityDate', c.date(a.maturity_date)],
      );
      summary = [['documents:openingBalance', lastOf(before, (r) => r.balance_after)], ['documents:closingBalance', lastOf(upto, (r) => r.balance_after)]];
      if (payout) {
        summary.push(['documents:openingInterestPayable', lastOf(before, (r) => r.payable_after)], ['documents:closingInterestPayable', lastOf(upto, (r) => r.payable_after)]);
      }
      head = `${leadHead}${th('documents:amountCol', true)}${th('documents:tdsCol', true)}${th('documents:depositBalance', true)}${payout ? th('documents:interestPayableCol', true) : ''}`;
      rows = lines.map((r) => `<tr>${lead(r)}<td>${particulars(c.L(`documents:fdTxn.${r.txn_type}`), r, [note('documents:excessInterestRecovered', D(r.recovery_amount))])}</td>
        <td class="num">${amt(D(r.amount))}</td><td class="num">${blankIfZero(D(r.tds_amount))}</td><td class="num">${amt(D(r.balance_after))}</td>
        ${payout ? `<td class="num">${amt(D(r.payable_after))}</td>` : ''}</tr>`);
      cols = payout ? 7 : 6;
    } else {
      title = 'documents:loanStatement';
      info.push(
        ['documents:loanAmount', c.money(D(a.loan_amount).toFixed(2))],
        ['documents:interestRate', `${esc(a.interest_rate?.toString() ?? '')}%`],
        ['documents:disbursementDate', c.date(a.disbursement_date)],
        ['documents:installmentAmount', `${c.money(D(a.installment_amount).toFixed(2))} × ${esc(a.installment_count)}`],
        ['documents:maturityDate', c.date(a.maturity_date)],
      );
      summary = [['documents:openingOutstanding', lastOf(before, (r) => r.principal_after)], ['documents:closingOutstanding', lastOf(upto, (r) => r.principal_after)]];
      head = `${leadHead}${th('documents:disbursedCol', true)}${th('documents:paidCol', true)}${th('documents:principalCol', true)}${th('documents:interestCol', true)}
        ${th('documents:penalChargesCol', true)}${th('documents:outstandingCol', true)}`;
      // A disbursement's principal is the loan amount (its `amount` is the net paid out after the fee). Paid is money
      // received from the member; an advance adjustment (amount 0) only applies an earlier payment's advance.
      const isDisb = (r: StatementTxn) => r.txn_type === 'DISBURSEMENT';
      const paid = (r: StatementTxn) => (isDisb(r) ? new Decimal(0) : D(r.amount));
      const disbursed = (r: StatementTxn) => (isDisb(r) ? D(r.principal) : new Decimal(0));
      const principal = (r: StatementTxn) => (isDisb(r) ? new Decimal(0) : D(r.principal).plus(D(r.prepaid_principal)));
      // Outside a disbursement, fee_tax is the tax on the foreclosure charge.
      const other = (r: StatementTxn) => (isDisb(r) ? new Decimal(0) : D(r.penal).plus(D(r.charges)).plus(D(r.foreclosure_charge)).plus(D(r.fee_tax)));
      const positive = (v: Decimal) => (v.gt(0) ? v : new Decimal(0));
      rows = lines.map((r) => `<tr>${lead(r)}<td>${particulars(c.L(`documents:loanTxn.${r.txn_type}`), r, [
        isDisb(r) ? note('documents:processingFee', D(r.fee).plus(D(r.fee_tax))) : '', note('documents:advance', positive(D(r.advance))),
      ])}</td><td class="num">${blankIfZero(disbursed(r))}</td><td class="num">${blankIfZero(paid(r))}</td><td class="num">${blankIfZero(principal(r))}</td>
        <td class="num">${blankIfZero(D(r.interest))}</td><td class="num">${blankIfZero(other(r))}</td><td class="num">${amt(D(r.principal_after))}</td></tr>`);
      cols = 9;
      if (lines.length) {
        totals = `<tr class="tot"><td colspan="3">${c.L('documents:periodTotal')}</td>${[disbursed, paid, principal, (r: StatementTxn) => D(r.interest), other]
          .map((f) => `<td class="num">${blankIfZero(sum(lines, f))}</td>`).join('')}<td></td></tr>`;
      }
    }

    const infoTable = `<table class="info">${info.map(([k, v]) => `<tr><td class="k">${c.L(k)}</td><td>${v}</td></tr>`).join('')}</table>`;
    const summaryTable = `<table class="sum"><tbody>${summary.map(([k, v]) => `<tr><td><b>${c.L(k)}</b></td><td class="num">${amt(v)}</td></tr>`).join('')}</tbody></table>`;
    const body = rows.length ? rows.join('') + totals : `<tr><td colspan="${cols}" class="muted">${c.L('documents:noTransactions')}</td></tr>`;
    const html = this.shell(
      `${this.header(c, c.L(title))}${infoTable}
       <p>${c.L('documents:period', { from: c.date(from), to: c.date(to) })}</p>${summaryTable}
       <table style="margin-top:8px"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
       <div class="foot">${c.L('documents:generatedOn', { date: c.date(today) })} · ${c.L('documents:computerGenerated')}</div>`,
      `.info{margin-bottom:8px}.info td{border:none;padding:1px 6px}.info .k{color:#444;width:30%}
       .sum{width:60%}.tot td{font-weight:700;background:#f8f9fa}`,
    );
    const prefix = kind === 'LOAN' ? 'loan' : kind.toLowerCase();
    return { buffer: await this.pdf.render(html), filename: `${prefix}-statement-${String(a.account_no).replace(/\W+/g, '-')}.pdf` };
  }

  /**
   * Agent collection receipt with a QR code linking to the public verification page: an A5 sheet, or one column on
   * a 58 mm / 80 mm thermal roll (Bluetooth receipt printers through the Android print service; Gujarati prints as
   * graphics, so the printer needs no Gujarati font). The wording is a configurable template, subject to review by
   * the society's auditor and legal advisor.
   */
  async agentReceipt(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    r: any,
    lang: DocLanguage | undefined,
    paper: ReceiptPaper = 'a5',
  ): Promise<{ buffer: Buffer; filename: string }> {
    if (!r.receipt_no) throw new AppError('AGENT_COLLECTION_NOT_PENDING', HttpStatus.CONFLICT, { status: r.status });
    const c = await this.context(lang);
    const both = (en: string | null | undefined, gu: string | null | undefined) =>
      c.langs.map((l) => (l === 'gu' && gu ? gu : en ?? '')).filter((v, i, arr) => v && arr.indexOf(v) === i).join(' / ');
    const qr = await QRCode.toDataURL(r.verifyUrl, { margin: 0, width: 160 });
    const amount = r.amount.toFixed(2);
    const lateFee = r.late_fee.toFixed(2);
    const totalAmount = new Decimal(amount).plus(lateFee).toFixed(2);
    const acc = r.account ?? {};
    const info: [string, string][] = [
      ['documents:receiptNo', esc(r.receipt_no)],
      ['documents:date', c.date(r.value_date)],
      ['documents:memberNo', esc(acc.memberNo ?? '')],
      ['documents:name', esc(both(acc.memberName, acc.memberNameGu))],
      ['documents:accountType', c.L(`documents:agentAccountType.${r.account_type}`)],
      ['documents:accountNo', esc(acc.accountNo ?? '')],
      ['documents:amountReceived', c.money(amount)],
      ...(lateFee !== '0.00' ? [['documents:lateFee', c.money(lateFee)] as [string, string]] : []),
      ['documents:totalReceived', `<b>${c.money(totalAmount)}</b>`],
      ['documents:paymentModeLabel', `${c.L(`documents:paymentMode.${r.payment_mode}`)}${r.payment_mode !== 'CASH' && r.payment_ref ? ` · ${esc(r.payment_ref)}` : ''}`],
      ['documents:collectedBy', `${esc(r.agent?.agent_code ?? '')} · ${esc(both(r.agent?.user?.full_name, r.agent?.user?.full_name_gu))}`],
      ['documents:branch', esc(both(r.branch?.name, r.branch?.name_gu))],
    ];
    // Signature from the agent's device: path data restricted to move/line commands (DB check), re-checked before inlining.
    const signature = typeof r.signature === 'string' && SIGNATURE_PATH.test(r.signature) && r.signature.length <= 20000
      ? `<div class="msig"><svg viewBox="0 0 ${SIGNATURE_BOX.width} ${SIGNATURE_BOX.height}" xmlns="http://www.w3.org/2000/svg"><path d="${r.signature}" fill="none" stroke="#111" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg><div class="muted">${c.L('documents:memberSignature')}</div></div>`
      : '';
    const html = this.shell(
      `${this.header(c, c.L('documents:agentReceipt'))}
       <div class="wrap"><table class="info">${info.map(([k, v]) => `<tr><td class="k">${c.L(k)}</td><td>${v}</td></tr>`).join('')}</table>
         <div class="qr"><img src="${qr}"><div class="muted">${c.L('documents:scanToVerify')}</div></div></div>
       ${signature}
       <p class="muted note">${c.L('documents:agentReceiptNote')}</p>
       <div class="foot">${c.L('documents:computerGenerated')}</div>`,
      paper === 'a5'
        ? `.wrap{display:flex;gap:10px;align-items:flex-start}.info td{border:none;padding:2px 6px}.info .k{color:#444;width:40%}
       .qr{text-align:center;width:40mm;flex:none}.qr img{width:34mm}.note{font-size:9px;margin-top:10px}
       .msig{margin-top:6px;width:50mm;text-align:center}.msig svg{width:50mm;height:20mm;border-bottom:1px solid #999}`
        : // Thermal roll: one column, black only, small logo; ~4 mm each side is outside most printers' print head.
          `body{font-size:${paper === '58mm' ? 9 : 10.5}px;padding:0 ${paper === '58mm' ? 3 : 4}mm 2mm;color:#000}
       .head{flex-direction:column;align-items:center;text-align:center;gap:2px;border-bottom:1px dashed #000;padding-bottom:4px;margin-bottom:4px}
       .head img{height:32px}.society{font-size:1.25em;color:#000}h2{font-size:1.15em}.muted{color:#000}
       .wrap{display:block}.info td{border:none;padding:1px 0;vertical-align:top}.info .k{width:42%;padding-right:4px}
       .qr{text-align:center;margin-top:6px;border-top:1px dashed #000;padding-top:6px}.qr img{width:${paper === '58mm' ? 26 : 32}mm}
       .msig{margin:6px auto 0;width:80%;text-align:center}.msig svg{width:100%;height:auto;border-bottom:1px solid #000}
       .note{font-size:0.85em;margin-top:6px}.foot{margin-top:4px;font-size:0.85em;color:#000;text-align:center}`,
    );
    const rollWidthMm = paper === '58mm' ? 58 : paper === '80mm' ? 80 : undefined;
    return {
      buffer: await this.pdf.render(html, rollWidthMm ? { rollWidthMm } : { format: 'A5' }),
      filename: `agent-receipt-${String(r.receipt_no).replace(/\W+/g, '-')}${rollWidthMm ? `-${paper}` : ''}.pdf`,
    };
  }

  /**
   * Counter receipt: one payment at the branch spread over one or more of the member's accounts, handed to the member.
   * A5 sheet or a 58 / 80 mm thermal roll, with a QR code for the public verification page.
   */
  async counterReceipt(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    r: any,
    lang: DocLanguage | undefined,
    paper: ReceiptPaper = 'a5',
  ): Promise<{ buffer: Buffer; filename: string }> {
    const c = await this.context(lang);
    const both = (en: string | null | undefined, gu: string | null | undefined) =>
      c.langs.map((l) => (l === 'gu' && gu ? gu : en ?? '')).filter((v, i, arr) => v && arr.indexOf(v) === i).join(' / ');
    const qr = await QRCode.toDataURL(r.verifyUrl, { margin: 0, width: 160 });
    const thermal = paper !== 'a5';
    const info: [string, string][] = [
      ['terms:receiptNumber', esc(r.receipt_no)],
      ['documents:date', c.date(r.value_date)],
      ['documents:memberNo', esc(r.member?.member_no ?? '')],
      ['documents:name', esc(both(r.member?.full_name, r.member?.full_name_gu))],
      ['documents:paymentModeLabel', c.L(`documents:paymentMode.${r.payment_mode}`)],
      ...(r.payment_mode !== 'CASH' && r.payment_ref ? [['documents:paymentReference', esc(r.payment_ref)] as [string, string]] : []),
      ['documents:branch', esc(both(r.branch?.name, r.branch?.name_gu))],
      ['documents:receivedBy', esc(r.created_by_name ?? '')],
      ...(r.remarks ? [['documents:remarksLabel', esc(r.remarks)] as [string, string]] : []),
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const lines: any[] = r.lines ?? [];
    const lineRows = lines.map((l) => {
      const product = l.account ? esc(both(l.account.product, l.account.productGu)) : '';
      const lateFee = new Decimal(l.late_fee.toString());
      const late = lateFee.gt(0) ? `<div class="muted">${c.L('documents:lateFee')}: ${c.money(lateFee.toFixed(2))}</div>` : '';
      const account = `${c.L(`documents:agentAccountType.${l.account_type}`)} <span class="nw">${esc(l.account?.accountNo ?? '')}</span>`;
      return thermal
        ? `<tr><td>${account}${late}</td><td class="num">${c.money(l.total)}</td></tr>`
        : `<tr><td class="num">${l.line_no}</td><td>${account}</td><td>${product}</td><td class="num">${c.money(new Decimal(l.amount.toString()).toFixed(2))}${late}</td><td class="num">${c.money(l.total)}</td></tr>`;
    });
    const totalAmount = new Decimal(r.total_amount.toString()).toFixed(2);
    const linesTable = thermal
      ? `<table class="lines"><tr><th>${c.L('documents:accountNo')}</th><th class="num">${c.L('documents:amountCol')}</th></tr>${lineRows.join('')}
           <tr class="tot"><td>${c.L('documents:totalReceived')}</td><td class="num">${c.money(totalAmount)}</td></tr></table>`
      : `<table class="lines"><tr><th>#</th><th>${c.L('documents:accountNo')}</th><th>${c.L('documents:scheme')}</th><th class="num">${c.L('documents:amountCol')}</th><th class="num">${c.L('documents:totalCol')}</th></tr>
           ${lineRows.join('')}
           <tr class="tot"><td colspan="4">${c.L('documents:totalReceived')}</td><td class="num">${c.money(totalAmount)}</td></tr></table>`;
    const html = this.shell(
      `${this.header(c, c.L('documents:counterReceipt'))}
       <div class="wrap"><table class="info">${info.map(([k, v]) => `<tr><td class="k">${c.L(k)}</td><td>${v}</td></tr>`).join('')}</table>
         ${thermal ? '' : `<div class="qr"><img src="${qr}"><div class="muted">${c.L('documents:scanToVerify')}</div></div>`}</div>
       ${linesTable}
       ${thermal ? `<div class="qr"><img src="${qr}"><div class="muted">${c.L('documents:scanToVerify')}</div></div>` : ''}
       <p class="muted note">${c.L('documents:counterReceiptNote')}</p>
       <div class="foot">${c.L('documents:computerGenerated')}</div>`,
      paper === 'a5'
        ? `.wrap{display:flex;gap:10px;align-items:flex-start}.info td{border:none;padding:2px 6px}.info .k{color:#444;width:40%}
       .qr{text-align:center;width:40mm;flex:none}.qr img{width:34mm}.lines{margin-top:8px}.lines .tot td{font-weight:700;background:#f8f9fa}
       .note{font-size:9px;margin-top:10px}`
        : `body{font-size:${paper === '58mm' ? 9 : 10.5}px;padding:0 ${paper === '58mm' ? 3 : 4}mm 2mm;color:#000}
       .head{flex-direction:column;align-items:center;text-align:center;gap:2px;border-bottom:1px dashed #000;padding-bottom:4px;margin-bottom:4px}
       .head img{height:32px}.society{font-size:1.25em;color:#000}h2{font-size:1.15em}.muted{color:#000}
       .wrap{display:block}.info td{border:none;padding:1px 0;vertical-align:top}.info .k{width:42%;padding-right:4px}
       .lines{margin-top:4px;border-top:1px dashed #000}.lines th,.lines td{border:none;padding:1px 0;background:none}.lines .tot td{font-weight:700;border-top:1px dashed #000}
       .qr{text-align:center;margin-top:6px;border-top:1px dashed #000;padding-top:6px}.qr img{width:${paper === '58mm' ? 26 : 32}mm}
       .note{font-size:0.85em;margin-top:6px}.foot{margin-top:4px;font-size:0.85em;color:#000;text-align:center}`,
    );
    const rollWidthMm = paper === '58mm' ? 58 : paper === '80mm' ? 80 : undefined;
    return {
      buffer: await this.pdf.render(html, rollWidthMm ? { rollWidthMm } : { format: 'A5' }),
      filename: `receipt-${String(r.receipt_no).replace(/\W+/g, '-')}${rollWidthMm ? `-${paper}` : ''}.pdf`,
    };
  }
}

type Amount = { toFixed(n: number): string };

/** One RD, FD or loan transaction row as the module's `txnRows` returns it; fields of the other kinds are absent. */
export interface StatementTxn {
  txn_type: string;
  value_date: Date;
  voucher_no: string;
  payment_ref: string | null;
  amount: Amount;
  balance_after?: Amount;
  late_fee?: Amount;
  penalty?: Amount;
  tds_amount?: Amount;
  recovery_amount?: Amount;
  payable_after?: Amount;
  principal?: Amount;
  interest?: Amount;
  penal?: Amount;
  charges?: Amount;
  advance?: Amount;
  prepaid_principal?: Amount;
  fee?: Amount;
  fee_tax?: Amount;
  foreclosure_charge?: Amount;
  principal_after?: Amount;
}

interface LoanScheduleLine {
  installment_no: number;
  due_date: Date;
  principal: { toFixed(n: number): string };
  interest: { toFixed(n: number): string };
  amount: { toFixed(n: number): string };
  closing: { toFixed(n: number): string };
}

interface FdPayoutLine {
  payout_no: number;
  payout_date: Date;
  interest: { toFixed(n: number): string };
}

interface RdScheduleLine {
  installmentNo: number;
  dueDate: string;
  amount: string;
  paidAmount: string;
  paidDate: string | null;
  status: string;
  lateFee: string;
}

interface RdLine {
  txn_type: string;
  amount: { toFixed(n: number): string };
  late_fee: { toFixed(n: number): string };
  penalty: { toFixed(n: number): string };
  balance_after: { toFixed(n: number): string };
  value_date: Date;
  voucher_no: string;
  payment_ref: string | null;
}

interface SavingsLine {
  txn_type: string;
  amount: { toFixed(): string };
  value_date: Date;
  voucher_no: string;
  payment_ref: string | null;
  interest_from_date: Date | null;
  interest_to_date: Date | null;
  running: string;
}
