import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Configuration, Severity } from "./config.ts";
import type { Input, Report } from "./report.ts";
import type { Finding } from "./scan.ts";

export interface StoredFinding extends Finding {
  /** `f1`, `f2`...: position in the scan's severity order. */
  readonly id: string;
  /** Set by a validation; absent until then. */
  readonly status?: FindingStatus;
}
export type FindingStatus = "still-present" | "moved" | "fixed" | "file-gone" | "unchecked";
export interface StoredScan {
  /** `s1`, `s2`...: scans are numbered in the order they were made. */
  readonly id: string;
  readonly at: string;
  /** Workspace-relative scan root; "" for the whole workspace. */
  readonly path: string;
  readonly categories: readonly string[];
  readonly settings: Pick<
    Configuration,
    "ignore" | "minSeverity" | "maxFiles" | "maxFileBytes" | "entropyScan" | "entropyThreshold"
  >;
  readonly counts: Readonly<Record<Severity, number>>;
  readonly scannedFiles: number;
  readonly skipped: number;
  /** Absent in scans stored before lines were counted. */
  readonly longLines?: number;
  readonly extensions: Readonly<Record<string, number>>;
  /** The file limit stopped the scan early. */
  readonly truncated: boolean;
  /** More findings were made than are kept in `findings`. */
  readonly findingsCut: boolean;
  readonly findings: readonly StoredFinding[];
  /** The last validation against the current files, if any. */
  readonly validation?: {
    readonly at: string;
    /** `unchecked` is absent in scans validated before it existed. */
    readonly counts: Readonly<Record<Exclude<FindingStatus, "unchecked">, number>> & {
      readonly unchecked?: number;
    };
  };
}

/** Scans kept; the oldest go first. */
const KEEP = 20;
/** Findings kept per scan, so one noisy tree cannot fill the disk. */
const KEEP_FINDINGS = 5000;
const ID = /^s[1-9]\d{0,8}$/u;
const number = (id: string) => Number(id.slice(1));

/** Scans on disk, one JSON file each, in the package's own state folder. */
export class ScanStore {
  constructor(
    private readonly directory: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private ids(): string[] {
    try {
      return readdirSync(this.directory)
        .flatMap((name) => (name.endsWith(".json") ? [name.slice(0, -5)] : []))
        .filter((id) => ID.test(id))
        .toSorted((a, b) => number(b) - number(a));
    } catch {
      return [];
    }
  }

  /** Replaces a stored scan, atomically. */
  write(scan: StoredScan): void {
    const file = join(this.directory, `${scan.id}.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(scan), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  save(report: Report, input: Input, config: Configuration): StoredScan {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const ids = this.ids();
    const id = `s${(ids[0] === undefined ? 0 : number(ids[0])) + 1}`;
    const scan: StoredScan = {
      id,
      at: this.now().toISOString(),
      path: input.path ?? "",
      categories: input.categories ?? ["secrets", "code"],
      settings: {
        ignore: config.ignore,
        minSeverity: config.minSeverity,
        maxFiles: config.maxFiles,
        maxFileBytes: config.maxFileBytes,
        entropyScan: config.entropyScan,
        entropyThreshold: config.entropyThreshold,
      },
      counts: report.counts,
      scannedFiles: report.scannedFiles,
      skipped: report.skipped,
      longLines: report.longLines,
      extensions: report.extensions,
      truncated: report.truncated,
      findingsCut: report.findings.length > KEEP_FINDINGS,
      findings: report.findings
        .slice(0, KEEP_FINDINGS)
        .map((finding, index) => ({ ...finding, id: `f${index + 1}` })),
    };
    this.write(scan);
    for (const old of ids.slice(KEEP - 1))
      rmSync(join(this.directory, `${old}.json`), { force: true });
    return scan;
  }

  /** The scan with this id, or the newest for `latest`; undefined when there is none. */
  read(id: string): StoredScan | undefined {
    const wanted = id === "latest" ? this.ids()[0] : id;
    if (wanted === undefined || !ID.test(wanted)) return undefined;
    try {
      return JSON.parse(readFileSync(join(this.directory, `${wanted}.json`), "utf8")) as StoredScan;
    } catch {
      return undefined;
    }
  }

  /** Newest first. */
  list(): StoredScan[] {
    return this.ids().flatMap((id) => this.read(id) ?? []);
  }
}
