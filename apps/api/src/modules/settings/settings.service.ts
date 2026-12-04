import { HttpStatus, Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  agentFeaturesSchema,
  customerAppSchema,
  approvalPoliciesSchema,
  loanClassificationSchema,
  loanFeaturesSchema,
  membershipRulesSchema,
  securityPolicySchema,
  tdsPolicySchema,
  type AgentFeatures,
  type CustomerAppSettings,
  type ApprovalPolicies,
  type LoanClassification,
  type LoanFeatures,
  type MembershipRules,
  type SecurityPolicy,
  type TdsPolicy,
} from '@cssl/shared-validation';
import type { SettingKey } from '@cssl/shared-types';
import { toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError } from '../../common/errors';

const SCHEMAS: Record<SettingKey, z.ZodTypeAny> = {
  'membership.rules': membershipRulesSchema,
  'approval.policies': approvalPoliciesSchema,
  'security.policy': securityPolicySchema,
  'tds.policy': tdsPolicySchema,
  'loan.features': loanFeaturesSchema,
  'loan.classification': loanClassificationSchema,
  'agent.features': agentFeaturesSchema,
  'customer.app': customerAppSchema,
};

interface SettingTypes {
  'membership.rules': MembershipRules;
  'approval.policies': ApprovalPolicies;
  'security.policy': SecurityPolicy;
  'tds.policy': TdsPolicy;
  'loan.features': LoanFeatures;
  'loan.classification': LoanClassification;
  'agent.features': AgentFeatures;
  'customer.app': CustomerAppSettings;
}

/**
 * Effective-dated configuration (rules §7). A value applies from `effective_from` until a newer
 * version takes over. Branch-scoped values override the society-wide ('*') value.
 */
@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  isKnownKey(key: string): key is SettingKey {
    return key in SCHEMAS;
  }

  schemaFor(key: SettingKey) {
    return SCHEMAS[key];
  }

  async find<K extends SettingKey>(key: K, asOf: string, branchId?: string | null, tx?: Tx): Promise<SettingTypes[K] | null> {
    const row = await (tx ?? this.prisma).systemSetting.findFirst({
      where: {
        key,
        scope_key: { in: branchId ? [branchId, '*'] : ['*'] },
        effective_from: { lte: toDbDate(asOf) },
      },
      orderBy: [{ effective_from: 'desc' }],
    });
    if (!row) return null;
    // Prefer the branch-specific value when both exist for the latest dates.
    if (branchId && row.scope_key === '*') {
      const branchRow = await (tx ?? this.prisma).systemSetting.findFirst({
        where: { key, scope_key: branchId, effective_from: { lte: toDbDate(asOf) } },
        orderBy: [{ effective_from: 'desc' }],
      });
      if (branchRow) return SCHEMAS[key].parse(branchRow.value) as SettingTypes[K];
    }
    return SCHEMAS[key].parse(row.value) as SettingTypes[K];
  }

  async get<K extends SettingKey>(key: K, asOf: string, branchId?: string | null, tx?: Tx): Promise<SettingTypes[K]> {
    const v = await this.find(key, asOf, branchId, tx);
    if (!v) throw new AppError('SETTING_NOT_CONFIGURED', HttpStatus.UNPROCESSABLE_ENTITY, { key });
    return v;
  }

  history(key: SettingKey, scopeKey = '*') {
    return this.prisma.systemSetting.findMany({ where: { key, scope_key: scopeKey }, orderBy: { effective_from: 'desc' } });
  }

  async save(key: SettingKey, value: unknown, effectiveFrom: string, remarks: string | null | undefined, userId: string, scopeKey = '*') {
    const parsed = SCHEMAS[key].parse(value);
    return this.prisma.systemSetting.upsert({
      where: { key_scope_key_effective_from: { key, scope_key: scopeKey, effective_from: toDbDate(effectiveFrom) } },
      create: { key, scope_key: scopeKey, value: parsed, effective_from: toDbDate(effectiveFrom), remarks: remarks ?? null, created_by: userId },
      update: { value: parsed, remarks: remarks ?? null, created_by: userId },
    });
  }
}
