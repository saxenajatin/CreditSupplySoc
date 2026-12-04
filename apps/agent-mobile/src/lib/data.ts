import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { NetworkError, api } from './api';
import { cacheGet, cacheSet } from './db';

export type AccountType = 'RD' | 'LOAN' | 'SAVINGS';
export type PaymentMode = 'CASH' | 'UPI' | 'BANK_TRANSFER';

export interface SetupStatus {
  society: { name: string; nameGu: string | null; dateFormat: string; gujaratiNumerals: boolean; enabledLanguages: ('en' | 'gu')[] } | null;
}

export interface AccountInfo {
  accountNo: string | null;
  status: string;
  memberId: string;
  memberNo: string | null;
  memberName: string;
  memberNameGu: string | null;
  product: string;
  productGu: string | null;
  installmentAmount: string | null;
}

export interface Due {
  dueAmount: string;
  dueCount: number;
  nextDueDate: string | null;
  nextDueAmount: string | null;
}

export interface Allocation {
  id: string;
  accountType: AccountType;
  accountId: string;
  fromDate: string;
  account: AccountInfo | null;
  due: Due | null;
}

export interface AgentMe {
  id: string;
  agentCode: string;
  status: string;
  cashLimit: string | null;
  cashHeld: string;
  shortageOutstanding: string;
  allocatedAccounts: number;
  pendingDigital: number;
  pendingSettlement: { id: string; settlementNo: string; expectedAmount: string } | null;
  user: { fullName: string; fullNameGu: string | null; mobile: string | null };
  branch: { code: string; name: string; nameGu: string | null };
  today: string;
  attendance: { status: string; checkInAt: string | null; checkOutAt: string | null } | null;
  todaysCollections: { status: string; paymentMode: PaymentMode; count: number; amount: string }[];
}

export interface Collection {
  id: string;
  clientTxnId: string;
  accountType: AccountType;
  accountId: string;
  amount: string;
  lateFee: string;
  paymentMode: PaymentMode;
  paymentRef: string | null;
  valueDate: string;
  collectedAt: string;
  deviceRecordedAt: string | null;
  status: 'POSTED' | 'PENDING_VERIFICATION' | 'REJECTED';
  receiptNo: string | null;
  rejectionReason: string | null;
  settlementId: string | null;
  hasSignature: boolean;
  account: AccountInfo | null;
}

export interface Paged<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totals?: { amount: string; lateFee: string };
}

export interface SettlementPreview {
  expected: string;
  count: number;
  collections: Collection[];
  pendingSettlement: { id: string; settlementNo: string; expectedAmount: string; receivedAmount: string; createdAt: string } | null;
  shortageOutstanding: string;
}

export interface Settlement {
  id: string;
  settlementNo: string;
  settlementDate: string;
  expectedAmount: string;
  receivedAmount: string;
  shortage: string;
  excess: string;
  collectionCount: number;
  status: 'PENDING_APPROVAL' | 'SETTLED' | 'REJECTED';
}

export interface Commission {
  id: string;
  periodStart: string;
  periodEnd: string;
  totalCollection: string;
  transactionCount: number;
  commission: string;
  status: string;
  paidDate: string | null;
  paidAmount: string;
  shortageRecovered: string;
}

/** Query result plus whether the data came from the device cache (no server answer). */
export type CachedResult<T> = UseQueryResult<{ data: T; fromCache: boolean; updatedAt: number }>;

/**
 * Server data with an offline fallback: a fresh answer is stored in the encrypted cache; without a network the
 * last stored copy is shown with its time (the screens say "offline, as of …").
 */
export function useCached<T>(key: string, path: string, query?: Record<string, string | number | null | undefined>, opts: { enabled?: boolean } = {}): CachedResult<T> {
  const cacheKey = query ? `${key}:${JSON.stringify(query)}` : key;
  return useQuery({
    queryKey: [key, query ?? null],
    enabled: opts.enabled ?? true,
    queryFn: async () => {
      try {
        const data = await api.get<T>(path, query);
        await cacheSet(cacheKey, data);
        return { data, fromCache: false, updatedAt: Date.now() };
      } catch (e) {
        if (e instanceof NetworkError) {
          const cached = await cacheGet<T>(cacheKey);
          if (cached) return { data: cached.data, fromCache: true, updatedAt: cached.updatedAt };
        }
        throw e;
      }
    },
  });
}

export const useSetup = () => useCached<SetupStatus>('setup', '/setup/status');
export const useAgent = () => useCached<AgentMe>('agent', '/agents/me');
export const useAccounts = () => useCached<Allocation[]>('accounts', '/agents/me/accounts');
export const useFeatures = () => useCached<{ digitalCollectionsEnabled: boolean }>('features', '/agents/features');
export const useSettlementPreview = () => useCached<SettlementPreview>('settlement-preview', '/agents/me/settlement-preview');
export const useSettlements = () => useCached<Paged<Settlement>>('settlements', '/agents/me/settlements', { pageSize: 30 });
export const useCommissions = () => useCached<Commission[]>('commissions', '/agents/me/commissions');
export const useCollections = (q: { from?: string; to?: string; q?: string; status?: string; page?: number; pageSize?: number }) =>
  useCached<Paged<Collection>>('collections', '/agents/me/collections', { pageSize: 50, ...q });
