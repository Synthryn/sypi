import type { Ecosystem } from "./config.ts";
import type { Expr } from "./spdx.ts";

/** One installed dependency with its license. */
export interface Package {
  readonly name: string;
  readonly version: string;
  readonly ecosystem: Ecosystem;
  /** The license as the package wrote it ("" when it wrote none). */
  readonly raw: string;
  /** SPDX form of the license, or the original text when it is not recognized; "" when there is none. */
  readonly license: string;
  readonly tree: Expr | undefined;
  /** Where the license came from. */
  readonly via: "metadata" | "text" | "none";
  /** Whether the project names the package itself, not just something that needs it. */
  readonly direct: boolean;
  /** The package's folder, relative to the workspace when it is inside it. */
  readonly dir: string;
  /** The absolute path of its license file, or "". */
  readonly file: string;
}

export interface Scan {
  readonly packages: readonly Package[];
  /** Things the person should know: crates not downloaded, a limit reached. */
  readonly notes: readonly string[];
  readonly truncated: boolean;
  readonly at: number;
}

/** Stops a scan at the package or time limit. */
export class Budget {
  truncated = false;
  private left: number;
  constructor(
    packages: number,
    private readonly deadline: number,
    private readonly now: () => number,
  ) {
    this.left = packages;
  }
  /** Whether one more package may be read. */
  take(): boolean {
    if (this.left <= 0 || this.now() > this.deadline) {
      this.truncated = true;
      return false;
    }
    this.left--;
    return true;
  }
}
