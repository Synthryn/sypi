import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { failedOf, type Run, type TestCase } from "./model.ts";
import { succeeded, summaryLine } from "./report.ts";

const VERSION = 1;
const MAX_HISTORY = 20;
/** Tests kept of the last run on disk (failed ones first), so a rerun survives a restart. */
const MAX_KEPT_TESTS = 5000;

export interface Earlier {
  readonly at: number;
  readonly trigger: Run["trigger"];
  readonly scope: string;
  readonly ok: boolean;
  readonly summary: string;
}

const isRun = (value: unknown): value is Run =>
  typeof value === "object" &&
  value !== null &&
  Array.isArray((value as Run).tests) &&
  Array.isArray((value as Run).errors) &&
  typeof (value as Run).framework === "string";

/**
 * The runs of this workspace: the last one in full and a line for each earlier one. Kept on disk in
 * the package's data folder so a restart still knows which tests failed.
 */
export class Store {
  private run: Run | undefined;
  private earlier: Earlier[] = [];
  /** What the model has not yet been told about the user's last run. */
  pendingNote = "";

  constructor(private readonly dir: string | undefined) {
    if (dir === undefined) return;
    try {
      const saved = JSON.parse(readFileSync(join(dir, "runs.json"), "utf8")) as {
        version?: number;
        run?: unknown;
        earlier?: Earlier[];
      };
      if (saved.version !== VERSION) return;
      if (isRun(saved.run)) this.run = saved.run;
      if (Array.isArray(saved.earlier)) this.earlier = saved.earlier.slice(0, MAX_HISTORY);
    } catch {
      // No file yet, or one that is not ours: start empty.
    }
  }

  last(): Run | undefined {
    return this.run;
  }

  history(): readonly Earlier[] {
    return this.earlier;
  }

  add(run: Run) {
    if (this.run)
      this.earlier.unshift({
        at: this.run.startedAt,
        trigger: this.run.trigger,
        scope: this.run.scope,
        ok: succeeded(this.run),
        summary: summaryLine(this.run),
      });
    this.earlier = this.earlier.slice(0, MAX_HISTORY);
    this.run = run;
    this.save();
  }

  private save() {
    if (this.dir === undefined || !this.run) return;
    const tests: readonly TestCase[] =
      this.run.tests.length <= MAX_KEPT_TESTS
        ? this.run.tests
        : [
            ...failedOf(this.run),
            ...this.run.tests.filter((test) => test.status !== "failed"),
          ].slice(0, MAX_KEPT_TESTS);
    try {
      mkdirSync(this.dir, { recursive: true });
      const target = join(this.dir, "runs.json");
      const staging = `${target}.${process.pid}`;
      writeFileSync(
        staging,
        JSON.stringify({ version: VERSION, run: { ...this.run, tests }, earlier: this.earlier }),
      );
      renameSync(staging, target);
    } catch {
      // The panel still has the run in memory; only the restart memory is lost.
    }
  }
}

export const earlierLine = (item: Earlier): string =>
  `${new Date(item.at).toISOString().slice(11, 19)} ${item.trigger}: ${item.summary} (${item.scope})`;
