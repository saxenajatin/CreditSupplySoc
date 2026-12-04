import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps, NavigatorScreenParams } from '@react-navigation/native';

export type TabParams = {
  Home: undefined;
  Accounts: undefined;
  Requests: undefined;
  More: undefined;
};

export type RequestPrefill = { requestType?: 'SUPPORT' | 'COMPLAINT' | 'ACCOUNT_CLOSURE' | 'STATEMENT_COPY'; accountType?: 'SAVINGS' | 'RD' | 'FD' | 'LOAN'; accountId?: string };

export type StackParams = {
  Tabs: NavigatorScreenParams<TabParams> | undefined;
  Savings: { id: string };
  Rd: { id: string };
  Fd: { id: string };
  Loan: { id: string };
  Shares: undefined;
  Receipts: undefined;
  Maturities: undefined;
  Statement: undefined;
  Profile: undefined;
  Nominees: undefined;
  Support: undefined;
  NewRequest: RequestPrefill | undefined;
  Request: { id: string };
  Settings: undefined;
  ChangePin: undefined;
};

export type StackProps<K extends keyof StackParams> = NativeStackScreenProps<StackParams, K>;
export type TabProps<K extends keyof TabParams> = CompositeScreenProps<BottomTabScreenProps<TabParams, K>, NativeStackScreenProps<StackParams>>;
