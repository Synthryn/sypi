import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Heartbeat } from "../src/heartbeat.ts";
import { Host, type Request } from "../src/host.ts";
import type { Node } from "../src/nodes.ts";
import { Store } from "../src/store.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
const folder = (): string => {
  const dir = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-heartbeat-")));
  boxes.push(dir);
  return dir;
};

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "heartbeat", origin: "local:sypi-heartbeat" },
} as unknown as PluginHostInstance;
const scope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "op",
  generation: "generation",
  configRevision: "rev",
} as PluginHostScope;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

/** A local time, so the tests mean the same in every time zone. */
export const at = (y: number, mo: number, d: number, h = 0, mi = 0) =>
  new Date(y, mo - 1, d, h, mi).getTime();

interface Behaviour {
  settings?: Record<string, unknown>;
  /** The model's answers, in order; an Error refuses the submission. */
  answers?: (string | Error)[];
  /** What the host says each answered call used. */
  usage?: { tokens?: number; costUsd?: number; unpriced?: boolean };
  /** The checklist file's text; null writes no file. */
  checklist?: string | null;
  /** Leave the workspace checklist waiting for the person's approval. */
  unapproved?: boolean;
  onPublish?: (delivery: unknown) => void;
  /** Runs while the model is answering, before the answer is back. */
  onSubmit?: () => void;
}

/** A heartbeat over a fake host, a workspace, a data folder and a clock the test moves. */
export function app(start: number, behaviour: Behaviour = {}) {
  const root = folder();
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  if (behaviour.checklist !== null)
    writeFileSync(join(workspace, "HEARTBEAT.md"), behaviour.checklist ?? "- check the build");
  const panels: Node[][] = [];
  const notices: string[] = [];
  const desktop: string[] = [];
  const posts: { url: string; body: string }[] = [];
  const prompts: string[] = [];
  const answers = [...(behaviour.answers ?? [])];
  let settings: Record<string, unknown> | null = behaviour.settings ?? null;
  let last: Record<string, unknown> = {};
  let now = start;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: "rev", configuration: settings };
    if (method === "host.effect.admit") {
      last = params["effect"] as Record<string, unknown>;
      return { actionId: "a", actionRevision: "r", remainingMs: params["remainingMs"] };
    }
    if (method !== "host.effect.execute") throw new Error(`Unexpected host call ${method}`);
    const kind = last["kind"];
    if (kind === "presentation.publish") {
      behaviour.onPublish?.(last["delivery"]);
      const delivery = last["delivery"] as {
        kind: string;
        text?: string;
        view?: { root: { children: Node[] } };
      };
      if (delivery.kind === "notification") notices.push(delivery.text ?? "");
      else panels.push(delivery.view?.root.children ?? []);
      return { status: "completed", value: { revision: `v${panels.length + notices.length}` } };
    }
    if (kind === "model.submit") {
      prompts.push(last["text"] as string);
      behaviour.onSubmit?.();
      const answer = answers.shift() ?? "HEARTBEAT_OK";
      return answer instanceof Error
        ? { status: "failed", effects: "none", reason: answer.message }
        : { status: "completed", value: { text: answer, usage: behaviour.usage } };
    }
    if (kind === "desktop.submit") {
      desktop.push(last["body"] as string);
      return { status: "completed", value: { status: "submitted" } };
    }
    if (kind === "network.request") {
      posts.push({ url: last["url"] as string, body: last["body"] as string });
      return { status: "completed", value: { statusCode: 200, body: "ok" } };
    }
    throw new Error(`Unexpected effect ${String(kind)}`);
  }) as Request;
  const store = new Store(join(root, "data"), workspace);
  if (behaviour.checklist !== null && !behaviour.unapproved) {
    const text = (behaviour.checklist ?? "- check the build").trim();
    void store.update(
      (data) => void (data.approved = createHash("sha256").update(text).digest("hex")),
    );
  }
  const heartbeat = new Heartbeat(
    new Host(instance, request),
    {
      panel: { registrationId: "p", revision: "v0" },
      notice: { registrationId: "n", revision: "v0" },
    },
    store,
    workspace,
    () => now,
  );
  const nodes = () => flat(panels.at(-1) ?? []);
  const press = (nodeId: string) =>
    heartbeat.action({
      occurrenceId: "occ",
      scope,
      nodeId,
      value: { kind: "press" },
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  return {
    store,
    workspace,
    notices,
    desktop,
    posts,
    prompts,
    at: (time: number) => void (now = time),
    configure: (next: Record<string, unknown>) => void (settings = next),
    run: (text: string) => heartbeat.invoke("occ", scope, text),
    press,
    /** The button that approves what the panel says, if it has one. */
    approving: () =>
      nodes().find((node) => node.kind === "button" && node.approves === true)?.nodeId,
    /** Brings up the waiting checklist and presses the button under it. */
    approve: async () => {
      await heartbeat.invoke("occ", scope, "approve");
      const shown = nodes().find((node) => node.kind === "button" && node.approves === true);
      if (shown === undefined) throw new Error("nothing asks for approval");
      return press(shown.nodeId);
    },
    texts: () => nodes().flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => nodes().flatMap((node) => (node.kind === "button" ? [node.label] : [])),
    /** The time the host is asked to wake the command at, if any. */
    wake: () => {
      const node = nodes().find((found) => found.nodeId.startsWith("wake:"));
      return node === undefined ? undefined : Number(node.nodeId.split(":")[1]);
    },
  };
}
