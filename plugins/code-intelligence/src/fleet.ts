import {
  expectChildRoles,
  expectChildSnapshot,
  clip,
  isRecord,
  plural,
  type PluginHostEffectSpec,
} from "sypi/sdk/host";
import type { Edit } from "./edits.ts";
import type { Limits } from "./limits.ts";
import type { Finding } from "./present.ts";
import { digest, planWrites, type Write } from "./rewrite.ts";

/** Helpers working at once; the host\'s own active limit may lower it. */
const FIX_CONCURRENCY = 2;

export const FIXER = "fixer";
const WEIGHT: Record<Finding["severity"], number> = { error: 3, warning: 2, info: 1, hint: 1 };
const AWAITS = 10;
const MAX_EDITS = 50;
const SHOWN_FINDINGS = 12;

export interface Group {
  readonly path: string;
  readonly findings: readonly Finding[];
  readonly weight: number;
}

/** One group per file, heaviest (count weighted by severity) first; at most `max`, the rest counted as left. */
export function groupByFile(
  items: readonly Finding[],
  max: number,
): { groups: Group[]; left: number } {
  const byFile = new Map<string, Finding[]>();
  for (const item of items) byFile.set(item.path, [...(byFile.get(item.path) ?? []), item]);
  const all = [...byFile].map(
    ([path, found]): Group => ({
      path,
      findings: found,
      weight: found.reduce((sum, f) => sum + WEIGHT[f.severity], 0),
    }),
  );
  all.sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path));
  return { groups: all.slice(0, max), left: Math.max(0, all.length - max) };
}

export type Phase = "queued" | "fixing" | "approval" | "fixed" | "refused" | "failed";
export interface Row {
  readonly path: string;
  phase: Phase;
  detail: string;
}

/** What the fleet needs of its host connection; each call is already bound to the admitted occurrence. */
export interface FleetHost {
  /** Admits and runs one effect; a status other than completed throws. */
  effect(spec: PluginHostEffectSpec): Promise<unknown>;
  /** One approval-gated file write; a refusal throws and leaves the file as it was. */
  write(write: Write): Promise<void>;
  read(path: string): { text: string } | { reason: string };
  /** Shows the per-file progress; best effort, never decides the outcome. */
  show(rows: readonly Row[], notice: string): Promise<void>;
}

const reply = (text: string): unknown => {
  const body = /^\s*```(?:json)?\s*\n([\s\S]*?)\n```\s*$/u.exec(text)?.[1] ?? text;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
};

/** The helper's replacements as offsets into `text`: each `oldText` must occur exactly once and not overlap another. */
export function editsFrom(path: string, text: string, answer: string): Edit[] | string {
  const parsed = reply(answer);
  const list = isRecord(parsed) ? parsed["edits"] : undefined;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_EDITS)
    return `the answer is not {"edits":[...]} with 1 to ${MAX_EDITS} entries`;
  const edits: Edit[] = [];
  for (const item of list) {
    const [oldText, newText] = isRecord(item) ? [item["oldText"], item["newText"]] : [];
    if (typeof oldText !== "string" || typeof newText !== "string" || oldText === "")
      return "an edit needs oldText and newText";
    const start = text.indexOf(oldText);
    if (start < 0) return "an oldText does not occur in the file";
    if (text.indexOf(oldText, start + 1) >= 0) return "an oldText occurs more than once";
    edits.push({ path, start, length: oldText.length, oldText, newText });
  }
  edits.sort((a, b) => a.start - b.start);
  for (let i = 1; i < edits.length; i++)
    if ((edits[i] as Edit).start < (edits[i - 1] as Edit).start + (edits[i - 1] as Edit).length)
      return "two edits overlap";
  return edits;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const taskFor = (group: Group): string =>
  [
    `Fix the diagnostics of ${group.path}. Read it first.`,
    ...group.findings
      .slice(0, SHOWN_FINDINGS)
      .map((f) => `- line ${f.line} ${f.severity}: ${clip(f.text, 300)}`),
    group.findings.length > SHOWN_FINDINGS
      ? `- and ${group.findings.length - SHOWN_FINDINGS} more in the same file`
      : "",
    'Change only what these need. Reply with only the JSON {"edits":[{"oldText":...,"newText":...}]}.',
  ]
    .filter(Boolean)
    .join("\n");

/**
 * Starts one helper per file (worst first, within the host's child limits and the person's), waits for
 * each, and writes what it proposed through `host.write`, one file at a time. A helper that fails or a
 * write the person refuses leaves only that file as it was; its siblings carry on.
 */
export async function fixFleet(
  host: FleetHost,
  parentRunId: string,
  key: string,
  items: readonly Finding[],
  limits: Limits,
  signal: AbortSignal,
): Promise<string> {
  const { groups, left } = groupByFile(items, limits.diagnosticsFixMaxFiles);
  if (groups.length === 0) return "No diagnostics to fix.";
  const offered = expectChildRoles(await host.effect({ kind: "child.roles", parentRunId }));
  const role = offered.roles.find((candidate) => candidate.roleId === FIXER);
  if (!role)
    return `No "${FIXER}" helper role is bound in this profile; bind it in the profile's child roles (see the code intelligence README, Fix all).`;
  if (offered.effectiveLimits.active < 1)
    return "The host allows no active helpers right now (active limit 0); raise the subagent limits and press again.";
  // The helper only proposes; this package writes every change through the host's approval, so it must not hold a tool that changes anything itself.
  const writer = role.tools.find(
    (tool) => tool.kind !== "core" || (tool.id !== "read" && tool.id !== "todo"),
  );
  if (writer)
    return `The "${FIXER}" role holds a tool that is not read-only (${writer.kind === "core" ? writer.id : writer.kind}); restrict it to read before running Fix all.`;
  const room = offered.effectiveLimits.active + offered.effectiveLimits.queued;
  if (groups.length > room)
    return `${plural(groups.length, "file")} need helpers but the host allows ${room} (active ${offered.effectiveLimits.active} + queued ${offered.effectiveLimits.queued}); lower diagnosticsFixMaxFiles or raise the subagent limits.`;
  const rows: Row[] = groups.map((g) => ({
    path: g.path,
    phase: "queued",
    detail: plural(g.findings.length, "finding"),
  }));
  let shown: Promise<void> = Promise.resolve();
  const set = (index: number, phase: Phase, detail: string) => {
    Object.assign(rows[index] as Row, { phase, detail });
    shown = shown.then(() => host.show(rows, "")).catch(() => {});
  };
  let gate: Promise<unknown> = Promise.resolve();
  const turn = <T>(job: () => Promise<T>): Promise<T> => {
    const run = gate.then(job);
    gate = run.catch(() => {});
    return run;
  };
  const settle = async (childRunId: string) => {
    let failure: unknown;
    for (let attempt = 0; attempt < AWAITS && !signal.aborted; attempt++) {
      try {
        return expectChildSnapshot(
          await host.effect({ kind: "child.await", parentRunId, childRunId }),
        );
      } catch (error) {
        failure = error;
        const status = await host
          .effect({ kind: "child.status", parentRunId, childRunId })
          .catch(() => undefined);
        if (status === undefined) throw error;
        const snapshot = expectChildSnapshot(status);
        if (snapshot.lifecycle === "terminal") return snapshot;
      }
    }
    throw failure ?? new Error("cancelled");
  };
  const one = async (index: number, group: Group) => {
    let childRunId: string | undefined;
    let version = "";
    try {
      const before = host.read(group.path);
      if ("reason" in before) return set(index, "failed", before.reason);
      set(index, "fixing", "helper working");
      const started = expectChildSnapshot(
        await host.effect({
          kind: "child.start",
          parentRunId,
          expectedContextRevision: offered.contextRevision,
          delegationKey: `${key}:${index}`,
          roleId: role.roleId,
          expectedRoleBindingRevision: role.revision,
          task: taskFor(group),
          context: [],
        }),
      );
      childRunId = started.child.execution.runId;
      version = started.version;
      const done = await settle(childRunId);
      const outcome = done.outcome ?? done.lifecycle;
      if (outcome !== "completed") return set(index, "failed", `helper ${outcome}`);
      const edits = editsFrom(group.path, before.text, done.result?.text ?? "");
      if (typeof edits === "string") return set(index, "failed", edits);
      set(index, "approval", "waiting for your approval");
      await turn(async () => {
        if (signal.aborted) return set(index, "failed", "stopped before writing");
        // The file may have changed while the helper worked: its offsets would then point at other text.
        const now = host.read(group.path);
        if ("reason" in now || digest(now.text) !== digest(before.text))
          return set(index, "refused", "changed while the helper worked; nothing written");
        let written = 0;
        try {
          for (const write of planWrites(group.path, before.text, edits)) {
            await host.write(write);
            written++;
          }
          set(index, "fixed", plural(edits.length, "edit"));
        } catch (error) {
          set(
            index,
            "refused",
            `${written > 0 ? "partly written: " : ""}${clip(message(error), 160)}`,
          );
        }
      });
    } catch (error) {
      if (childRunId !== undefined && signal.aborted)
        await host
          .effect({ kind: "child.cancel", parentRunId, childRunId, expectedVersion: version })
          .catch(() => {});
      set(index, "failed", clip(message(error), 160));
    }
  };
  let next = 0;
  const pool = Math.max(
    1,
    Math.min(groups.length, FIX_CONCURRENCY, offered.effectiveLimits.active),
  );
  await Promise.all(
    Array.from({ length: pool }, async () => {
      for (;;) {
        const index = next++;
        const group = groups[index];
        if (!group) return;
        if (signal.aborted) set(index, "failed", "stopped before it started");
        else await one(index, group);
      }
    }),
  );
  await shown;
  const count = (phase: Phase) => rows.filter((row) => row.phase === phase).length;
  return `Fix all: ${count("fixed")} fixed, ${count("refused")} refused, ${count("failed")} failed of ${plural(rows.length, "file")}${left > 0 ? `; ${plural(left, "more file")} left for the next press` : ""}.`;
}
