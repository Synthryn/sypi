import {
  SESSION_SEARCH_BUDGET,
  SESSION_SEARCH_RECORDS,
  SESSION_SEARCH_SESSIONS,
  type SessionSearchLimits,
} from "../storage/session-search.ts";
import { AgentInbox } from "./kinds-session.ts";
import type { AddressRuntime } from "./runtime.ts";
import type { SettingEntry } from "./types.ts";

/**
 * Runtime-owned address state, set at startup and by the trusted client's policy (never by a model
 * or package). A run copies `writes` when it is admitted, so a later change does not reach it.
 */
export class AddressServices {
  /** The user's `meta addresses: model writes` setting. */
  writes = false;
  /** The user's `settings changes` setting: proposals to `@settings` go to the person even with model writes off. */
  settingsWrites = false;
  /** Seconds a settings-change card waits for the person before it counts as a refusal. */
  settingApprovalSeconds = 600;
  /** Longest new value, in characters, an agent may propose for a setting. */
  settingMaxValueChars = 512;
  /** Connections whose client has `session.private` on: a session such a connection first submits to is kept out of session searches. Each connection's own policy; dropped when it closes. */
  readonly privateConnections = new Set<string>();
  /** The `addresses.sessionSearch*` settings: sessions a `@session` search scans, records read per session, default result bytes. */
  sessionSearch: SessionSearchLimits = {
    sessions: SESSION_SEARCH_SESSIONS,
    records: SESSION_SEARCH_RECORDS,
    budget: SESSION_SEARCH_BUDGET,
  };
  /** The user's `replies a minute` setting; 0 turns `@reply` off. */
  replyPerMinute = 6;
  /** The client's settings catalog; shown by `@settings` next to the profile's values. */
  policySettings: readonly SettingEntry[] = [];
  /** The revision of the held catalog; a value delta for another one is refused so the client resends it whole. */
  policyRevision: string | undefined;
  /** The connection that sent the held catalog; another connection's delta would merge into values it never saw. */
  policyOwner: string | undefined;
  runtime: AddressRuntime | undefined;
  /** Messages agents and sessions left for each other; every request of a run carries what waits for it. */
  readonly inbox = new AgentInbox();
}
