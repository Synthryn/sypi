import type { TaskDoc } from "./frontmatter.ts";
import {
  assignTask,
  blockingDeps,
  commitTasks,
  createTask,
  DEFAULT_COMMIT_MESSAGE,
  type ExecFn,
  listTasks,
  moveTask,
  readTask,
  reconcile,
  terminalStatus,
  type TaskStore,
  visibleTasks,
} from "./store.ts";
import type { TaskParams } from "./command.ts";

/**
 * The host seams an operation runs through. `commit` writes to the repo, and
 * the model can reach it by calling the tool — so it needs a human yes and a
 * host-owned process, neither of which this module may supply itself.
 */
export interface TaskOperationHost {
  /** Runs git via the host (`api.exec`). */
  exec: ExecFn;
  /** Consent for a repo-mutating op. Must answer false when nothing can ask. */
  confirm: (title: string, message: string) => Promise<boolean>;
}

export function taskLine(doc: TaskDoc): string {
  const meta = doc.meta;
  const parts = [meta.id, meta.status];
  if (meta.priority !== null) parts.push(`!${meta.priority}`);
  if (meta.assignee !== null) parts.push(`@${meta.assignee}`);
  parts.push(meta.title);
  return parts.join(" ");
}

export function showTask(store: TaskStore, id: string): string {
  const doc = readTask(store, id);
  const meta = doc.meta;
  const blocking = blockingDeps(doc, listTasks(store), terminalStatus(store));
  const blockedLine = blocking.length > 0 ? `\nblocked by: ${blocking.join(", ")}` : "";
  const header =
    `${taskLine(doc)}\n` +
    `tags:${meta.tags.join(",") || "-"} deps:${meta.depends_on.join(",") || "-"} ` +
    `${meta.created_at}→${meta.updated_at}${blockedLine}`;
  const body = doc.body.trim();
  return body === "" ? header : `${header}\n\n${body}`;
}

function listLines(
  store: TaskStore,
  filter: { status?: string; assignee?: string; tag?: string },
): string {
  const { docs, blocked, skipped } = visibleTasks(store);
  const matched = docs.filter(
    (doc) =>
      (filter.status === undefined || doc.meta.status === filter.status) &&
      (filter.assignee === undefined || doc.meta.assignee === filter.assignee) &&
      (filter.tag === undefined || doc.meta.tags.includes(filter.tag)),
  );
  const lines = [matched.length === 0 ? "no tasks" : matched.map(taskLine).join("\n")];
  if (blocked.length > 0) lines.push(`(${blocked.length} blocked, hidden until deps clear)`);
  if (skipped.length > 0)
    lines.push(
      `skipped ${skipped.length} unreadable file(s): ${skipped.map((item) => item.file).join(", ")}`,
    );
  return lines.join("\n");
}

function reconcileLines(store: TaskStore): string {
  const { stale, divergent } = reconcile(store);
  if (stale.length === 0 && divergent.length === 0)
    return "board reconciled — no stale or divergent tasks";
  const lines: string[] = [];
  if (stale.length > 0) {
    lines.push(
      "maybe stale (advisory — open task's id appears in a commit subject; may be shipped-but-open or still in-progress, verify the subject):",
    );
    for (const flag of stale) lines.push(`  ${flag.id} ${flag.status} → ${flag.subject}`);
  }
  if (divergent.length > 0) {
    lines.push("divergent (.md status is truth; committed board lags):");
    for (const flag of divergent)
      lines.push(`  ${flag.id} ${flag.status} (committed: ${flag.committed})`);
  }
  return lines.join("\n");
}

export async function runTaskOperation(
  store: TaskStore,
  params: TaskParams,
  host: TaskOperationHost,
): Promise<string> {
  switch (params.op) {
    case "list":
      return listLines(store, {
        ...(params.status === undefined ? {} : { status: params.status }),
        ...(params.assignee === undefined ? {} : { assignee: params.assignee }),
        ...(params.tags?.[0] === undefined ? {} : { tag: params.tags[0] }),
      });
    case "show":
      if (params.id === undefined) throw new Error("op:show requires id");
      return showTask(store, params.id);
    case "create": {
      const title = params.title?.trim();
      if (title === undefined || title === "") throw new Error("op:create requires title");
      const doc = createTask(store, {
        title,
        ...(params.status === undefined ? {} : { status: params.status }),
        ...(params.priority === undefined ? {} : { priority: params.priority }),
        ...(params.assignee === undefined ? {} : { assignee: params.assignee }),
        ...(params.tags === undefined ? {} : { tags: params.tags }),
        ...(params.dependsOn === undefined ? {} : { dependsOn: params.dependsOn }),
      });
      return `${doc.meta.id} created`;
    }
    case "move":
      if (params.id === undefined || params.status === undefined)
        throw new Error("op:move requires id and status");
      return `${moveTask(store, params.id, params.status).meta.id} → ${params.status}`;
    case "assign": {
      if (params.id === undefined) throw new Error("op:assign requires id");
      const doc = assignTask(store, params.id, params.name ?? null);
      return params.name === undefined
        ? `${doc.meta.id} unassigned`
        : `${doc.meta.id} → @${params.name}`;
    }
    case "commit": {
      // A native store commits nothing, so there is nothing to consent to.
      if (store.mode === "native") return commitTasks(store, host.exec, params.message);
      const subject = params.message ?? DEFAULT_COMMIT_MESSAGE;
      const approved = await host.confirm(
        "commit tasks",
        `git add + commit ${store.config.tasksDir} in ${store.root}\n\nmessage: ${subject}`,
      );
      if (!approved) throw new Error("commit refused — not confirmed");
      return commitTasks(store, host.exec, params.message);
    }
    case "reconcile":
      return reconcileLines(store);
  }
}
