import Decimal from 'decimal.js';
import type { UserType } from '@prisma/client';

export interface Grant {
  permission: string;
  /** '*' = all branches */
  branchId: string;
  maxAmount: Decimal | null;
  approvalLevel: number | null;
  isWrite: boolean;
  amountScoped: boolean;
  fromReadOnlyRole: boolean;
}

/** The authenticated user with resolved grants, attached to every request. */
export class Principal {
  constructor(
    public readonly userId: string,
    public readonly userType: UserType,
    public readonly sessionId: string,
    public readonly username: string,
    public readonly fullName: string,
    public readonly memberId: string | null,
    public readonly homeBranchId: string | null,
    public readonly roleCodes: string[],
    public readonly grants: Grant[],
    public readonly mustChangePassword: boolean,
    public readonly preferredLanguage: string,
  ) {}

  /** Usable grants for a permission: write permissions never come from read-only roles. */
  private grantsFor(permission: string): Grant[] {
    return this.grants.filter((g) => g.permission === permission && !(g.isWrite && g.fromReadOnlyRole));
  }

  hasAny(permission: string): boolean {
    return this.grantsFor(permission).length > 0;
  }

  /** Whether the permission was granted only through read-only roles (Auditor). */
  blockedByReadOnly(permission: string): boolean {
    const all = this.grants.filter((g) => g.permission === permission);
    return all.length > 0 && all.every((g) => g.isWrite && g.fromReadOnlyRole);
  }

  /** '*' if permitted in all branches, otherwise the list of permitted branch ids. */
  branchScope(permission: string): '*' | string[] {
    const gs = this.grantsFor(permission);
    if (gs.some((g) => g.branchId === '*')) return '*';
    return [...new Set(gs.map((g) => g.branchId))];
  }

  canInBranch(permission: string, branchId: string | null | undefined): boolean {
    const scope = this.branchScope(permission);
    if (scope === '*') return this.hasAny(permission);
    return !!branchId && scope.includes(branchId);
  }

  /** Highest amount ceiling for the permission in the branch; null = unlimited; undefined = no grant. */
  amountCeiling(permission: string, branchId: string | null | undefined): Decimal | null | undefined {
    const gs = this.grantsFor(permission).filter((g) => g.branchId === '*' || g.branchId === branchId);
    if (gs.length === 0) return undefined;
    if (gs.some((g) => g.maxAmount === null)) return null;
    return Decimal.max(...gs.map((g) => g.maxAmount as Decimal));
  }

  approvalLevel(permission: string, branchId: string | null | undefined): number {
    const gs = this.grantsFor(permission).filter((g) => g.branchId === '*' || g.branchId === branchId);
    return gs.reduce((m, g) => Math.max(m, g.approvalLevel ?? 1), 0);
  }

  permissionCodes(): string[] {
    return [...new Set(this.grants.filter((g) => !(g.isWrite && g.fromReadOnlyRole)).map((g) => g.permission))];
  }
}
