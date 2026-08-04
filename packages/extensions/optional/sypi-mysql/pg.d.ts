/**
 * Ambient types for the Postgres driver's own dependencies. `pg` and
 * `pg-cursor` are declared in this extension's package.json and installed into
 * its local node_modules (`npm install --no-package-lock --legacy-peer-deps`
 * here), which the repository-root typecheck never resolves — and `pg` ships
 * no types of its own. Only the narrow surface db.ts drives is declared,
 * mirroring the structural Mysql2Module pattern.
 */
declare module "pg-cursor" {
  /** Row metadata handed to a read callback; only field names are consumed. */
  export interface CursorResult {
    readonly fields?: readonly unknown[];
  }

  /**
   * A cursor always submits via the extended protocol (Parse/Bind/Execute),
   * and `read(n)` issues Execute with a row bound the server honors.
   */
  export default class Cursor {
    constructor(text: string);
    read(
      rowCount: number,
      callback: (
        error: Error | null | undefined,
        rows: unknown[] | undefined,
        result: CursorResult | undefined,
      ) => void,
    ): void;
    close(): Promise<void>;
  }
}

declare module "pg" {
  import type Cursor from "pg-cursor";

  export class Client {
    constructor(config: Record<string, unknown>);
    connect(): Promise<void>;
    /** Text form uses the SIMPLE protocol; trusted setup statements only. */
    query(text: string): Promise<unknown>;
    /** Submitting a cursor runs it on this connection and returns it. */
    query(cursor: Cursor): Cursor;
    /** With a query active, end() destroys the socket rather than waiting. */
    end(): Promise<void>;
  }

  /** The module shape `loadPg` returns, named so a type import can reach it. */
  export interface PgModule {
    Client: typeof Client;
  }

  const pg: PgModule;
  export default pg;
}
