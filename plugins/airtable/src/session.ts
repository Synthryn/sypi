import type { Configuration } from "./config.ts";
import type { AirRecord, Base, Table } from "./models.ts";
import type { Staged } from "./writes.ts";

/** Where a page of a list sits: the offset that fetched it, the ones before it, and the token for the next. */
export interface Paging {
  readonly offset: string;
  readonly trail: readonly string[];
  readonly next: string;
  /** The host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
/** The bases the token reaches. */
export interface BaseList extends Paging {
  readonly kind: "bases";
  readonly bases: readonly Base[];
}
/** One base's tables. */
export interface TableList {
  readonly kind: "tables";
  readonly base: Base;
  readonly tables: readonly Table[];
  readonly truncated: boolean;
}
/** A page of one table's records, optionally narrowed by a search. */
export interface RecordList extends Paging {
  readonly kind: "records";
  readonly base: Base;
  readonly table: Table;
  readonly records: readonly AirRecord[];
  /** The field names asked for, in column order. */
  readonly fields: readonly string[];
  readonly limit: number;
  /** The words searched for, or "". */
  readonly search: string;
  /** The formula sent: from the search, or the model's own. */
  readonly formula: string;
}
/** One record with all its fields. */
export interface RecordView {
  readonly kind: "record";
  readonly base: Base;
  readonly table: Table;
  readonly record: AirRecord;
  readonly truncated: boolean;
}
export type Opened = BaseList | TableList | RecordList | RecordView;

export interface WriteOutcome {
  readonly status: "posted" | "discarded" | "failed" | "expired";
  readonly message: string;
}
export interface Pending {
  readonly staged: Staged;
  readonly config: Configuration;
  /** Settles the waiting tool call; absent for a change the panel itself proposed. */
  readonly decide: ((outcome: WriteOutcome) => void) | undefined;
}
/** What a session's panel shows; it outlives the runs that publish it. */
export interface Session {
  notice: string;
  opened: Opened | undefined;
  /** The views Back returns through, nearest last; each is read again when returned to. */
  parents: Opened[];
  /** What the person typed in the field below the list or record. */
  compose: string;
  readonly pending: Map<string, Pending>;
}
