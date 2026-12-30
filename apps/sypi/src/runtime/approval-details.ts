import { basename, sep } from "node:path";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
} from "../../../../packages/runtime/src/service/application/types.ts";
import { shellWord } from "../../../../packages/runtime/src/commands/command-summary.ts";
import {
  commandPieces,
  resolveProgram,
} from "../../../../packages/runtime/src/commands/compound-command.ts";
import { criticalCommandReason } from "../../../../packages/runtime/src/commands/critical-command.ts";
import { Redactor } from "../../../../packages/runtime/src/redaction/redactor.ts";
import { showForApproval } from "../../../../packages/runtime/src/redaction/hidden-text.ts";
import type { ApprovalDetail, ApprovalDiff } from "../state/entities.ts";
import { noOffers, type CommandOffered } from "./approval-patterns.ts";

/** What a lasting file permission covers: the runtime keeps one for reads, one for edits and one for whole writes. */
const COVERED = {
  read: "read",
  edit: "edit",
  create: "write",
  replace: "write",
  file: "change",
} as const;

/** The path and the new text's length must not pass for the whole request. */
const NO_PREVIEW = "What it changes cannot be worked out, so it cannot be shown or read out here.";

/** What a file approval asks for, in the words the approval dock shows; the change comes from the runtime. */
export function describeApproval(approval: PrivateRuntimeApproval): ApprovalDetail {
  return {
    tool: approval.operation ?? "file",
    arguments: [
      `path: ${showForApproval(approval.path)}`,
      ...(approval.operation === undefined ? [] : [`operation: ${approval.operation}`]),
      // A read changes nothing; only a change has replacement text worth stating.
      ...(approval.operation === "read"
        ? []
        : [`replacement: ${approval.replacement.length} characters`]),
    ].join("\n"),
    scope: showForApproval(approval.resourcePath),
    covers: `every later ${COVERED[approval.operation ?? "file"]} of ${showForApproval(approval.path)}, whatever is in it`,
    ...(approval.preview !== undefined
      ? { diff: approval.preview }
      : approval.operation === "read"
        ? {}
        : { unshown: NO_PREVIEW }),
  };
}

/** Changed lines said in one go where a diff cannot be seen. */
const SPOKEN_PAGE = 20;

const counted = (count: number): string => `${count} ${count === 1 ? "line" : "lines"}`;

/**
 * A file change as plain text, for the modes that read a request out: every added and removed line
 * with its line number and hidden characters written out. The first page starts with the counts; a
 * long change has more pages, to be offered before the answer. `patch` is the diff's patch, masked
 * again where the caller has its own rules.
 */
export function spokenChange(diff: ApprovalDiff, patch: string = diff.patch): readonly string[] {
  const changed: string[] = [];
  let before = 0;
  let after = 0;
  // The first two lines name the file.
  for (const row of patch.split("\n").slice(2)) {
    const hunk = /^@@ -(\d+),\d+ \+(\d+),\d+ @@/u.exec(row);
    if (hunk !== null) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      continue;
    }
    const text = showForApproval(row.slice(1), "\t");
    if (row.startsWith("+")) changed.push(`Added, line ${after++}: ${text}`);
    else if (row.startsWith("-")) changed.push(`Removed, line ${before++}: ${text}`);
    else {
      before++;
      after++;
    }
  }
  const total = diff.added + diff.removed;
  const head = [
    `The change adds ${counted(diff.added)} and removes ${counted(diff.removed)}.`,
    ...(diff.masked !== undefined || patch !== diff.patch
      ? ["Secrets in it are hidden and are not read out."]
      : []),
    ...(changed.length < total
      ? [
          `It is too long to read out in full: only the first ${changed.length} of ${total} changed lines can be heard here.`,
        ]
      : []),
  ];
  const pages: string[] = [];
  for (let at = 0; at === 0 || at < changed.length; at += SPOKEN_PAGE) {
    const part = changed.slice(at, at + SPOKEN_PAGE);
    const range =
      changed.length > SPOKEN_PAGE
        ? [`Changed lines ${at + 1} to ${at + part.length} of ${total}:`]
        : [];
    pages.push([...(at === 0 ? head : []), ...range, ...part].join("\n"));
  }
  return pages;
}

const builtinSecrets = new Redactor();

const HIDDEN_PART = "Part of this command is hidden, so it can only be allowed once or denied.";

/** What a command approval asks for, in the words the approval dock shows. `workspace` is a real path. */
export function describeCommandApproval(
  approval: PrivateRuntimeCommandApproval,
  workspace: string,
  offered: CommandOffered = noOffers,
  secrets: Redactor = builtinSecrets,
): ApprovalDetail {
  const { executable, argv, cwd } = approval.action;
  const args = Array.isArray(argv) ? argv.map(String) : [];
  const path = String(executable);
  const name = basename(path);
  // The bare name only when it says which program runs; never for one the workspace itself supplies.
  const program =
    !path.startsWith(`${workspace}${sep}`) &&
    resolveProgram(name, { PATH: process.env["PATH"] }) === path
      ? name
      : path;
  const line = [program, ...args].map(shellWord).join(" ");
  // The runtime asks a person about a critical command whatever the mode or a remembered grant says.
  const critical =
    approval.personMustDecide ?? criticalCommandReason(commandPieces(path, args), String(cwd));
  const base = {
    tool: "command",
    arguments: [`command: ${line}`, `directory: ${String(cwd)}`]
      .map((text) => showForApproval(text))
      .join("\n"),
    scope: "this exact command",
  };
  // The dock masks the joined line, which can hide words that no single argument gave away.
  if (
    approval.action["redacted"] ||
    approval.action["truncated"] ||
    secrets.approval(base.arguments) !== base.arguments
  )
    return {
      ...base,
      everyCall: true,
      hidden: true,
      unavailable: HIDDEN_PART,
      ...(critical === undefined ? {} : { critical }),
    };
  if (critical !== undefined) return { ...base, everyCall: true, critical };
  // The runtime refuses a session or lasting grant when it gives a reason: only allow once or deny remain.
  if (offered.unavailable !== undefined)
    return { ...base, everyCall: true, unavailable: offered.unavailable };
  const { patterns } = offered;
  return { ...base, session: true, ...(patterns.length > 0 ? { patterns } : {}) };
}

/** The descriptions of the file and command approvals the runtime had read at the last look. */
export function openApprovalDetails(
  file: PrivateRuntimeApproval | undefined,
  command: PrivateRuntimeCommandApproval | undefined,
  patterns: ReadonlyMap<string, CommandOffered>,
  workspace: string,
  secrets?: Redactor,
): Record<string, ApprovalDetail> {
  return {
    ...(file === undefined ? {} : { [file.approvalId]: describeApproval(file) }),
    ...(command === undefined
      ? {}
      : {
          [command.approvalId]: describeCommandApproval(
            command,
            workspace,
            patterns.get(command.approvalId),
            secrets,
          ),
        }),
  };
}
