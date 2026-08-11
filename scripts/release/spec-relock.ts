/**
 * spec-relock — the only supported way to move a spec file's recorded hash.
 * A normative edit bumps the revision and states its classification; a
 * typo-only edit re-locks the hash with a mandatory reason, appended to that
 * file's audit trail. Refuses when the caller has not made that call.
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  hashSpecFile,
  listSpecFiles,
  MANIFEST_PATH,
  readManifest,
  type EditorialRelock,
  type SpecFileRecord,
  type SpecManifest,
  type SpecStatus,
} from "../../tooling/spec/manifest.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

const USAGE = `usage:
  spec-relock <file.md> --compatible          bump the revision, additive change
  spec-relock <file.md> --breaking            bump the revision, breaking change
  spec-relock <file.md> --editorial "<why>"   re-lock the hash, no revision bump

optional: --stable | --provisional to also set the file's status`;

interface Args {
  readonly file: string;
  readonly mode: "compatible" | "breaking" | "editorial";
  readonly reason: string;
  readonly status: SpecStatus | undefined;
}

function fail(message: string): never {
  console.error(`spec-relock: ${message}`);
  process.exit(1);
}

function parseArgs(argv: readonly string[]): Args {
  let file: string | undefined;
  let mode: Args["mode"] | undefined;
  let reason = "";
  let status: SpecStatus | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    switch (arg) {
      case "--compatible":
      case "--breaking":
        if (mode !== undefined) fail(`${arg} contradicts --${mode}\n\n${USAGE}`);
        mode = arg === "--breaking" ? "breaking" : "compatible";
        break;
      case "--editorial": {
        if (mode !== undefined) fail(`${arg} contradicts --${mode}\n\n${USAGE}`);
        mode = "editorial";
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) {
          fail(`--editorial needs a reason — an unexplained re-lock is not auditable\n\n${USAGE}`);
        }
        reason = next;
        i += 1;
        break;
      }
      case "--stable":
        if (status !== undefined) fail(`--stable contradicts --${status}\n\n${USAGE}`);
        status = "stable";
        break;
      case "--provisional":
        if (status !== undefined) fail(`--provisional contradicts --${status}\n\n${USAGE}`);
        status = "provisional";
        break;
      default:
        if (arg.startsWith("--")) fail(`unknown flag ${arg}\n\n${USAGE}`);
        if (file !== undefined) fail(`re-lock one file at a time\n\n${USAGE}`);
        file = arg;
        break;
    }
  }

  if (file === undefined) fail(`name the spec file to re-lock\n\n${USAGE}`);
  if (mode === undefined) {
    fail(
      `no classification given — a revision bump is a decision, so state it with --compatible or --breaking, or re-lock editorially with --editorial "<why>"\n\n${USAGE}`,
    );
  }
  return { file: file.replace(/^spec\//u, ""), mode, reason, status };
}

/** Deterministic serialization: sorted file keys, two-space indent, trailing newline. */
function serialize(manifest: SpecManifest): string {
  const files: Record<string, SpecFileRecord> = {};
  for (const name of Object.keys(manifest.files).toSorted()) {
    const record = manifest.files[name];
    if (record !== undefined) files[name] = record;
  }
  return `${JSON.stringify({ specSet: manifest.specSet, extensionApi: manifest.extensionApi, files }, null, 2)}\n`;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const onDisk = listSpecFiles(ROOT);
  if (!onDisk.includes(args.file)) {
    fail(`spec/${args.file} does not exist — known files: ${onDisk.join(", ")}`);
  }

  const manifest = readManifest(ROOT);
  const actual = hashSpecFile(ROOT, args.file);
  const existing = manifest.files[args.file];

  let record: SpecFileRecord;
  if (existing === undefined) {
    if (args.mode === "editorial") {
      fail(
        `spec/${args.file} has no record yet — register it with --compatible or --breaking first`,
      );
    }
    record = {
      revision: 1,
      hash: actual,
      compat: args.mode,
      status: args.status ?? "provisional",
      editorial: [],
    };
    console.log(`spec-relock: registered spec/${args.file} at revision 1 (${args.mode})`);
  } else if (args.mode === "editorial") {
    if (existing.hash === actual) {
      fail(`spec/${args.file} matches its recorded hash — nothing to re-lock`);
    }
    const entry: EditorialRelock = {
      revision: existing.revision,
      from: existing.hash,
      to: actual,
      reason: args.reason,
    };
    record = {
      ...existing,
      hash: actual,
      status: args.status ?? existing.status,
      editorial: [...existing.editorial, entry],
    };
    console.log(
      `spec-relock: editorial re-lock of spec/${args.file} at revision ${existing.revision} — ${args.reason}`,
    );
  } else {
    if (existing.hash === actual) {
      fail(
        `spec/${args.file} matches its recorded hash — a revision bump with no byte change says nothing`,
      );
    }
    record = {
      revision: existing.revision + 1,
      hash: actual,
      compat: args.mode,
      status: args.status ?? existing.status,
      editorial: existing.editorial,
    };
    console.log(
      `spec-relock: spec/${args.file} revision ${existing.revision} -> ${record.revision} (${args.mode})`,
    );
  }

  const next: SpecManifest = {
    specSet: manifest.specSet,
    extensionApi: manifest.extensionApi,
    files: { ...manifest.files, [args.file]: record },
  };
  writeFileSync(join(ROOT, MANIFEST_PATH), serialize(next));

  if (args.mode !== "editorial") {
    console.log(
      "spec-relock: a revision change forces a major.minor bump before release — check-spec enforces it at the tag",
    );
  }
}

try {
  main();
} catch (err) {
  fail((err as Error).message);
}
