import { HttpStatus, Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma, type ApprovalRequest, type LoanAccount } from '@prisma/client';
import Decimal from 'decimal.js';
import { classifyAsset, compareDates, daysBetween } from '@cssl/financial-engine';
import {
  compareRates,
  loanTermsSchema,
  type LoanAgreementInput,
  type LoanApplicationInput,
  type LoanAssessmentInput,
  type LoanDisbursementInput,
  type LoanDocumentInput,
  type LoanGuarantorInput,
  type LoanGuarantorQuery,
  type LoanListQuery,
  type LoanOverdueQuery,
  type LoanPreviewInput,
  type LoanProductInput,
  type LoanSecurityInput,
  type LoanSecurityQuery,
  type LoanTerms,
} from '@cssl/shared-validation';
import { fromDbDate, toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { AuditService } from '../audit/audit.service';
import { StorageService } from '../files/storage.service';
import { SettingsService } from '../settings/settings.service';
import { SocietyClock } from '../society/society-clock.service';
import { MembersService } from '../members/members.service';
import { LoanServicingService, type DisbursementPayload } from './loan-servicing.service';
import { ageOn, defaultFirstDueDate, monthlyEquivalent } from './loan-terms';

type Db = Tx | PrismaService;
type Category = LoanAccount['category'];

/** Statuses in which a loan is open (counts towards limits and blocks member closure). */
export const OPEN_LOAN_STATUSES = ['APPLIED', 'RECOMMENDED', 'SANCTIONED', 'ACTIVE'] as const;
const PRE_DISBURSEMENT = ['APPLIED', 'RECOMMENDED', 'SANCTIONED'];

const dec = (v: Prisma.Decimal | Decimal | string | null | undefined) => new Decimal(v === null || v === undefined ? 0 : v.toString());
const money = (v: { toFixed(n: number): string }) => v.toFixed(2);

export interface EligibilityCheck { code: string; passed: boolean; params?: Record<string, unknown> }

/**
 * Loans (rules Phase 8): products, origination (application → documents, guarantors and securities → eligibility →
 * assessment → recommendation → sanction approval → agreement → disbursement approval), queries and registers.
 * Money movements live in LoanServicingService.
 */
@Injectable()
export class LoansService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly clock: SocietyClock,
    private readonly members: MembersService,
    private readonly servicing: LoanServicingService,
    private readonly storage: StorageService,
  ) {}

  onModuleInit() {
    this.approvals.register('LOAN_SANCTION', {
      execute: (tx, req, checkerId) => this.executeSanction(tx, req, checkerId),
      onReject: async (tx, req, checkerId) => {
        const id = (req.payload as { accountId: string }).accountId;
        await tx.loanAccount.updateMany({ where: { id, status: 'RECOMMENDED' }, data: { status: 'REJECTED', updated_by: checkerId } });
      },
    });
  }

  terms(a: { terms: Prisma.JsonValue }): LoanTerms {
    return loanTermsSchema.parse(a.terms);
  }

  // ── Products ──────────────────────────────────────────────────────────────
  async products() {
    const rows = await this.prisma.loanProduct.findMany({ orderBy: { code: 'asc' }, include: { _count: { select: { accounts: true } } } });
    return rows.map(({ _count, ...s }) => ({ ...s, account_count: _count.accounts }));
  }

  async createProduct(p: Principal, dto: LoanProductInput) {
    if (await this.prisma.loanProduct.findUnique({ where: { code: dto.code } })) throw new AppError('LOAN_PRODUCT_CODE_EXISTS', HttpStatus.CONFLICT);
    const row = await this.prisma.loanProduct.create({
      data: {
        code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null, category: dto.category,
        status: dto.status, terms: dto.terms as Prisma.InputJsonValue, created_by: p.userId, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'loans.productCreate', entityType: 'LOAN_PRODUCT', entityId: row.id, after: row });
    return row;
  }

  /** Product edits apply to applications made afterwards; existing loans keep their snapshot (rules §7). */
  async updateProduct(p: Principal, id: string, dto: LoanProductInput) {
    const before = await this.prisma.loanProduct.findUnique({ where: { id }, include: { _count: { select: { accounts: true } } } });
    if (!before) throw notFound('loanProduct');
    if (before._count.accounts > 0 && (dto.code !== before.code || dto.category !== before.category)) {
      throw new AppError('IMMUTABLE_RECORD', HttpStatus.CONFLICT, { reason: 'PRODUCT_IN_USE' });
    }
    if (dto.code !== before.code && (await this.prisma.loanProduct.findUnique({ where: { code: dto.code } }))) {
      throw new AppError('LOAN_PRODUCT_CODE_EXISTS', HttpStatus.CONFLICT);
    }
    const after = await this.prisma.loanProduct.update({
      where: { id },
      data: {
        code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null, category: dto.category,
        status: dto.status, terms: dto.terms as Prisma.InputJsonValue, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'loans.productUpdate', entityType: 'LOAN_PRODUCT', entityId: id, before, after });
    return after;
  }

  /** Feature flags (setting `loan.features`): secured and gold products need the society to enable them. */
  async featureEnabled(db: Db, category: Category, asOf: string, branchId: string) {
    if (category === 'PERSONAL') return true;
    const f = await this.settings.find('loan.features', asOf, branchId, db === this.prisma ? undefined : (db as Tx));
    return category === 'GOLD' ? !!f?.goldLoansEnabled : !!f?.collateralLoansEnabled;
  }

  async features() {
    const today = await this.clock.today();
    return (await this.settings.find('loan.features', today)) ?? { goldLoansEnabled: false, collateralLoansEnabled: false };
  }

  async assetClasses() {
    const c = await this.settings.find('loan.classification', await this.clock.today());
    return (c?.buckets ?? []).map((b) => ({ code: b.code, label: b.label, label_gu: b.labelGu ?? null, npa: b.npa }));
  }

  private async activeProduct(db: Db, id: string, asOf: string, branchId: string) {
    const product = await db.loanProduct.findUnique({ where: { id } });
    if (!product || product.status !== 'ACTIVE') throw new AppError('LOAN_PRODUCT_INACTIVE', HttpStatus.UNPROCESSABLE_ENTITY);
    if (!(await this.featureEnabled(db, product.category, asOf, branchId))) {
      throw new AppError('LOAN_PRODUCT_DISABLED', HttpStatus.UNPROCESSABLE_ENTITY, { category: product.category });
    }
    return product;
  }

  /** Amount, installments and (when given) rate within the product terms. */
  private assertTerms(t: LoanTerms, amount: Decimal, installments: number, ratePercent?: string) {
    const violation = (params: Record<string, unknown>) => new AppError('LOAN_TERMS_VIOLATION', HttpStatus.UNPROCESSABLE_ENTITY, params);
    if (amount.lt(t.minAmount) || (t.maxAmount !== null && amount.gt(t.maxAmount))) {
      throw violation({ field: 'amount', min: money(new Decimal(t.minAmount)), max: t.maxAmount === null ? null : money(new Decimal(t.maxAmount)) });
    }
    if (installments < t.minInstallments || installments > t.maxInstallments) {
      throw violation({ field: 'installments', min: t.minInstallments, max: t.maxInstallments });
    }
    if (ratePercent !== undefined && (compareRates(ratePercent, t.minRatePercent) < 0 || compareRates(ratePercent, t.maxRatePercent) > 0)) {
      throw violation({ field: 'ratePercent', min: t.minRatePercent, max: t.maxRatePercent });
    }
  }

  async preview(p: Principal, dto: LoanPreviewInput) {
    this.access.assert(p, 'loans.apply', { branchId: dto.branchId });
    const product = await this.prisma.loanProduct.findUnique({ where: { id: dto.productId } });
    if (!product) throw notFound('loanProduct');
    const t = this.terms(product);
    const rate = dto.ratePercent ?? t.minRatePercent;
    this.assertTerms(t, new Decimal(dto.amount), dto.installments, rate);
    const firstDueDate = dto.firstDueDate ?? defaultFirstDueDate(t.repaymentFrequency, dto.disbursementDate);
    if (firstDueDate <= dto.disbursementDate) throw new AppError('LOAN_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'FIRST_DUE_DATE' });
    const plan = this.servicing.plan(t, {
      principal: money(new Decimal(dto.amount)), ratePercent: rate, installmentCount: dto.installments, disbursementDate: dto.disbursementDate,
      firstDueDate, calendar: await this.servicing.calendar(this.prisma, dto.branchId, dto.disbursementDate),
    });
    return { ...plan, ratePercent: rate, amount: money(new Decimal(dto.amount)) };
  }

  // ── Application ───────────────────────────────────────────────────────────
  private async nextApplicationNo(tx: Tx, branchId: string, date: string) {
    return (await tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number('LOAN_APPLICATION', ${branchId}::uuid, ${date}::date) AS n`)[0].n;
  }

  async apply(p: Principal, dto: LoanApplicationInput) {
    const member = await this.prisma.member.findUnique({ where: { id: dto.memberId } });
    if (!member) throw notFound('member');
    this.access.assert(p, 'loans.apply', { branchId: member.branch_id });
    if (member.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const today = await this.clock.today();
    if (dto.applicationDate > today) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'applicationDate', code: 'validation:futureDate' }]);
    }
    if (member.admission_date && dto.applicationDate < fromDbDate(member.admission_date)) {
      throw new AppError('LOAN_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'BEFORE_ADMISSION' });
    }
    const product = await this.activeProduct(this.prisma, dto.productId, today, member.branch_id);
    const t = this.terms(product);
    const amount = new Decimal(dto.requestedAmount);
    this.assertTerms(t, amount, dto.requestedInstallments);
    return this.prisma.tx(async (tx) => {
      const applicationNo = await this.nextApplicationNo(tx, member.branch_id, dto.applicationDate);
      const row = await tx.loanAccount.create({
        data: {
          application_no: applicationNo, member_id: member.id, branch_id: member.branch_id, product_id: product.id, category: product.category,
          terms: t as Prisma.InputJsonValue, application_date: toDbDate(dto.applicationDate), requested_amount: money(amount),
          requested_installments: dto.requestedInstallments, purpose: dto.purpose, remarks: dto.remarks ?? null, created_by: p.userId, updated_by: p.userId,
        },
      });
      await this.audit.record({ action: 'loans.apply', entityType: 'LOAN_ACCOUNT', entityId: row.id, branchId: member.branch_id, after: row });
      return row;
    });
  }

  private async loadFor(p: Principal, id: string, permission: string, statuses?: string[]) {
    const a = await this.prisma.loanAccount.findUnique({ where: { id } });
    if (!a) throw notFound('loanAccount');
    this.access.assert(p, permission, { branchId: a.branch_id });
    if (statuses && !statuses.includes(a.status)) throw new AppError('LOAN_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT, { from: a.status });
    return a;
  }

  // ── Guarantors ────────────────────────────────────────────────────────────
  async addGuarantor(p: Principal, id: string, dto: LoanGuarantorInput) {
    const a = await this.loadFor(p, id, 'loans.apply', ['APPLIED']);
    const t = this.terms(a);
    const invalid = (reason: string, params: Record<string, unknown> = {}) => new AppError('LOAN_GUARANTOR_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason, ...params });
    if (dto.guarantorMemberId === a.member_id) throw invalid('BORROWER');
    const g = await this.prisma.member.findUnique({ where: { id: dto.guarantorMemberId } });
    if (!g) throw notFound('member');
    if (g.status !== 'ACTIVE') throw invalid('MEMBER_NOT_ACTIVE');
    const active = await this.prisma.loanGuarantor.count({ where: { account_id: id, status: 'ACTIVE' } });
    if (active >= t.maxGuarantors) throw invalid('MAX_REACHED', { max: t.maxGuarantors });
    if (t.maxGuaranteesPerMember !== null) {
      const given = await this.prisma.loanGuarantor.count({
        where: { guarantor_member_id: g.id, status: 'ACTIVE', account: { status: { in: [...OPEN_LOAN_STATUSES] } } },
      });
      if (given >= t.maxGuaranteesPerMember) throw invalid('GUARANTEE_LIMIT', { max: t.maxGuaranteesPerMember });
    }
    const data = { consent_date: dto.consentDate ? toDbDate(dto.consentDate) : null, remarks: dto.remarks ?? null, status: 'ACTIVE' as const, released_date: null, updated_by: p.userId };
    const existing = await this.prisma.loanGuarantor.findUnique({ where: { account_id_guarantor_member_id: { account_id: id, guarantor_member_id: g.id } } });
    if (existing?.status === 'ACTIVE') throw invalid('DUPLICATE');
    const row = existing
      ? await this.prisma.loanGuarantor.update({ where: { id: existing.id }, data })
      : await this.prisma.loanGuarantor.create({ data: { ...data, account_id: id, guarantor_member_id: g.id, created_by: p.userId } });
    await this.audit.record({ action: 'loans.guarantorAdd', entityType: 'LOAN_ACCOUNT', entityId: id, branchId: a.branch_id, after: row });
    return row;
  }

  async removeGuarantor(p: Principal, id: string, guarantorId: string) {
    const a = await this.loadFor(p, id, 'loans.apply', ['APPLIED']);
    const row = await this.prisma.loanGuarantor.findFirst({ where: { id: guarantorId, account_id: id, status: 'ACTIVE' } });
    if (!row) throw notFound('loanGuarantor');
    const after = await this.prisma.loanGuarantor.update({ where: { id: guarantorId }, data: { status: 'REMOVED', updated_by: p.userId } });
    await this.audit.record({ action: 'loans.guarantorRemove', entityType: 'LOAN_ACCOUNT', entityId: id, branchId: a.branch_id, before: row, after });
    return after;
  }

  // ── Securities ────────────────────────────────────────────────────────────
  private async assertLoanFile(p: Principal, fileId: string) {
    await this.storage.assertAttachable(fileId, 'loan-document', p.userId);
  }

  async addSecurity(p: Principal, id: string, dto: LoanSecurityInput) {
    const a = await this.loadFor(p, id, 'loans.apply', ['APPLIED']);
    if (a.category === 'PERSONAL') throw new AppError('LOAN_SECURITY_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'CATEGORY' });
    if (a.category === 'GOLD' && dto.securityType !== 'GOLD') throw new AppError('LOAN_SECURITY_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'TYPE' });
    if (dto.fileId) await this.assertLoanFile(p, dto.fileId);
    const row = await this.prisma.loanCollateral.create({
      data: {
        account_id: id, security_type: dto.securityType, description: dto.description, reference_no: dto.referenceNo ?? null,
        value: money(new Decimal(dto.value)), valuation_date: toDbDate(dto.valuationDate), valuer_name: dto.valuerName ?? null,
        gross_weight_grams: dto.grossWeightGrams ?? null, net_weight_grams: dto.netWeightGrams ?? null, purity_karat: dto.purityKarat ?? null,
        file_id: dto.fileId ?? null, remarks: dto.remarks ?? null, created_by: p.userId, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'loans.securityAdd', entityType: 'LOAN_ACCOUNT', entityId: id, branchId: a.branch_id, after: row });
    return row;
  }

  async removeSecurity(p: Principal, id: string, securityId: string) {
    const a = await this.loadFor(p, id, 'loans.apply', ['APPLIED']);
    const row = await this.prisma.loanCollateral.findFirst({ where: { id: securityId, account_id: id, status: 'ACTIVE' } });
    if (!row) throw notFound('loanSecurity');
    const after = await this.prisma.loanCollateral.update({ where: { id: securityId }, data: { status: 'REMOVED', updated_by: p.userId } });
    await this.audit.record({ action: 'loans.securityRemove', entityType: 'LOAN_ACCOUNT', entityId: id, branchId: a.branch_id, before: row, after });
    return after;
  }

  // ── Documents (maker-checker verification) ────────────────────────────────
  async addDocument(p: Principal, id: string, dto: LoanDocumentInput) {
    const a = await this.loadFor(p, id, 'loans.apply', PRE_DISBURSEMENT);
    await this.assertLoanFile(p, dto.fileId);
    return this.prisma.loanDocument.create({
      data: { account_id: a.id, document_type: dto.documentType, file_id: dto.fileId, remarks: dto.remarks ?? null, uploaded_by: p.userId },
    });
  }

  async verifyDocument(p: Principal, id: string, docId: string, status: 'VERIFIED' | 'REJECTED', remarks?: string | null) {
    const a = await this.loadFor(p, id, 'loans.documents.verify');
    const doc = await this.prisma.loanDocument.findFirst({ where: { id: docId, account_id: id } });
    if (!doc) throw notFound('loanDocument');
    // Maker-checker: the uploader cannot verify their own upload.
    if (doc.uploaded_by === p.userId) throw new AppError('MAKER_CANNOT_CHECK', HttpStatus.FORBIDDEN);
    if (doc.status !== 'PENDING') throw new AppError('IMMUTABLE_RECORD', HttpStatus.CONFLICT, { reason: 'ALREADY_VERIFIED' });
    const after = await this.prisma.loanDocument.update({
      where: { id: docId },
      data: { status, verified_by: p.userId, verified_at: new Date(), verification_remarks: remarks ?? null },
    });
    await this.audit.record({ action: 'loans.documentVerify', entityType: 'LOAN_DOCUMENT', entityId: docId, branchId: a.branch_id, before: doc, after });
    return after;
  }

  // ── Eligibility ───────────────────────────────────────────────────────────
  /**
   * Eligibility checks for the terms going for sanction (the assessment, else the request). Every check is listed
   * with its outcome; a loan can be recommended and sanctioned only when all pass.
   */
  async eligibility(db: Db, a: LoanAccount): Promise<{ eligible: boolean; checks: EligibilityCheck[] }> {
    const t = this.terms(a);
    const today = await this.clock.today();
    const member = await db.member.findUniqueOrThrow({ where: { id: a.member_id } });
    const amount = a.loan_amount ? dec(a.loan_amount) : dec(a.requested_amount);
    const installments = a.installment_count ?? a.requested_installments;
    const checks: EligibilityCheck[] = [];
    const add = (code: string, passed: boolean, params?: Record<string, unknown>) => checks.push({ code, passed, ...(params ? { params } : {}) });

    add('PRODUCT_ENABLED', await this.featureEnabled(db, a.category, today, a.branch_id), { category: a.category });
    add('MEMBER_ACTIVE', member.status === 'ACTIVE', { status: member.status });
    const age = ageOn(fromDbDate(member.birth_date), today);
    add('AGE', age >= t.minAgeYears && (t.maxAgeYears === null || age <= t.maxAgeYears), { age, min: t.minAgeYears, max: t.maxAgeYears });
    const days = member.admission_date ? daysBetween(fromDbDate(member.admission_date), today) : 0;
    add('MEMBERSHIP_PERIOD', days >= t.minMembershipDays, { days, min: t.minMembershipDays });
    if (t.maxActiveLoans !== null) {
      const others = await db.loanAccount.count({ where: { member_id: a.member_id, id: { not: a.id }, status: { in: [...OPEN_LOAN_STATUSES] } } });
      add('ACTIVE_LOANS', others <= t.maxActiveLoans, { count: others, max: t.maxActiveLoans });
    }
    add('AMOUNT_RANGE', amount.gte(t.minAmount) && (t.maxAmount === null || amount.lte(t.maxAmount)), {
      amount: money(amount), min: money(new Decimal(t.minAmount)), max: t.maxAmount === null ? null : money(new Decimal(t.maxAmount)),
    });
    add('TENURE_RANGE', installments >= t.minInstallments && installments <= t.maxInstallments, { installments, min: t.minInstallments, max: t.maxInstallments });
    if (a.interest_rate !== null) {
      const rate = a.interest_rate.toString();
      add('RATE_RANGE', compareRates(rate, t.minRatePercent) >= 0 && compareRates(rate, t.maxRatePercent) <= 0, { rate, min: t.minRatePercent, max: t.maxRatePercent });
    }
    if (t.shareMultipleLimit !== null) {
      const holding = await this.members.shareHolding(db, a.member_id);
      const limit = new Decimal(holding.amount).mul(t.shareMultipleLimit);
      add('SHARE_MULTIPLE', amount.lte(limit), { shareCapital: holding.amount, multiple: t.shareMultipleLimit, limit: money(limit) });
    }
    if (t.maxRepaymentToIncomePercent !== null) {
      if (a.monthly_income === null || a.interest_rate === null) {
        add('REPAYMENT_CAPACITY', false, { reason: 'NOT_ASSESSED' });
      } else {
        const income = dec(a.monthly_income);
        const plan = this.servicing.plan(t, {
          principal: money(amount), ratePercent: a.interest_rate.toString(), installmentCount: installments, disbursementDate: today,
          firstDueDate: defaultFirstDueDate(t.repaymentFrequency, today), calendar: { weeklyOffDays: [], holidays: [], extraWorkingDays: [] },
        });
        const monthly = monthlyEquivalent(t.repaymentFrequency, new Decimal(plan.installmentAmount)).plus(dec(a.other_monthly_obligations));
        const ratio = income.isZero() ? null : monthly.div(income).mul(100).toDecimalPlaces(2);
        add('REPAYMENT_CAPACITY', ratio !== null && ratio.lte(t.maxRepaymentToIncomePercent), {
          ratioPercent: ratio === null ? null : ratio.toFixed(2), max: t.maxRepaymentToIncomePercent, monthlyRepayment: money(monthly),
        });
      }
    }
    if (t.minGuarantors > 0 || t.maxGuarantors > 0) {
      const guarantors = await db.loanGuarantor.findMany({ where: { account_id: a.id, status: 'ACTIVE' }, include: { guarantor: { select: { status: true } } } });
      const allActive = guarantors.every((g) => g.guarantor.status === 'ACTIVE');
      add('GUARANTORS', guarantors.length >= t.minGuarantors && guarantors.length <= t.maxGuarantors && allActive, {
        count: guarantors.length, min: t.minGuarantors, max: t.maxGuarantors,
      });
    }
    if (a.category !== 'PERSONAL') {
      const securities = await db.loanCollateral.findMany({ where: { account_id: a.id, status: 'ACTIVE' } });
      const value = securities.reduce((s, c) => s.plus(dec(c.value)), new Decimal(0));
      const ltv = t.maxLoanToValuePercent ?? '0';
      const limit = value.mul(ltv).div(100).toDecimalPlaces(2, Decimal.ROUND_DOWN);
      const typeOk = a.category !== 'GOLD' || securities.every((c) => c.security_type === 'GOLD');
      add('SECURITY', securities.length > 0 && typeOk && amount.lte(limit), { value: money(value), maxLtvPercent: ltv, limit: money(limit) });
    }
    if (t.requiredDocuments.length) {
      const verified = new Set(
        (await db.loanDocument.findMany({ where: { account_id: a.id, status: 'VERIFIED' }, select: { document_type: true } })).map((d) => d.document_type as string),
      );
      const missing = t.requiredDocuments.filter((d) => !verified.has(d));
      add('DOCUMENTS', missing.length === 0, { missing });
    }
    return { eligible: checks.every((c) => c.passed), checks };
  }

  // ── Assessment, recommendation, sanction ─────────────────────────────────
  async assess(p: Principal, id: string, dto: LoanAssessmentInput) {
    const a = await this.loadFor(p, id, 'loans.assess', ['APPLIED']);
    const t = this.terms(a);
    this.assertTerms(t, new Decimal(dto.recommendedAmount), dto.recommendedInstallments, dto.recommendedRatePercent);
    const after = await this.prisma.loanAccount.update({
      where: { id },
      data: {
        monthly_income: money(new Decimal(dto.monthlyIncome)), other_monthly_obligations: money(new Decimal(dto.otherMonthlyObligations)),
        risk_grade: dto.riskGrade, assessment_remarks: dto.remarks, assessed_by: p.userId, assessed_at: new Date(),
        loan_amount: money(new Decimal(dto.recommendedAmount)), interest_rate: dto.recommendedRatePercent, installment_count: dto.recommendedInstallments,
        updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'loans.assess', entityType: 'LOAN_ACCOUNT', entityId: id, branchId: a.branch_id, before: a, after });
    return after;
  }

  /** Recommend for sanction: needs the assessment and every eligibility check passing; submits LOAN_SANCTION. */
  async recommend(p: Principal, id: string, remarks: string | null | undefined) {
    const a = await this.loadFor(p, id, 'loans.assess', ['APPLIED']);
    if (!a.risk_grade || !a.loan_amount) throw new AppError('LOAN_ASSESSMENT_REQUIRED', HttpStatus.UNPROCESSABLE_ENTITY);
    const e = await this.eligibility(this.prisma, a);
    if (!e.eligible) throw new AppError('LOAN_NOT_ELIGIBLE', HttpStatus.UNPROCESSABLE_ENTITY, { failed: e.checks.filter((c) => !c.passed).map((c) => c.code) });
    const member = await this.prisma.member.findUniqueOrThrow({ where: { id: a.member_id } });
    const product = await this.prisma.loanProduct.findUniqueOrThrow({ where: { id: a.product_id } });
    return this.prisma.tx(async (tx) => {
      const moved = await tx.loanAccount.updateMany({
        where: { id, status: 'APPLIED' },
        data: { status: 'RECOMMENDED', recommended_by: p.userId, recommended_at: new Date(), updated_by: p.userId },
      });
      if (moved.count !== 1) throw new AppError('LOAN_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT);
      return this.approvals.submit(tx, p, {
        actionCode: 'LOAN_SANCTION',
        entityType: 'LOAN_ACCOUNT',
        entityId: id,
        branchId: a.branch_id,
        amount: money(dec(a.loan_amount)),
        payload: { accountId: id },
        summary: {
          applicationNo: a.application_no, memberNo: member.member_no, name: member.full_name, product: product.code, amount: money(dec(a.loan_amount)),
          ratePercent: a.interest_rate?.toString() ?? null, installments: a.installment_count, riskGrade: a.risk_grade, purpose: a.purpose,
        },
        remarks,
      });
    });
  }

  /** Approval: eligibility is checked again on the day of sanction. */
  private async executeSanction(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const id = (req.payload as { accountId: string }).accountId;
    await tx.$queryRaw`SELECT id FROM cssl_loan_accounts WHERE id = ${id}::uuid FOR UPDATE`;
    const a = await tx.loanAccount.findUniqueOrThrow({ where: { id } });
    if (a.status !== 'RECOMMENDED') throw new AppError('LOAN_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT, { from: a.status, to: 'SANCTIONED' });
    const e = await this.eligibility(tx, a);
    if (!e.eligible) throw new AppError('LOAN_NOT_ELIGIBLE', HttpStatus.UNPROCESSABLE_ENTITY, { failed: e.checks.filter((c) => !c.passed).map((c) => c.code) });
    const today = await this.clock.today();
    await tx.loanAccount.update({
      where: { id },
      data: { status: 'SANCTIONED', sanction_date: toDbDate(today), sanction_approval_id: req.id, updated_by: checkerId ?? req.maker_id },
    });
    return { sanctionDate: today };
  }

  async recordAgreement(p: Principal, id: string, dto: LoanAgreementInput) {
    const a = await this.loadFor(p, id, 'loans.apply', ['SANCTIONED']);
    const today = await this.clock.today();
    if (dto.agreementDate > today) throw new AppError('LOAN_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'FUTURE' });
    if (dto.agreementDate < fromDbDate(a.sanction_date!)) throw new AppError('LOAN_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'BEFORE_SANCTION' });
    const after = await this.prisma.loanAccount.update({
      where: { id },
      data: { agreement_date: toDbDate(dto.agreementDate), agreement_no: dto.agreementNo ?? null, remarks: dto.remarks ?? a.remarks, updated_by: p.userId },
    });
    await this.audit.record({ action: 'loans.agreement', entityType: 'LOAN_ACCOUNT', entityId: id, branchId: a.branch_id, before: a, after });
    return after;
  }

  /** Withdraw an application (APPLIED) or a sanctioned loan that will not be disbursed. */
  async cancel(p: Principal, id: string, reason: string) {
    const a = await this.loadFor(p, id, 'loans.apply', ['APPLIED', 'SANCTIONED']);
    const pending = await this.prisma.approvalRequest.count({ where: { entity_type: 'LOAN_ACCOUNT', entity_id: id, status: 'PENDING' } });
    if (pending) throw new AppError('APPROVAL_PENDING_EXISTS', HttpStatus.CONFLICT);
    const after = await this.prisma.tx(async (tx) => {
      const row = await tx.loanAccount.update({ where: { id }, data: { status: 'CANCELLED', status_reason: reason, updated_by: p.userId } });
      await tx.loanGuarantor.updateMany({ where: { account_id: id, status: 'ACTIVE' }, data: { status: 'REMOVED', updated_by: p.userId } });
      await tx.loanCollateral.updateMany({ where: { account_id: id, status: 'ACTIVE' }, data: { status: 'REMOVED', updated_by: p.userId } });
      return row;
    });
    await this.audit.record({ action: 'loans.cancel', entityType: 'LOAN_ACCOUNT', entityId: id, branchId: a.branch_id, before: a, after });
    return after;
  }

  // ── Disbursement request (executed by LoanServicingService) ───────────────
  async requestDisbursement(p: Principal, id: string, dto: LoanDisbursementInput) {
    const a0 = await this.prisma.loanAccount.findUnique({ where: { id } });
    if (!a0) throw notFound('loanAccount');
    this.access.assert(p, 'loans.disburse', { branchId: a0.branch_id, amount: a0.loan_amount ? money(a0.loan_amount) : undefined });
    const a = a0;
    if (a.status !== 'SANCTIONED') throw new AppError('LOAN_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT, { from: a.status, to: 'ACTIVE' });
    if (!a.agreement_date) throw new AppError('LOAN_AGREEMENT_REQUIRED', HttpStatus.UNPROCESSABLE_ENTITY);
    const today = await this.clock.today();
    const bad = (reason: string) => new AppError('LOAN_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason });
    if (dto.disbursementDate > today) throw bad('FUTURE');
    if (dto.disbursementDate < fromDbDate(a.agreement_date)) throw bad('BEFORE_AGREEMENT');
    const t = this.terms(a);
    const firstDueDate = dto.firstDueDate ?? defaultFirstDueDate(t.repaymentFrequency, dto.disbursementDate);
    if (compareDates(firstDueDate, dto.disbursementDate) <= 0) throw bad('FIRST_DUE_DATE');
    const plan = this.servicing.plan(t, {
      principal: money(dec(a.loan_amount)), ratePercent: a.interest_rate!.toString(), installmentCount: a.installment_count!,
      disbursementDate: dto.disbursementDate, firstDueDate, calendar: await this.servicing.calendar(this.prisma, a.branch_id, dto.disbursementDate),
    });
    if (new Decimal(plan.netDisbursed).lte(0)) throw new AppError('LOAN_TERMS_VIOLATION', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'processingFee' });
    const member = await this.prisma.member.findUniqueOrThrow({ where: { id: a.member_id } });
    const payload: DisbursementPayload = { accountId: id, disbursementDate: dto.disbursementDate, firstDueDate, payment: dto.payment, remarks: dto.remarks ?? null };
    return this.prisma.tx((tx) =>
      this.approvals.submit(tx, p, {
        actionCode: 'LOAN_DISBURSEMENT',
        entityType: 'LOAN_ACCOUNT',
        entityId: id,
        branchId: a.branch_id,
        amount: money(dec(a.loan_amount)),
        payload: payload as unknown as Record<string, unknown>,
        summary: {
          applicationNo: a.application_no, memberNo: member.member_no, name: member.full_name, amount: money(dec(a.loan_amount)),
          processingFee: plan.processingFee, tax: plan.feeTax, netDisbursed: plan.netDisbursed, installmentAmount: plan.installmentAmount,
          installments: a.installment_count, firstDueDate: plan.firstDueDate, maturityDate: plan.maturityDate, disbursementDate: dto.disbursementDate,
          paymentMode: dto.payment.paymentMode,
        },
        remarks: dto.remarks,
      }),
    );
  }

  // ── Queries ───────────────────────────────────────────────────────────────
  private readonly rowSelect = {
    id: true, application_no: true, account_no: true, status: true, category: true, application_date: true, requested_amount: true,
    loan_amount: true, interest_rate: true, installment_count: true, disbursement_date: true, maturity_date: true, principal_outstanding: true,
    dpd: true, asset_class: true, branch_id: true, closure_type: true,
    member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true } },
    product: { select: { id: true, code: true, name: true, name_gu: true } },
  } satisfies Prisma.LoanAccountSelect;

  async list(p: Principal, q: LoanListQuery) {
    const term = q.q?.trim();
    const where: Prisma.LoanAccountWhereInput = {
      ...this.access.branchWhere(p, 'loans.view', q.branchId),
      ...(q.productId ? { product_id: q.productId } : {}),
      ...(q.memberId ? { member_id: q.memberId } : {}),
      ...(q.status ? { status: q.status as LoanAccount['status'] } : {}),
      ...(q.assetClass ? { asset_class: q.assetClass } : {}),
      ...(term
        ? {
            OR: [
              { account_no: { contains: term, mode: 'insensitive' } },
              { application_no: { contains: term, mode: 'insensitive' } },
              { member: { member_no: { contains: term, mode: 'insensitive' } } },
              { member: { name_search: { contains: term.toLowerCase().replace(/\s+/g, ' ') } } },
              { member: { full_name_gu: { contains: term } } },
              { member: { mobile: { contains: term } } },
            ],
          }
        : {}),
    };
    const [data, total] = await Promise.all([
      this.prisma.loanAccount.findMany({ where, orderBy: [{ created_at: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, select: this.rowSelect }),
      this.prisma.loanAccount.count({ where }),
    ]);
    return { data, total, page: q.page, pageSize: q.pageSize };
  }

  async get(p: Principal, id: string) {
    const a = await this.prisma.loanAccount.findUnique({
      where: { id },
      include: {
        member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true, status: true, branch_id: true, birth_date: true } },
        product: { select: { id: true, code: true, name: true, name_gu: true, category: true } },
        guarantors: {
          orderBy: { created_at: 'asc' },
          include: { guarantor: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true, status: true } } },
        },
        collaterals: { orderBy: { created_at: 'asc' } },
        documents: { orderBy: { uploaded_at: 'asc' } },
        charges: { orderBy: { charge_date: 'asc' } },
        revisions: { orderBy: { revision: 'asc' } },
        classifications: { orderBy: { created_at: 'asc' } },
      },
    });
    if (!a) throw notFound('loanAccount');
    this.access.assert(p, 'loans.view', { branchId: a.branch_id });
    const today = await this.clock.today();
    const [branch, pending, installments] = await Promise.all([
      this.prisma.branch.findUnique({ where: { id: a.branch_id }, select: { id: true, code: true, name: true, name_gu: true } }),
      this.prisma.approvalRequest.findMany({
        where: { entity_type: 'LOAN_ACCOUNT', entity_id: id, status: 'PENDING' },
        select: { id: true, action_code: true, created_at: true, summary: true },
      }),
      this.prisma.loanInstallment.findMany({ where: { account_id: id, revision: a.schedule_revision }, orderBy: { installment_no: 'asc' } }),
    ]);
    const eligibility = PRE_DISBURSEMENT.includes(a.status) ? await this.eligibility(this.prisma, a) : null;
    let position = null;
    let foreclosure: unknown = null;
    if (a.status === 'ACTIVE') {
      position = await this.servicing.position(this.prisma, a, today);
      try {
        foreclosure = this.servicing.quote(await this.servicing.context(this.prisma, a), today);
      } catch (e) {
        foreclosure = { unavailable: e instanceof AppError ? { code: e.code, params: e.params } : { code: 'CALCULATION_FAILED' } };
      }
    }
    return { ...a, branch, pendingApprovals: pending, installments, eligibility, position, foreclosure };
  }

  async schedule(p: Principal, id: string, revision?: number) {
    const a = await this.prisma.loanAccount.findUnique({ where: { id } });
    if (!a) throw notFound('loanAccount');
    this.access.assert(p, 'loans.view', { branchId: a.branch_id });
    return this.prisma.loanInstallment.findMany({ where: { account_id: id, revision: revision ?? a.schedule_revision }, orderBy: { installment_no: 'asc' } });
  }

  async transactions(p: Principal, id: string) {
    const a = await this.prisma.loanAccount.findUnique({ where: { id } });
    if (!a) throw notFound('loanAccount');
    this.access.assert(p, 'loans.view', { branchId: a.branch_id });
    return this.txnRows(id);
  }

  txnRows(accountId: string) {
    return this.prisma.$queryRaw<
      {
        id: string; txn_type: string; value_date: Date; amount: Prisma.Decimal; principal: Prisma.Decimal; interest: Prisma.Decimal; penal: Prisma.Decimal;
        charges: Prisma.Decimal; advance: Prisma.Decimal; prepaid_principal: Prisma.Decimal; fee: Prisma.Decimal; foreclosure_charge: Prisma.Decimal;
        fee_tax: Prisma.Decimal; principal_after: Prisma.Decimal; payment_mode: string | null; payment_ref: string | null; remarks: string | null;
        voucher_id: string; voucher_no: string; posted_at: Date;
      }[]
    >`
      SELECT t.id, t.txn_type::text AS txn_type, t.value_date, t.amount, t.principal, t.interest, t.penal, t.charges, t.advance, t.prepaid_principal,
             t.fee, t.foreclosure_charge, t.fee_tax, t.principal_after, t.payment_mode::text AS payment_mode, t.payment_ref, t.remarks,
             t.voucher_id, v.voucher_no, t.posted_at
        FROM cssl_loan_transactions t JOIN cssl_accounting_vouchers v ON v.id = t.voucher_id
       WHERE t.account_id = ${accountId}::uuid
       ORDER BY t.value_date, t.posted_at`;
  }

  // ── Reports ───────────────────────────────────────────────────────────────
  /**
   * Overdue and asset-classification report, computed live from the engine as of a date: every active loan with its
   * DPD, overdue amounts, penal and charges due and its bucket, plus totals per bucket.
   */
  async overdueReport(p: Principal, q: LoanOverdueQuery) {
    const asOf = q.asOf ?? (await this.clock.today());
    if (q.branchId) this.access.assert(p, 'loans.view', { branchId: q.branchId });
    const accounts = await this.prisma.loanAccount.findMany({
      where: {
        ...this.access.branchWhere(p, 'loans.view', q.branchId),
        ...(q.productId ? { product_id: q.productId } : {}),
        status: 'ACTIVE',
        disbursement_date: { lte: toDbDate(asOf) },
      },
      orderBy: { account_no: 'asc' },
      include: {
        member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true } },
        product: { select: { id: true, code: true, name: true, name_gu: true } },
      },
    });
    const buckets = (await this.settings.get('loan.classification', asOf)).buckets;
    const totals = new Map(buckets.map((b) => [b.code, { ...b, count: 0, outstanding: new Decimal(0), overdue: new Decimal(0) }]));
    const rows = [];
    for (const a of accounts) {
      const pos = await this.servicing.position(this.prisma, a, asOf);
      const assetClass = classifyAsset(pos.dpd, buckets);
      const outstanding = dec(a.principal_outstanding);
      const overdue = new Decimal(pos.overduePrincipal).plus(pos.overdueInterest);
      const bucket = totals.get(assetClass)!;
      bucket.count++;
      bucket.outstanding = bucket.outstanding.plus(outstanding);
      bucket.overdue = bucket.overdue.plus(overdue);
      rows.push({
        accountId: a.id, accountNo: a.account_no, member: a.member, product: a.product, branchId: a.branch_id, principalOutstanding: money(outstanding),
        dpd: pos.dpd, overduePrincipal: pos.overduePrincipal, overdueInterest: pos.overdueInterest, penalDue: pos.penalDue, chargesDue: pos.chargesDue,
        advanceBalance: pos.advanceBalance, assetClass, nextDueDate: pos.nextDueDate,
      });
    }
    rows.sort((x, y) => y.dpd - x.dpd);
    const summary = [...totals.values()]
      .sort((x, y) => x.minDpd - y.minDpd)
      .map((b) => ({ code: b.code, label: b.label, labelGu: b.labelGu ?? null, minDpd: b.minDpd, npa: b.npa, count: b.count, outstanding: money(b.outstanding), overdue: money(b.overdue) }));
    const npa = summary.filter((s) => s.npa).reduce((s, b) => s.plus(b.outstanding), new Decimal(0));
    const total = summary.reduce((s, b) => s.plus(b.outstanding), new Decimal(0));
    return {
      asOf, rows, summary, totalOutstanding: money(total), npaOutstanding: money(npa),
      npaPercent: total.isZero() ? '0.00' : npa.div(total).mul(100).toFixed(2),
    };
  }

  /** Guarantor register: who guarantees which loan (active by default). */
  async guarantorRegister(p: Principal, q: LoanGuarantorQuery) {
    if (q.branchId) this.access.assert(p, 'loans.view', { branchId: q.branchId });
    return this.prisma.loanGuarantor.findMany({
      where: {
        account: { ...this.access.branchWhere(p, 'loans.view', q.branchId) },
        ...(q.memberId ? { guarantor_member_id: q.memberId } : {}),
        status: (q.status as 'ACTIVE' | 'RELEASED' | 'REMOVED' | undefined) ?? 'ACTIVE',
      },
      orderBy: [{ created_at: 'desc' }],
      take: 1000,
      include: {
        guarantor: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true } },
        account: {
          select: {
            id: true, application_no: true, account_no: true, status: true, loan_amount: true, requested_amount: true, principal_outstanding: true, dpd: true,
            member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true } },
          },
        },
      },
    });
  }

  /** Security register: collateral held against loans (active by default). */
  async securityRegister(p: Principal, q: LoanSecurityQuery) {
    if (q.branchId) this.access.assert(p, 'loans.view', { branchId: q.branchId });
    const rows = await this.prisma.loanCollateral.findMany({
      where: {
        account: { ...this.access.branchWhere(p, 'loans.view', q.branchId) },
        status: (q.status as 'ACTIVE' | 'RELEASED' | 'REMOVED' | undefined) ?? 'ACTIVE',
        ...(q.securityType ? { security_type: q.securityType as 'GOLD' } : {}),
      },
      orderBy: [{ created_at: 'desc' }],
      take: 1000,
      include: {
        account: {
          select: {
            id: true, application_no: true, account_no: true, status: true, loan_amount: true, principal_outstanding: true,
            member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true } },
          },
        },
      },
    });
    const totalValue = rows.reduce((s, r) => s.plus(dec(r.value)), new Decimal(0));
    return { rows, totalValue: money(totalValue) };
  }

  /** Open loans and active guarantees (for the member page and member closure). */
  async openLoanCount(db: Db, memberId: string) {
    return db.loanAccount.count({ where: { member_id: memberId, status: { in: [...OPEN_LOAN_STATUSES] } } });
  }

  // ── Documents ─────────────────────────────────────────────────────────────
  async documentData(p: Principal, id: string, doc: string) {
    const data = await this.get(p, id);
    const ok =
      (doc === 'sanction-letter' && !!data.sanction_date) ||
      (doc === 'agreement' && !!data.agreement_date) ||
      (doc === 'closure-certificate' && data.status === 'CLOSED');
    if (!ok) throw new AppError('LOAN_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT, { document: doc, status: data.status });
    const guarantorsActive = data.guarantors.filter((g) => g.status !== 'REMOVED');
    return { ...data, guarantors: guarantorsActive };
  }
}
