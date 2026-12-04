import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps, NavigatorScreenParams } from '@react-navigation/native';

export type TabParams = {
  Home: undefined;
  Customers: undefined;
  Queue: undefined;
  More: undefined;
};

export type StackParams = {
  Tabs: NavigatorScreenParams<TabParams> | undefined;
  /** Collect from one member: all of the member's accounts allocated to the agent (multi-account). */
  Collect: { memberId: string; accountId?: string };
  /** Correct a collection the server refused: the edited copy replaces it under a new transaction id. */
  EditCollection: { id: string };
  /** The collections just recorded (queue ids) with their live status. */
  CollectDone: { ids: string[] };
  QueueItem: { id: string };
  History: undefined;
  Report: undefined;
  Settlement: undefined;
  Commission: undefined;
  Settings: undefined;
  ChangePin: undefined;
};

export type StackProps<K extends keyof StackParams> = NativeStackScreenProps<StackParams, K>;
export type TabProps<K extends keyof TabParams> = CompositeScreenProps<BottomTabScreenProps<TabParams, K>, NativeStackScreenProps<StackParams>>;
