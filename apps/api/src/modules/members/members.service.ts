import { HttpStatus, Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma, type ApprovalRequest, type Member } from '@prisma/client';
import Decimal from 'decimal.js';
import type {
  MemberCreateInput,
  MemberDocumentMetaInput,
  MemberStatusChangeInput,
  MemberUpdateInput,
  MembershipRules,
  NomineeInput,
  ShareTxnInput,
} from '@cssl/shared-validation';
import { fromDbDate, toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { SocietyClock } from '../society/society-clock.service';
import { PostingService, PaymentModeInput } from '../accounting/posting.service';
import { FieldCrypto } from '../files/crypto.service';

type Payment = { paymentMode: PaymentModeInput; bankAccountId?: string | null; paymentRef?: string | null };

interface AdmissionPayload {
  memberId: string;
  shareCount: number;
  faceValue: string;
  admissionFee: string;
  membershipFee: string;
  payment: Payment;
}

interface StatusPayload {
  memberId: string;
  action: MemberStatusChangeInput['action'];
  effectiveDate: string;
  reason: string;
  toBranchId?: string | null;
  refund?: Payment | null;
}

interface SharePayload {
  memberId: string;
  txnType: 'ADDITIONAL' | 'REFUND';
  shareCount: number;
  faceValue: string;
  valueDate: string;
  payment: Payment;
}

const ALLOWED_TRANSITIONS: Record<MemberStatusChangeInput['action'], Member['status'][]> = {
  SUSPEND: ['ACTIVE'],
  REACTIVATE: ['SUSPENDED'],
  TRANSFER: ['ACTIVE'],
  CLOSE: ['ACTIVE', 'SUSPENDED'],
  MARK_DECEASED: ['ACTIVE', 'SUSPENDED'],
};

const normName = (s: string) => s.toLowerCase().normalize('NFKC').replace(/\s+/g, ' ').trim();

export function ageOn(birthIso: string, onIso: string): number {
  const [by, bm, bd] = birthIso.split('-').map(Number);
  const [y, m, d] = onIso.split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

@Injectable()
export class MembersService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly clock: SocietyClock,
    private readonly posting: PostingService,
    private readonly crypto: FieldCrypto,
  ) {}

  onModuleInit() {
    this.approvals.register('MEMBER_ADMISSION', {
      execute: (tx, req, checkerId) => this.executeAdmission(tx, req, checkerId),
      onReject: async (tx, req, checkerId) => {
        const p = req.payload as unknown as AdmissionPayload;
        await tx.member.update({ where: { id: p.memberId }, data: { status: 'REJECTED', approval_state: 'REJECTED', updated_by: checkerId } });
        await tx.memberStatusHistory.create({
          data: { member_id: p.memberId, from_status: 'PENDING_APPROVAL', to_status: 'REJECTED', effective_date: toDbDate(await this.clock.today()), approval_id: req.id, changed_by: checkerId, reason: 'Application rejected' },
        });
      },
    });
    this.approvals.register('MEMBER_STATUS_CHANGE', { execute: (tx, req, checkerId) => this.executeStatusChange(tx, req, checkerId) });
    this.approvals.register('SHARE_ADDITIONAL', { execute: (tx, req, checkerId) => this.executeShareTxn(tx, req, checkerId) });
    this.approvals.register('SHARE_REFUND', { execute: (tx, req, checkerId) => this.executeShareTxn(tx, req, checkerId) });
  }

  private async rules(tx?: Tx, asOf?: string): Promise<MembershipRules> {
    return this.settings.get('membership.rules', asOf ?? (await this.clock.today()), null, tx);
  }

  async admissionTerms() {
    const today = await this.clock.today();
    const r = await this.settings.find('membership.rules', today);
    if (!r) return { configured: false as const, today };
    return {
      configured: true as const,
      today,
      shareFaceValue: r.shareFaceValue,
      admissionFee: r.admissionFee,
      membershipFee: r.membershipFee,
      minSharesOnAdmission: r.minSharesOnAdmission,
      maxSharesPerMember: r.maxSharesPerMember,
      minAgeYears: r.minAgeYears,
      maxAgeYears: r.maxAgeYears ?? null,
      requireNominee: r.requireNominee,
      requirePan: r.requirePan,
      aadhaarConsentVersion: r.aadhaarConsentVersion,
    };
  }

  // ── Queries ───────────────────────────────────────────────────────────────
  async list(p: Principal, q: { page: number; pageSize: number; q?: string | null; branchId?: string | null; status?: string | null }) {
    const term = q.q?.trim();
    const where: Prisma.MemberWhereInput = {
      ...this.access.branchFilter(p, 'members.view'),
      ...(q.branchId ? { branch_id: q.branchId } : {}),
      ...(q.status ? { status: q.status as Member['status'] } : {}),
      ...(term
        ? {
            OR: [
              { member_no: { contains: term, mode: 'insensitive' } },
              { application_no: { contains: term, mode: 'insensitive' } },
              { name_search: { contains: normName(term) } },
              { full_name_gu: { contains: term } },
              { mobile: { contains: term } },
              { pan: term.toUpperCase() },
            ],
          }
        : {}),
    };
    const [data, total] = await Promise.all([
      this.prisma.member.findMany({
        where,
        orderBy: [{ created_at: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: {
          id: true, member_no: true, application_no: true, full_name: true, full_name_gu: true, mobile: true, status: true,
          branch_id: true, admission_date: true, application_date: true, member_type: true, photo_file_id: true,
          branch: { select: { code: true, name: true, name_gu: true } },
        },
      }),
      this.prisma.member.count({ where }),
    ]);
    return { data, total, page: q.page, pageSize: q.pageSize };
  }

  async get(p: Principal, id: string) {
    const m = await this.prisma.member.findUnique({
      where: { id },
      include: {
        branch: { select: { id: true, code: true, name: true, name_gu: true } },
        addresses: true,
        nominees: { where: { deleted_at: null }, orderBy: { created_at: 'asc' } },
        documents: { where: { deleted_at: null }, orderBy: { uploaded_at: 'desc' } },
        status_history: { orderBy: { changed_at: 'desc' } },
        share_txns: { orderBy: { created_at: 'desc' } },
        fees: { orderBy: { created_at: 'desc' } },
      },
    });
    if (!m) throw notFound('member');
    this.access.assert(p, 'members.view', { branchId: m.branch_id });
    const pending = await this.prisma.approvalRequest.findMany({
      where: { entity_type: 'MEMBER', entity_id: id, status: 'PENDING' },
      select: { id: true, action_code: true, created_at: true, summary: true },
    });
    const showSensitive = p.canInBranch('members.sensitive.view', m.branch_id);
    return {
      ...m,
      pan: m.pan && !showSensitive ? `XXXXXX${m.pan.slice(6)}` : m.pan,
      aadhaarMasked: m.aadhaar_last4 ? `XXXX XXXX ${m.aadhaar_last4}` : null,
      shareHolding: await this.shareHolding(this.prisma, id),
      pendingApprovals: pending,
    };
  }

  async shareHolding(tx: Tx | PrismaService, memberId: string) {
    const rows = await tx.shareCapitalTxn.groupBy({
      by: ['txn_type'],
      where: { member_id: memberId, txn_status: 'POSTED' },
      _sum: { share_count: true, amount: true },
    });
    let shares = 0;
    let amount = new Decimal(0);
    for (const r of rows) {
      const sign = r.txn_type === 'REFUND' ? -1 : 1;
      shares += sign * (r._sum.share_count ?? 0);
      amount = amount.plus(new Decimal(r._sum.amount?.toFixed() ?? 0).times(sign));
    }
    return { shares, amount: amount.toFixed(2) };
  }

  // ── Duplicate detection (configurable checks) ─────────────────────────────
  async findDuplicates(
    rules: MembershipRules,
    input: { pan?: string | null; mobile: string; aadhaarLast4?: string | null; birthDate: string; firstName: string; middleName?: string | null; lastName: string },
    excludeId?: string,
  ) {
    const or: Prisma.MemberWhereInput[] = [];
    const birth = toDbDate(input.birthDate);
    if (rules.duplicateChecks.includes('PAN') && input.pan) or.push({ pan: input.pan });
    if (rules.duplicateChecks.includes('MOBILE')) or.push({ mobile: input.mobile });
    if (rules.duplicateChecks.includes('AADHAAR_LAST4_BIRTH_DATE') && input.aadhaarLast4) or.push({ aadhaar_last4: input.aadhaarLast4, birth_date: birth });
    if (rules.duplicateChecks.includes('NAME_BIRTH_DATE')) {
      or.push({ name_search: normName([input.firstName, input.middleName, input.lastName].filter(Boolean).join(' ')), birth_date: birth });
    }
    if (or.length === 0) return [];
    const rows = await this.prisma.member.findMany({
      where: { OR: or, status: { notIn: ['REJECTED', 'CLOSED'] }, ...(excludeId ? { id: { not: excludeId } } : {}) },
      select: { id: true, member_no: true, application_no: true, full_name: true, mobile: true, pan: true, aadhaar_last4: true, birth_date: true, status: true, name_search: true },
      take: 10,
    });
    return rows.map((r) => ({
      id: r.id, memberNo: r.member_no, applicationNo: r.application_no, fullName: r.full_name, status: r.status,
      matchedOn: [
        input.pan && r.pan === input.pan ? 'PAN' : null,
        r.mobile === input.mobile ? 'MOBILE' : null,
        input.aadhaarLast4 && r.aadhaar_last4 === input.aadhaarLast4 && fromDbDate(r.birth_date) === input.birthDate ? 'AADHAAR_LAST4_BIRTH_DATE' : null,
        fromDbDate(r.birth_date) === input.birthDate && r.name_search === normName([input.firstName, input.middleName, input.lastName].filter(Boolean).join(' ')) ? 'NAME_BIRTH_DATE' : null,
      ].filter((x): x is string => !!x && rules.duplicateChecks.includes(x as never)),
    }));
  }

  async duplicateCheck(dto: MemberCreateInput) {
    const rules = await this.rules();
    return this.findDuplicates(rules, { ...dto, aadhaarLast4: dto.aadhaar ? dto.aadhaar.slice(-4) : null });
  }

  private validateNominees(rules: MembershipRules, nominees: NomineeInput[], today: string) {
    if (rules.requireNominee && nominees.length === 0) throw new AppError('MEMBER_NOMINEE_REQUIRED', HttpStatus.UNPROCESSABLE_ENTITY);
    if (nominees.length > 0) {
      const total = nominees.reduce((s, n) => s.plus(n.sharePercent), new Decimal(0));
      if (!total.eq(100)) throw new AppError('MEMBER_NOMINEE_SHARE_TOTAL', HttpStatus.UNPROCESSABLE_ENTITY, { total: total.toFixed(2) });
      for (const [i, n] of nominees.entries()) {
        if (n.birthDate && ageOn(n.birthDate, today) < 18 && !n.guardianName) {
          throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: `nominees.${i}.guardianName`, code: 'validation:guardianRequired' }]);
        }
      }
    }
  }

  private nomineeRows(nominees: NomineeInput[], userId: string) {
    return nominees.map((n) => ({
      name: n.name, name_gu: n.nameGu ?? null, relationship: n.relationship, birth_date: n.birthDate ? toDbDate(n.birthDate) : null,
      share_percent: n.sharePercent, mobile: n.mobile ?? null, address: n.address ?? null, guardian_name: n.guardianName ?? null,
      guardian_relation: n.guardianRelation ?? null, created_by: userId,
    }));
  }

  // ── New member application → MEMBER_ADMISSION approval ────────────────────
  async create(p: Principal, dto: MemberCreateInput) {
    this.access.assert(p, 'members.create', { branchId: dto.branchId });
    const today = await this.clock.today();
    const rules = await this.rules(undefined, today);
    const branch = await this.prisma.branch.findUnique({ where: { id: dto.branchId } });
    if (!branch || branch.status !== 'ACTIVE') throw notFound('branch');

    const age = ageOn(dto.birthDate, dto.applicationDate);
    if (age < rules.minAgeYears || (rules.maxAgeYears != null && age > rules.maxAgeYears)) {
      throw new AppError('MEMBER_AGE_NOT_ELIGIBLE', HttpStatus.UNPROCESSABLE_ENTITY, { min: rules.minAgeYears, max: rules.maxAgeYears, age });
    }
    if (dto.sharesApplied < rules.minSharesOnAdmission || dto.sharesApplied > rules.maxSharesPerMember) {
      throw new AppError('MEMBER_SHARES_OUT_OF_RANGE', HttpStatus.UNPROCESSABLE_ENTITY, { min: rules.minSharesOnAdmission, max: rules.maxSharesPerMember });
    }
    if (rules.requirePan && !dto.pan) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'pan', code: 'validation:required' }]);
    }
    if (dto.aadhaar && !dto.aadhaarConsent) throw new AppError('MEMBER_AADHAAR_CONSENT_REQUIRED', HttpStatus.UNPROCESSABLE_ENTITY);
    if (dto.applicationDate > today) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'applicationDate', code: 'validation:futureDate' }]);
    }
    this.validateNominees(rules, dto.nominees, today);

    const aadhaarLast4 = dto.aadhaar ? dto.aadhaar.slice(-4) : null;
    const dups = await this.findDuplicates(rules, { ...dto, aadhaarLast4 });
    if (dups.length > 0) {
      if (rules.duplicateCheckBlocks || !dto.overrideDuplicate || !dto.overrideReason) {
        throw new AppError('MEMBER_DUPLICATE', HttpStatus.CONFLICT, { matches: dups });
      }
    }

    const faceValue = new Decimal(rules.shareFaceValue);
    const shareAmount = faceValue.times(dto.sharesApplied);
    const total = shareAmount.plus(rules.admissionFee).plus(rules.membershipFee);
    const fullName = [dto.firstName, dto.middleName, dto.lastName].filter(Boolean).join(' ');

    const result = await this.prisma.tx(async (tx) => {
      const appNo = (await tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number('MEMBER_APPLICATION', ${dto.branchId}::uuid, ${dto.applicationDate}::date) AS n`)[0].n;
      const member = await tx.member.create({
        data: {
          branch_id: dto.branchId, application_no: appNo, member_type: dto.memberType, title: dto.title ?? null,
          first_name: dto.firstName, middle_name: dto.middleName ?? null, last_name: dto.lastName, full_name: fullName,
          full_name_gu: dto.fullNameGu ?? null, name_search: normName(fullName), relative_name: dto.relativeName ?? null,
          relative_relation: dto.relativeRelation ?? null, gender: dto.gender, birth_date: toDbDate(dto.birthDate),
          marital_status: dto.maritalStatus ?? null, occupation: dto.occupation ?? null, monthly_income: dto.monthlyIncome ?? null,
          mobile: dto.mobile, alternate_mobile: dto.alternateMobile ?? null, email: dto.email ?? null, pan: dto.pan ?? null,
          aadhaar_last4: aadhaarLast4,
          aadhaar_encrypted: dto.aadhaar && rules.storeFullAadhaar ? this.crypto.encrypt(dto.aadhaar) : null,
          aadhaar_consent_at: dto.aadhaar ? new Date() : null,
          aadhaar_consent_version: dto.aadhaar ? rules.aadhaarConsentVersion : null,
          preferred_language: dto.preferredLanguage, application_date: toDbDate(dto.applicationDate),
          remarks: [dto.remarks, dups.length ? `Duplicate override: ${dto.overrideReason}` : null].filter(Boolean).join('\n') || null,
          created_by: p.userId,
          addresses: {
            create: [
              { address_type: 'PERMANENT', ...this.addressRow(dto.permanentAddress) },
              ...(dto.correspondenceAddress ? [{ address_type: 'CORRESPONDENCE' as const, ...this.addressRow(dto.correspondenceAddress) }] : []),
            ],
          },
          nominees: { create: this.nomineeRows(dto.nominees, p.userId) },
          status_history: {
            create: { to_status: 'PENDING_APPROVAL', effective_date: toDbDate(dto.applicationDate), changed_by: p.userId, reason: 'Application submitted' },
          },
        },
      });
      const payload: AdmissionPayload = {
        memberId: member.id,
        shareCount: dto.sharesApplied,
        faceValue: faceValue.toFixed(2),
        admissionFee: new Decimal(rules.admissionFee).toFixed(2),
        membershipFee: new Decimal(rules.membershipFee).toFixed(2),
        payment: dto.payment,
      };
      const approval = await this.approvals.submit(tx, p, {
        actionCode: 'MEMBER_ADMISSION',
        entityType: 'MEMBER',
        entityId: member.id,
        branchId: dto.branchId,
        amount: total.toFixed(2),
        payload: payload as unknown as Record<string, unknown>,
        summary: { applicationNo: appNo, name: fullName, shares: dto.sharesApplied, total: total.toFixed(2), paymentMode: dto.payment.paymentMode, duplicates: dups.length },
      });
      return { member, approval };
    });
    return { id: result.member.id, applicationNo: result.member.application_no, approval: result.approval };
  }

  private addressRow(a: MemberCreateInput['permanentAddress']) {
    return { line1: a.line1, line2: a.line2 ?? null, village_city: a.villageCity, taluka: a.taluka ?? null, district: a.district, state: a.state, pincode: a.pincode };
  }

  /** Approved admission: member number, share allotment, fees and one balanced voucher — all in the approval transaction. */
  private async executeAdmission(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const p = req.payload as unknown as AdmissionPayload;
    await tx.$queryRaw`SELECT id FROM cssl_members WHERE id = ${p.memberId}::uuid FOR UPDATE`;
    const m = await tx.member.findUniqueOrThrow({ where: { id: p.memberId }, include: { documents: { where: { deleted_at: null } } } });
    if (m.status !== 'PENDING_APPROVAL') throw new AppError('MEMBER_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT);
    const today = await this.clock.today();
    const rules = await this.rules(tx, today);
    if (rules.requireKycVerifiedForAdmission && !m.documents.some((d) => d.verification_status === 'VERIFIED' && d.document_type !== 'PHOTO' && d.document_type !== 'SIGNATURE')) {
      throw new AppError('MEMBER_KYC_REQUIRED', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const actor = checkerId ?? req.maker_id;
    const memberNo = (await tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number('MEMBER_NO', ${m.branch_id}::uuid, ${today}::date) AS n`)[0].n;
    const shareAmount = new Decimal(p.faceValue).times(p.shareCount);
    const admission = new Decimal(p.admissionFee);
    const membership = new Decimal(p.membershipFee);
    const total = shareAmount.plus(admission).plus(membership);

    let shareTxnId: string | null = null;
    if (p.shareCount > 0) {
      const cert = (await tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number('SHARE_CERTIFICATE', ${m.branch_id}::uuid, ${today}::date) AS n`)[0].n;
      const st = await tx.shareCapitalTxn.create({
        data: {
          member_id: m.id, branch_id: m.branch_id, txn_type: 'ALLOTMENT', share_count: p.shareCount, face_value: p.faceValue,
          amount: shareAmount.toFixed(2), value_date: toDbDate(today), payment_mode: p.payment.paymentMode,
          payment_ref: p.payment.paymentRef ?? null, bank_account_id: p.payment.bankAccountId ?? null, certificate_no: cert,
          approval_id: req.id, created_by: req.maker_id,
        },
      });
      shareTxnId = st.id;
    }
    const fees = [];
    for (const [type, amt] of [['ADMISSION_FEE', admission], ['MEMBERSHIP_FEE', membership]] as const) {
      if (amt.gt(0)) {
        fees.push(
          await tx.memberFee.create({
            data: { member_id: m.id, branch_id: m.branch_id, fee_type: type, amount: amt.toFixed(2), value_date: toDbDate(today), payment_mode: p.payment.paymentMode, created_by: req.maker_id },
          }),
        );
      }
    }

    let voucherId: string | null = null;
    if (total.gt(0)) {
      const settlement = await this.posting.settlementAccount(tx, p.payment.paymentMode, p.payment.bankAccountId, today, m.branch_id);
      voucherId = await this.posting.post(tx, {
        eventCode: 'MEMBER_ADMISSION',
        voucherType: 'RECEIPT',
        branchId: m.branch_id,
        valueDate: today,
        narration: `Admission of member ${memberNo} ${m.full_name}${p.payment.paymentRef ? ` (ref ${p.payment.paymentRef})` : ''}`,
        source: { type: 'MEMBER', id: m.id, purpose: 'ADMISSION' },
        createdBy: req.maker_id,
        approvedBy: checkerId,
        approvalId: req.id,
        lines: [
          { accountId: settlement, drCr: 'DR', amount: total, memberId: m.id },
          { component: 'SHARE_CAPITAL', drCr: 'CR', amount: shareAmount, memberId: m.id, subLedgerType: 'SHARE', subLedgerId: shareTxnId },
          { component: 'ADMISSION_FEE', drCr: 'CR', amount: admission, memberId: m.id },
          { component: 'MEMBERSHIP_FEE', drCr: 'CR', amount: membership, memberId: m.id },
        ],
      });
    }
    if (shareTxnId) await tx.shareCapitalTxn.update({ where: { id: shareTxnId }, data: { txn_status: 'POSTED', voucher_id: voucherId } });
    for (const f of fees) await tx.memberFee.update({ where: { id: f.id }, data: { txn_status: 'POSTED', voucher_id: voucherId } });

    await tx.member.update({
      where: { id: m.id },
      data: { member_no: memberNo, status: 'ACTIVE', approval_state: 'APPROVED', admission_date: toDbDate(today), updated_by: actor },
    });
    await tx.memberStatusHistory.create({
      data: { member_id: m.id, from_status: 'PENDING_APPROVAL', to_status: 'ACTIVE', effective_date: toDbDate(today), approval_id: req.id, changed_by: actor, reason: 'Admission approved' },
    });
    return { memberNo, voucherId };
  }

  // ── Profile, nominees ─────────────────────────────────────────────────────
  private async loadForWrite(p: Principal, id: string, permission: string) {
    const m = await this.prisma.member.findUnique({ where: { id } });
    if (!m) throw notFound('member');
    this.access.assert(p, permission, { branchId: m.branch_id });
    return m;
  }

  async update(p: Principal, id: string, dto: MemberUpdateInput) {
    const before = await this.loadForWrite(p, id, 'members.update');
    if (['CLOSED', 'REJECTED', 'DECEASED'].includes(before.status)) throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const rules = await this.rules();
    const dups = await this.findDuplicates(rules, { ...dto, aadhaarLast4: before.aadhaar_last4 }, id);
    if (dups.length > 0 && rules.duplicateCheckBlocks) throw new AppError('MEMBER_DUPLICATE', HttpStatus.CONFLICT, { matches: dups });
    const fullName = [dto.firstName, dto.middleName, dto.lastName].filter(Boolean).join(' ');
    const after = await this.prisma.tx(async (tx) => {
      await tx.memberAddress.deleteMany({ where: { member_id: id } });
      await tx.memberAddress.createMany({
        data: [
          { member_id: id, address_type: 'PERMANENT', ...this.addressRow(dto.permanentAddress) },
          ...(dto.correspondenceAddress ? [{ member_id: id, address_type: 'CORRESPONDENCE' as const, ...this.addressRow(dto.correspondenceAddress) }] : []),
        ],
      });
      return tx.member.update({
        where: { id },
        data: {
          member_type: dto.memberType, title: dto.title ?? null, first_name: dto.firstName, middle_name: dto.middleName ?? null,
          last_name: dto.lastName, full_name: fullName, full_name_gu: dto.fullNameGu ?? null, name_search: normName(fullName),
          relative_name: dto.relativeName ?? null, relative_relation: dto.relativeRelation ?? null, gender: dto.gender,
          birth_date: toDbDate(dto.birthDate), marital_status: dto.maritalStatus ?? null, occupation: dto.occupation ?? null,
          monthly_income: dto.monthlyIncome ?? null, mobile: dto.mobile, alternate_mobile: dto.alternateMobile ?? null,
          email: dto.email ?? null, pan: dto.pan ?? null, preferred_language: dto.preferredLanguage, remarks: dto.remarks ?? null,
          updated_by: p.userId,
        },
      });
    });
    await this.audit.record({ action: 'members.update', entityType: 'MEMBER', entityId: id, branchId: before.branch_id, before, after });
    return after;
  }

  async replaceNominees(p: Principal, id: string, nominees: NomineeInput[]) {
    const m = await this.loadForWrite(p, id, 'members.update');
    if (['CLOSED', 'REJECTED', 'DECEASED'].includes(m.status)) throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    return this.applyNominees(m, nominees, p.userId, 'members.nominees');
  }

  /**
   * Customer app self-service (setting `customer.app`): the member replaces their own nominees, with the same rules,
   * history and audit as a staff change. Only an active member may do it.
   */
  async replaceOwnNominees(memberId: string, userId: string, nominees: NomineeInput[]) {
    const m = await this.prisma.member.findUnique({ where: { id: memberId } });
    if (!m) throw notFound('member');
    if (m.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    return this.applyNominees(m, nominees, userId, 'customer.nominees');
  }

  private async applyNominees(m: { id: string; branch_id: string }, nominees: NomineeInput[], userId: string, action: string) {
    this.validateNominees(await this.rules(), nominees, await this.clock.today());
    const before = await this.prisma.nominee.findMany({ where: { member_id: m.id, deleted_at: null } });
    await this.prisma.tx(async (tx) => {
      // Nominee history is preserved: old rows are soft-deleted, never removed.
      await tx.nominee.updateMany({ where: { member_id: m.id, deleted_at: null }, data: { deleted_at: new Date(), deleted_by: userId } });
      await tx.nominee.createMany({ data: this.nomineeRows(nominees, userId).map((n) => ({ ...n, member_id: m.id })) });
    });
    await this.audit.record({ action, entityType: 'MEMBER', entityId: m.id, branchId: m.branch_id, before, after: nominees });
    return this.prisma.nominee.findMany({ where: { member_id: m.id, deleted_at: null }, orderBy: { created_at: 'asc' } });
  }

  /** Customer app self-service: the member's own photo (an image the member uploaded). Audited with before/after. */
  async setOwnPhoto(memberId: string, userId: string, fileId: string) {
    const m = await this.prisma.member.findUnique({ where: { id: memberId } });
    if (!m) throw notFound('member');
    if (m.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const f = await this.prisma.storedFile.findUnique({ where: { id: fileId } });
    if (!f || f.purpose !== 'member-photo' || !f.content_type.startsWith('image/') || f.uploaded_by !== userId) {
      throw new AppError('FILE_TYPE_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    await this.prisma.member.update({ where: { id: m.id }, data: { photo_file_id: fileId, updated_by: userId } });
    await this.audit.record({ action: 'customer.photo', entityType: 'MEMBER', entityId: m.id, branchId: m.branch_id, before: { photoFileId: m.photo_file_id }, after: { photoFileId: fileId } });
    return { photoFileId: fileId };
  }

  async setImage(p: Principal, id: string, kind: 'photo' | 'signature', fileId: string) {
    const m = await this.loadForWrite(p, id, 'members.documents.manage');
    const f = await this.prisma.storedFile.findUnique({ where: { id: fileId } });
    if (!f || f.purpose !== `member-${kind}` || !f.content_type.startsWith('image/')) throw new AppError('FILE_TYPE_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY);
    return this.prisma.member.update({
      where: { id: m.id },
      data: kind === 'photo' ? { photo_file_id: fileId, updated_by: p.userId } : { signature_file_id: fileId, updated_by: p.userId },
    });
  }

  // ── KYC documents ─────────────────────────────────────────────────────────
  async addDocument(p: Principal, id: string, fileId: string, meta: MemberDocumentMetaInput) {
    const m = await this.loadForWrite(p, id, 'members.documents.manage');
    const f = await this.prisma.storedFile.findUnique({ where: { id: fileId } });
    if (!f || f.purpose !== 'member-document') throw new AppError('FILE_TYPE_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY);
    const no = meta.documentNo?.replace(/\s+/g, '').toUpperCase() ?? null;
    if (meta.documentType === 'AADHAAR' && no && !m.aadhaar_consent_at) throw new AppError('MEMBER_AADHAAR_CONSENT_REQUIRED', HttpStatus.UNPROCESSABLE_ENTITY);
    const rules = await this.rules();
    return this.prisma.memberDocument.create({
      data: {
        member_id: id, document_type: meta.documentType,
        document_no_masked: no ? (no.length > 4 ? 'X'.repeat(no.length - 4) + no.slice(-4) : no) : null,
        // Aadhaar numbers are only kept in full when bylaws require it; other IDs are encrypted at rest.
        document_no_encrypted: no && (meta.documentType !== 'AADHAAR' || rules.storeFullAadhaar) ? this.crypto.encrypt(no) : null,
        issue_date: meta.issueDate ? toDbDate(meta.issueDate) : null, expiry_date: meta.expiryDate ? toDbDate(meta.expiryDate) : null,
        file_id: fileId, remarks: meta.remarks ?? null, uploaded_by: p.userId,
      },
    });
  }

  async verifyDocument(p: Principal, memberId: string, docId: string, status: 'VERIFIED' | 'REJECTED', remarks?: string | null) {
    const m = await this.loadForWrite(p, memberId, 'members.kyc.verify');
    const doc = await this.prisma.memberDocument.findFirst({ where: { id: docId, member_id: memberId, deleted_at: null } });
    if (!doc) throw notFound('document');
    // Maker-checker on KYC: the uploader cannot verify their own upload.
    if (doc.uploaded_by === p.userId) throw new AppError('MAKER_CANNOT_CHECK', HttpStatus.FORBIDDEN);
    const after = await this.prisma.memberDocument.update({
      where: { id: docId },
      data: { verification_status: status, verified_by: p.userId, verified_at: new Date(), remarks: remarks ?? doc.remarks },
    });
    await this.audit.record({ action: 'members.kycVerify', entityType: 'MEMBER_DOCUMENT', entityId: docId, branchId: m.branch_id, before: doc, after });
    return after;
  }

  async removeDocument(p: Principal, memberId: string, docId: string) {
    await this.loadForWrite(p, memberId, 'members.documents.manage');
    const doc = await this.prisma.memberDocument.findFirst({ where: { id: docId, member_id: memberId, deleted_at: null } });
    if (!doc) throw notFound('document');
    if (doc.verification_status === 'VERIFIED') throw new AppError('IMMUTABLE_RECORD', HttpStatus.CONFLICT, { reason: 'VERIFIED_DOCUMENT' });
    await this.prisma.memberDocument.update({ where: { id: docId }, data: { deleted_at: new Date(), deleted_by: p.userId } });
    return { id: docId, deleted: true };
  }

  async expiringDocuments(p: Principal, days?: number) {
    const today = await this.clock.today();
    const rules = await this.settings.find('membership.rules', today);
    const horizon = new Date(toDbDate(today).getTime() + (days ?? rules?.documentExpiryAlertDays ?? 30) * 86_400_000);
    return this.prisma.memberDocument.findMany({
      where: { deleted_at: null, expiry_date: { lte: horizon }, member: { status: { in: ['ACTIVE', 'SUSPENDED', 'PENDING_APPROVAL'] }, ...this.access.branchFilter(p, 'members.view') } },
      include: { member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true } } },
      orderBy: { expiry_date: 'asc' },
      take: 500,
    });
  }

  // ── Status changes → MEMBER_STATUS_CHANGE approval ────────────────────────
  async requestStatusChange(p: Principal, id: string, dto: MemberStatusChangeInput) {
    const m = await this.loadForWrite(p, id, 'members.status.change');
    if (!ALLOWED_TRANSITIONS[dto.action].includes(m.status)) {
      throw new AppError('MEMBER_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT, { from: m.status, action: dto.action });
    }
    if (dto.action === 'TRANSFER') {
      if (dto.toBranchId === m.branch_id) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'toBranchId' });
      const to = await this.prisma.branch.findUnique({ where: { id: dto.toBranchId! } });
      if (!to || to.status !== 'ACTIVE') throw notFound('branch');
    }
    const holding = await this.shareHolding(this.prisma, id);
    if (dto.action === 'CLOSE') await this.assertNoOpenBalances(this.prisma, id);
    if (dto.action === 'CLOSE' && holding.shares > 0 && !dto.refund) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'refund', code: 'validation:required' }]);
    }
    const payload: StatusPayload = { memberId: id, action: dto.action, effectiveDate: dto.effectiveDate, reason: dto.reason, toBranchId: dto.toBranchId ?? null, refund: dto.refund ?? null };
    return this.prisma.tx((tx) =>
      this.approvals.submit(tx, p, {
        actionCode: 'MEMBER_STATUS_CHANGE',
        entityType: 'MEMBER',
        entityId: id,
        branchId: m.branch_id,
        amount: dto.action === 'CLOSE' ? holding.amount : null,
        payload: payload as unknown as Record<string, unknown>,
        summary: { memberNo: m.member_no, name: m.full_name, action: dto.action, reason: dto.reason, refund: dto.action === 'CLOSE' ? holding.amount : null },
        remarks: dto.reason,
      }),
    );
  }

  /**
   * Balance checks before closure: a member with open accounts or dues can never be closed. Later phases
   * (RD, FD, loans) add their own products here.
   */
  private async assertNoOpenBalances(db: Tx | PrismaService, memberId: string) {
    const savings = await db.savingsAccount.count({ where: { member_id: memberId, status: { in: ['PENDING_APPROVAL', 'ACTIVE', 'FROZEN'] } } });
    const rd = await db.rdAccount.count({ where: { member_id: memberId, status: { in: ['PENDING_APPROVAL', 'ACTIVE', 'MATURED'] } } });
    const fd = await db.fdAccount.count({ where: { member_id: memberId, status: { in: ['PENDING_APPROVAL', 'ACTIVE', 'MATURED'] } } });
    const loans = await db.loanAccount.count({ where: { member_id: memberId, status: { in: ['APPLIED', 'RECOMMENDED', 'SANCTIONED', 'ACTIVE'] } } });
    // A guarantor stays liable until the guaranteed loan closes.
    const guarantees = await db.loanGuarantor.count({
      where: { guarantor_member_id: memberId, status: 'ACTIVE', account: { status: { in: ['APPLIED', 'RECOMMENDED', 'SANCTIONED', 'ACTIVE'] } } },
    });
    if (savings > 0 || rd > 0 || fd > 0 || loans > 0 || guarantees > 0) {
      throw new AppError('MEMBER_HAS_BALANCES', HttpStatus.CONFLICT, {
        savingsAccounts: savings, rdAccounts: rd, fdAccounts: fd, loanAccounts: loans, loanGuarantees: guarantees,
      });
    }
  }

  private async executeStatusChange(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const p = req.payload as unknown as StatusPayload;
    await tx.$queryRaw`SELECT id FROM cssl_members WHERE id = ${p.memberId}::uuid FOR UPDATE`;
    const m = await tx.member.findUniqueOrThrow({ where: { id: p.memberId } });
    if (!ALLOWED_TRANSITIONS[p.action].includes(m.status)) throw new AppError('MEMBER_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT);
    const actor = checkerId ?? req.maker_id;
    const today = await this.clock.today();
    let toStatus: Member['status'] = m.status;
    const data: Prisma.MemberUncheckedUpdateInput = { updated_by: actor, status_reason: p.reason };
    let voucherId: string | null = null;

    switch (p.action) {
      case 'SUSPEND':
        toStatus = 'SUSPENDED';
        break;
      case 'REACTIVATE':
        toStatus = 'ACTIVE';
        break;
      case 'TRANSFER':
        toStatus = 'ACTIVE';
        data.branch_id = p.toBranchId!;
        break;
      case 'MARK_DECEASED':
        toStatus = 'DECEASED';
        data.exit_date = toDbDate(p.effectiveDate);
        data.exit_reason = p.reason;
        break;
      case 'CLOSE': {
        await this.assertNoOpenBalances(tx, m.id);
        const holding = await this.shareHolding(tx, m.id);
        if (holding.shares > 0) {
          if (!p.refund) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'refund' });
          const rules = await this.rules(tx, today);
          voucherId = await this.postShareRefund(tx, m, holding.shares, new Decimal(holding.amount), rules, p.refund, today, req, checkerId, 'CLOSURE');
        }
        toStatus = 'CLOSED';
        data.exit_date = toDbDate(p.effectiveDate);
        data.exit_reason = p.reason;
        break;
      }
    }
    data.status = toStatus;
    await tx.member.update({ where: { id: m.id }, data });
    await tx.memberStatusHistory.create({
      data: {
        member_id: m.id, from_status: m.status, to_status: p.action === 'TRANSFER' ? 'TRANSFERRED' : toStatus,
        from_branch_id: m.branch_id, to_branch_id: p.action === 'TRANSFER' ? p.toBranchId : null,
        reason: p.reason, effective_date: toDbDate(p.effectiveDate), approval_id: req.id, changed_by: actor,
      },
    });
    if (p.action === 'CLOSE' || p.action === 'MARK_DECEASED') {
      await tx.user.updateMany({ where: { member_id: m.id, user_type: 'CUSTOMER' }, data: { status: 'DISABLED' } });
    }
    return { status: toStatus, voucherId };
  }

  private async postShareRefund(
    tx: Tx, m: Member, shares: number, amount: Decimal, rules: MembershipRules, payment: Payment, valueDate: string,
    req: ApprovalRequest, checkerId: string | null, purpose: string,
  ) {
    const st = await tx.shareCapitalTxn.create({
      data: {
        member_id: m.id, branch_id: m.branch_id, txn_type: 'REFUND', share_count: shares,
        face_value: amount.div(shares).toFixed(2), amount: amount.toFixed(2), value_date: toDbDate(valueDate),
        payment_mode: payment.paymentMode, payment_ref: payment.paymentRef ?? null, bank_account_id: payment.bankAccountId ?? null,
        approval_id: req.id, created_by: req.maker_id,
      },
    });
    const settlement = await this.posting.settlementAccount(tx, payment.paymentMode, payment.bankAccountId, valueDate, m.branch_id);
    const voucherId = await this.posting.post(tx, {
      eventCode: 'SHARE_REFUND',
      voucherType: 'PAYMENT',
      branchId: m.branch_id,
      valueDate,
      narration: `Share refund (${shares} shares) to member ${m.member_no} ${m.full_name}`,
      source: { type: 'SHARE_TXN', id: st.id, purpose },
      createdBy: req.maker_id,
      approvedBy: checkerId,
      approvalId: req.id,
      lines: [
        { component: 'SHARE_CAPITAL', drCr: 'DR', amount, memberId: m.id, subLedgerType: 'SHARE', subLedgerId: st.id },
        { accountId: settlement, drCr: 'CR', amount, memberId: m.id },
      ],
    });
    void rules;
    await tx.shareCapitalTxn.update({ where: { id: st.id }, data: { txn_status: 'POSTED', voucher_id: voucherId } });
    return voucherId;
  }

  // ── Share capital: additional purchase / refund ───────────────────────────
  async requestShareTxn(p: Principal, id: string, dto: ShareTxnInput) {
    const m = await this.loadForWrite(p, id, 'members.shares.manage');
    if (m.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const today = await this.clock.today();
    if (dto.valueDate > today) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'valueDate', code: 'validation:futureDate' }]);
    }
    const rules = await this.rules(undefined, dto.valueDate);
    const holding = await this.shareHolding(this.prisma, id);
    const face = new Decimal(rules.shareFaceValue);
    if (dto.txnType === 'ADDITIONAL' && holding.shares + dto.shareCount > rules.maxSharesPerMember) {
      throw new AppError('MEMBER_SHARES_OUT_OF_RANGE', HttpStatus.UNPROCESSABLE_ENTITY, { max: rules.maxSharesPerMember });
    }
    if (dto.txnType === 'REFUND') {
      if (dto.shareCount > holding.shares) throw new AppError('SHARE_REFUND_EXCEEDS_HOLDING', HttpStatus.UNPROCESSABLE_ENTITY, { holding: holding.shares });
      if (holding.shares - dto.shareCount < rules.minSharesOnAdmission) {
        throw new AppError('MEMBER_SHARES_OUT_OF_RANGE', HttpStatus.UNPROCESSABLE_ENTITY, { min: rules.minSharesOnAdmission });
      }
    }
    const amount = face.times(dto.shareCount);
    this.access.assert(p, 'members.shares.manage', { branchId: m.branch_id, amount: amount.toFixed(2) });
    const payload: SharePayload = { memberId: id, txnType: dto.txnType, shareCount: dto.shareCount, faceValue: face.toFixed(2), valueDate: dto.valueDate, payment: dto.payment };
    return this.prisma.tx((tx) =>
      this.approvals.submit(tx, p, {
        actionCode: dto.txnType === 'ADDITIONAL' ? 'SHARE_ADDITIONAL' : 'SHARE_REFUND',
        entityType: 'MEMBER',
        entityId: id,
        branchId: m.branch_id,
        amount: amount.toFixed(2),
        payload: payload as unknown as Record<string, unknown>,
        summary: { memberNo: m.member_no, name: m.full_name, txnType: dto.txnType, shares: dto.shareCount, amount: amount.toFixed(2), paymentMode: dto.payment.paymentMode },
        remarks: dto.remarks,
      }),
    );
  }

  private async executeShareTxn(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const p = req.payload as unknown as SharePayload;
    await tx.$queryRaw`SELECT id FROM cssl_members WHERE id = ${p.memberId}::uuid FOR UPDATE`;
    const m = await tx.member.findUniqueOrThrow({ where: { id: p.memberId } });
    if (m.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const rules = await this.rules(tx, p.valueDate);
    const holding = await this.shareHolding(tx, m.id);
    const amount = new Decimal(p.faceValue).times(p.shareCount);
    if (p.txnType === 'REFUND') {
      if (p.shareCount > holding.shares) throw new AppError('SHARE_REFUND_EXCEEDS_HOLDING', HttpStatus.UNPROCESSABLE_ENTITY);
      const voucherId = await this.postShareRefund(tx, m, p.shareCount, amount, rules, p.payment, p.valueDate, req, checkerId, 'REFUND');
      return { voucherId };
    }
    if (holding.shares + p.shareCount > rules.maxSharesPerMember) throw new AppError('MEMBER_SHARES_OUT_OF_RANGE', HttpStatus.UNPROCESSABLE_ENTITY);
    const cert = (await tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number('SHARE_CERTIFICATE', ${m.branch_id}::uuid, ${p.valueDate}::date) AS n`)[0].n;
    const st = await tx.shareCapitalTxn.create({
      data: {
        member_id: m.id, branch_id: m.branch_id, txn_type: 'ADDITIONAL', share_count: p.shareCount, face_value: p.faceValue,
        amount: amount.toFixed(2), value_date: toDbDate(p.valueDate), payment_mode: p.payment.paymentMode,
        payment_ref: p.payment.paymentRef ?? null, bank_account_id: p.payment.bankAccountId ?? null, certificate_no: cert,
        approval_id: req.id, created_by: req.maker_id,
      },
    });
    const settlement = await this.posting.settlementAccount(tx, p.payment.paymentMode, p.payment.bankAccountId, p.valueDate, m.branch_id);
    const voucherId = await this.posting.post(tx, {
      eventCode: 'SHARE_ADDITIONAL',
      voucherType: 'RECEIPT',
      branchId: m.branch_id,
      valueDate: p.valueDate,
      narration: `Additional ${p.shareCount} shares to member ${m.member_no} ${m.full_name}`,
      source: { type: 'SHARE_TXN', id: st.id, purpose: 'ALLOTMENT' },
      createdBy: req.maker_id,
      approvedBy: checkerId,
      approvalId: req.id,
      lines: [
        { accountId: settlement, drCr: 'DR', amount, memberId: m.id },
        { component: 'SHARE_CAPITAL', drCr: 'CR', amount, memberId: m.id, subLedgerType: 'SHARE', subLedgerId: st.id },
      ],
    });
    await tx.shareCapitalTxn.update({ where: { id: st.id }, data: { txn_status: 'POSTED', voucher_id: voucherId } });
    return { voucherId, certificateNo: cert };
  }

  // ── Member ledger (passbook view of every posting tagged with the member) ──
  async ledger(p: Principal, id: string, from?: string | null, to?: string | null) {
    const m = await this.prisma.member.findUnique({ where: { id }, select: { id: true, branch_id: true } });
    if (!m) throw notFound('member');
    this.access.assert(p, 'members.view', { branchId: m.branch_id });
    return this.ledgerRows(id, from, to);
  }

  async ledgerRows(memberId: string, from?: string | null, to?: string | null) {
    const rows = await this.prisma.$queryRaw<
      { value_date: Date; voucher_no: string; voucher_type: string; narration: string; account_code: string; account_name: string; account_name_gu: string | null; debit: Prisma.Decimal; credit: Prisma.Decimal; voucher_id: string }[]
    >`
      SELECT le.value_date, v.voucher_no, v.voucher_type::text AS voucher_type, v.narration, a.code AS account_code,
             a.name AS account_name, a.name_gu AS account_name_gu, le.debit, le.credit, v.id AS voucher_id
        FROM cssl_ledger_entries le
        JOIN cssl_accounting_vouchers v ON v.id = le.voucher_id
        JOIN cssl_chart_of_accounts a ON a.id = le.account_id
       WHERE le.member_id = ${memberId}::uuid
         AND a.is_cash = false AND a.is_bank = false
         AND (${from ?? null}::date IS NULL OR le.value_date >= ${from ?? null}::date)
         AND (${to ?? null}::date IS NULL OR le.value_date <= ${to ?? null}::date)
       ORDER BY le.value_date, v.posted_at, v.voucher_no`;
    // Member's view: credits to liability/equity accounts increase what the society owes the member.
    const balances = new Map<string, Decimal>();
    return rows.map((r) => {
      const prev = balances.get(r.account_code) ?? new Decimal(0);
      const next = prev.plus(r.credit.toFixed()).minus(r.debit.toFixed());
      balances.set(r.account_code, next);
      return { ...r, balance: next.toFixed(2) };
    });
  }
}
