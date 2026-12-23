import { useQuery } from '@tanstack/react-query';
import { api } from './api';

/** Shapes of the customer API (apps/api/src/modules/customer). Amounts are decimal strings, dates YYYY-MM-DD. */
type Named = { name: string; nameGu: string | null };

export interface Nominee {
  name: string; nameGu: string | null; relationship: string; birthDate: string | null; sharePercent: string;
  mobile: string | null; address: string | null; guardianName: string | null; guardianRelation: string | null;
}

export interface Profile {
  id: string; memberNo: string; memberType: string; title: string | null; fullName: string; fullNameGu: string | null;
  relativeName: string | null; relativeRelation: string | null; gender: string | null; birthDate: string | null; occupation: string | null;
  mobile: string; alternateMobile: string | null; email: string | null; preferredLanguage: string; status: string; admissionDate: string | null;
  photoFileId: string | null; panMasked: string | null; aadhaarMasked: string | null;
  branch: { code: string } & Named;
  addresses: { addressType: string; line1: string; line2: string | null; villageCity: string; taluka: string | null; district: string; state: string; pincode: string }[];
  nominees: Nominee[];
  documents: { id: string; documentType: string; documentNoMasked: string | null; verificationStatus: string; issueDate: string | null; expiryDate: string | null; uploadedAt: string }[];
  shareHolding: { shares: number; amount: string };
  selfService: { nominees: boolean; photo: boolean };
}

export interface Support {
  society: { name: string; nameGu: string | null; registeredAddress: string | null; registeredAddressGu: string | null; phone: string | null; email: string | null; website: string | null } | null;
  branch: { code: string; name: string; nameGu: string | null; address: string | null; addressGu: string | null; phone: string | null; email: string | null };
}

export interface SavingsRow { id: string; accountNo: string; status: string; freezeType: string | null; openedDate: string; closedDate: string | null; balance: string; scheme: Named }
export interface RdRow {
  id: string; accountNo: string; status: string; frequency: string; installmentAmount: string; installmentCount: number; paidInstallments: number;
  overdueInstallments: number; openedDate: string; maturityDate: string; projectedMaturity: string; balance: string; closedDate: string | null; scheme: Named;
}
export interface FdRow {
  id: string; accountNo: string; status: string; interestType: string; payoutFrequency: string | null; principal: string; interestRate: string; openedDate: string;
  maturityDate: string; maturityAmount: string; balance: string; interestPayable: string; closedDate: string | null; scheme: Named;
}
export interface LoanRow {
  id: string; accountNo: string; status: string; category: string; loanAmount: string; interestRate: string; installmentAmount: string; installmentCount: number;
  disbursementDate: string; maturityDate: string; principalOutstanding: string; dpd: number; closedDate: string | null; product: Named;
}
export interface Accounts {
  asOf: string;
  savings: SavingsRow[]; rd: RdRow[]; fd: FdRow[]; loans: LoanRow[];
  shares: { shares: number; amount: string };
  totals: { savings: string; rd: string; fd: string; loans: string; deposits: string };
}

export interface SavingsDetail {
  id: string; accountNo: string; status: string; freezeType: string | null; openedDate: string; closedDate: string | null; balance: string;
  lastTxnDate: string | null; interestCreditedToDate: string | null; scheme: Named; branch: Named | null;
  interestRate: string | null; minBalance: string | null;
  /** Interest earned since accruedFrom and not yet credited. */
  accruedInterest: string | null; accruedFrom: string | null;
}
export interface SavingsStatement {
  from: string | null; to: string | null; opening: string; closing: string;
  lines: { id: string; txnType: string; valueDate: string; amount: string; balance: string; paymentMode: string | null; voucherNo: string | null }[];
}

export interface RdDetail {
  id: string; accountNo: string; status: string; frequency: string; installmentAmount: string; installmentCount: number; openedDate: string; firstDueDate: string;
  maturityDate: string; projectedMaturity: string; balance: string; totalDeposited: string; lateFeeCollected: string; paidInstallments: number;
  overdueInstallments: number; closureType: string | null; closedDate: string | null; interestRate: string | null; scheme: Named; branch: Named | null;
  renewal: { accountNo: string } | null;
  position: { asOf: string; dueNow: string; dueInstallments: number; nextDueDate: string | null; nextDueAmount: string | null; lateFeePayable: string; missedCount: number; isDefault: boolean; advanceInstallments: number } | null;
  schedule: { installmentNo: number; dueDate: string; amount: string; paidAmount: string; balance: string; status: string; paidDate: string | null; delayDays: number; lateFee: string }[];
}
export interface RdTxn { id: string; txnType: string; valueDate: string; amount: string; lateFee: string; penalty: string; balanceAfter: string; paymentMode: string | null; voucherNo: string | null }

export interface FdDetail {
  id: string; accountNo: string; status: string; interestType: string; payoutFrequency: string | null; principal: string; interestRate: string; openedDate: string;
  tenureMonths: number | null; tenureDays: number | null; maturityDate: string; totalInterest: string; maturityAmount: string; balance: string; interestPayable: string;
  interestPosted: string; tdsDeducted: string; interestPaid: string; closureType: string | null; closedDate: string | null; renewalMode: string | null;
  scheme: Named; branch: Named | null; renewal: { accountNo: string } | null;
  payouts: { payoutNo: number; payoutDate: string; interest: string; status: string }[];
  position: { asOf: string; accruedInterest: string; nextPayoutDate: string | null; nextPayoutAmount: string | null; duePayouts: number; daysToMaturity: number } | null;
}
export interface FdTxn { id: string; txnType: string; valueDate: string; amount: string; tdsAmount: string; payableAmount: string; balanceAfter: string; paymentMode: string | null; voucherNo: string | null }

export interface LoanDetail {
  id: string; accountNo: string; status: string; category: string; product: Named; branch: Named | null; loanAmount: string; interestRate: string;
  installmentCount: number; installmentAmount: string; sanctionDate: string | null; disbursementDate: string; firstDueDate: string; maturityDate: string;
  scheduledInterest: string; processingFee: string; netDisbursed: string; principalOutstanding: string; interestReceived: string; penalReceived: string;
  chargesReceived: string; advanceBalance: string; closureType: string | null; closedDate: string | null;
  position: { asOf: string; dpd: number; overduePrincipal: string; overdueInterest: string; penalDue: string; chargesDue: string; advanceBalance: string; duesNow: string; totalOutstanding: string; nextDueDate: string | null; nextDueAmount: string | null } | null;
  schedule: { installmentNo: number; dueDate: string; principal: string; interest: string; amount: string; closing: string; principalPaid: string; interestPaid: string; settledDate: string | null; status: string | null; daysPastDue: number }[];
}
export interface LoanTxn { id: string; txnType: string; valueDate: string; amount: string; principal: string; interest: string; penal: string; charges: string; principalAfter: string; paymentMode: string | null; voucherNo: string | null }

export interface Shares {
  holding: { shares: number; amount: string };
  txns: { id: string; txnType: string; shareCount: number; faceValue: string; amount: string; valueDate: string; certificateNo: string | null }[];
}

/**
 * A receipt the member was given: by a field agent (one account) or at the branch counter (one or more accounts, no
 * agent; accountType / accountNo are set only when a single account was paid).
 */
export interface Receipt {
  id: string; kind: 'AGENT' | 'COUNTER'; receiptNo: string | null; accountType: 'RD' | 'LOAN' | 'SAVINGS' | null; accountNo: string | null; total: string;
  paymentMode: string; valueDate: string; status: 'POSTED' | 'PENDING_VERIFICATION';
  agent: { agentCode: string; fullName: string; fullNameGu: string | null } | null;
  lines: { accountType: 'RD' | 'LOAN' | 'SAVINGS'; accountNo: string | null; total: string }[] | null;
}
export interface Paged<T> { data: T[]; page: number; pageSize: number; total: number }

export interface ServiceRequest {
  id: string; requestNo: string; requestType: string; accountType: string | null; accountId: string | null; accountNo: string | null;
  fromDate: string | null; toDate: string | null; subject: string; description: string; status: string; resolution: string | null;
  createdAt: string; updatedAt: string; closedAt: string | null; _count?: { messages: number };
}
export interface ServiceRequestDetail extends ServiceRequest {
  messages: { id: string; authorType: 'STAFF' | 'CUSTOMER'; body: string | null; statusTo: string | null; createdAt: string; authorName: string | null; authorNameGu: string | null }[];
}

export type Range = { from?: string; to?: string };

export const useProfile = () => useQuery({ queryKey: ['profile'], queryFn: () => api.get<Profile>('/customers/me') });
export const useSupport = () => useQuery({ queryKey: ['support'], queryFn: () => api.get<Support>('/customers/me/support') });
export const useAccounts = () => useQuery({ queryKey: ['accounts'], queryFn: () => api.get<Accounts>('/customers/me/accounts') });
export const useShares = () => useQuery({ queryKey: ['shares'], queryFn: () => api.get<Shares>('/customers/me/shares') });
export const useSavings = (id: string) => useQuery({ queryKey: ['savings', id], queryFn: () => api.get<SavingsDetail>(`/customers/me/savings/${id}`) });
export const useSavingsStatement = (id: string, r: Range) =>
  useQuery({ queryKey: ['savings-statement', id, r], queryFn: () => api.get<SavingsStatement>(`/customers/me/savings/${id}/statement`, r) });
export const useRd = (id: string) => useQuery({ queryKey: ['rd', id], queryFn: () => api.get<RdDetail>(`/customers/me/rd/${id}`) });
export const useRdTxns = (id: string, r: Range) => useQuery({ queryKey: ['rd-txns', id, r], queryFn: () => api.get<RdTxn[]>(`/customers/me/rd/${id}/transactions`, r) });
export const useFd = (id: string) => useQuery({ queryKey: ['fd', id], queryFn: () => api.get<FdDetail>(`/customers/me/fd/${id}`) });
export const useFdTxns = (id: string, r: Range) => useQuery({ queryKey: ['fd-txns', id, r], queryFn: () => api.get<FdTxn[]>(`/customers/me/fd/${id}/transactions`, r) });
export const useLoan = (id: string) => useQuery({ queryKey: ['loan', id], queryFn: () => api.get<LoanDetail>(`/customers/me/loans/${id}`) });
export const useLoanTxns = (id: string, r: Range) => useQuery({ queryKey: ['loan-txns', id, r], queryFn: () => api.get<LoanTxn[]>(`/customers/me/loans/${id}/transactions`, r) });
export const useRequests = () => useQuery({ queryKey: ['requests'], queryFn: () => api.get<ServiceRequest[]>('/customers/me/service-requests') });
export const useRequest = (id: string) => useQuery({ queryKey: ['request', id], queryFn: () => api.get<ServiceRequestDetail>(`/customers/me/service-requests/${id}`) });
