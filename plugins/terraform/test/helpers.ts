import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { isPublicClientNode } from "@synthryn/sypi/sdk/protocol";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import { Jobs, type JobReport } from "../src/jobs.ts";
import type { Node } from "../src/nodes.ts";
import { Publisher } from "../src/publish.ts";
import type { Result } from "../src/result.ts";
import { Plans } from "../src/store.ts";

const change = (
  address: string,
  actions: string[],
  before: unknown,
  after: unknown,
  more = {},
) => ({
  address,
  mode: "managed",
  type: address.split(".")[0],
  change: { actions, before, after, ...more },
});

/** What `show -json` prints for the fake's plan: one resource of each kind, a no-op and a data read. */
export const SHOW = JSON.stringify({
  format_version: "1.2",
  resource_changes: [
    change(
      "aws_instance.web",
      ["update"],
      { ami: "ami-1", instance_type: "t3.micro", admin_password: "hunter2", db_url: "pg://old" },
      { ami: "ami-2", instance_type: "t3.micro", admin_password: "hunter3", db_url: "pg://new" },
      { before_sensitive: { db_url: true }, after_sensitive: { db_url: true } },
    ),
    change(
      "aws_s3_bucket.logs",
      ["create"],
      null,
      { bucket: "logs-1", tags: { team: "core" }, acl: null },
      { after_unknown: { arn: true }, after_sensitive: {} },
    ),
    change("aws_db_instance.old", ["delete"], { identifier: "old-db" }, null),
    change(
      "aws_lb.main",
      ["delete", "create"],
      { name: "lb-a", internal: false },
      { name: "lb-b", internal: false },
      { replace_paths: [["name"]] },
    ),
    change("aws_vpc.main", ["no-op"], { cidr: "10.0.0.0/16" }, { cidr: "10.0.0.0/16" }),
    change("data.aws_ami.base", ["read"], null, { id: "ami-9" }),
  ],
  output_changes: { url: { actions: ["create"] } },
});

const attrs = (tag: string) =>
  Object.fromEntries(
    Array.from({ length: 6 }, (_, k) => [`attr${k}`, `${tag}-${"x".repeat(100)}`]),
  );
/** `show -json` output for `count` resources, each with enough attributes that the whole is far past 48 KB. */
export function bigShow(count: number, destroyEvery = 10): string {
  return JSON.stringify({
    format_version: "1.2",
    resource_changes: Array.from({ length: count }, (_, at) =>
      at % destroyEvery === 0
        ? change(`aws_s3_bucket.b${at}`, ["delete"], attrs("old"), null)
        : change(`aws_s3_bucket.b${at}`, ["create"], null, attrs("new")),
    ),
  });
}

/** A stand-in for terraform: records every call, answers from files in its working directory. */
const script = (root: string) => `#!/bin/sh
{ printf 'ws=%s|' "$TF_WORKSPACE"; printf 'dir=%s|' "$(basename "$PWD")"; printf 'cli=%s|%s|' "$TF_CLI_ARGS_apply" "$AWS_REGION"; for a in "$@"; do printf '%s|' "$a"; done; echo; } >> '${root}/calls.log'
cmd="$1"
case "$cmd" in
  plan)
    out=""; for a in "$@"; do case "$a" in -out=*) out="\${a#-out=}";; esac; done
    if [ -f FAIL ]; then echo "Error: no configuration files" >&2; exit 1; fi
    if [ -f NOCHANGE ]; then echo "No changes."; exit 0; fi
    printf 'plan %s %s\\n' "$PWD" "$TF_WORKSPACE" > "$out"
    echo "Plan: 1 to add, 1 to change, 1 to destroy."; exit 2 ;;
  show)
    for a in "$@"; do last="$a"; done
    if [ ! -f "$last" ]; then echo "Error: no such plan" >&2; exit 1; fi
    cat '${root}/show.json' ;;
  apply)
    for a in "$@"; do last="$a"; done
    if [ ! -f "$last" ]; then echo "Error: Failed to load plan file" >&2; exit 1; fi
    echo "aws_instance.web: Modifying..."
    # exec: an interrupt then has one process to end, never a shell about to start another.
    if [ -f SLOW ]; then exec '${process.execPath}' -e 'require("fs").writeFileSync("ready", ""); setTimeout(() => {}, 30000)'; fi
    if [ -f APPLYFAIL ]; then echo "Error: boom" >&2; exit 1; fi
    echo "Apply complete! Resources: 1 added, 1 changed, 1 destroyed."; exit 0 ;;
  validate)
    if [ -f validate.json ]; then cat validate.json; [ "$(cat validate.json | grep -c '"valid":false')" = 0 ] || exit 1; exit 0; fi
    echo '{"valid":true,"error_count":0,"warning_count":0,"diagnostics":[]}' ;;
  fmt)
    case "$*" in *-diff*) [ -f unformatted.txt ] && printf -- '--- old/main.tf\\n+++ new/main.tf\\n@@ -1 +1 @@\\n-a=1\\n+a = 1\\n';; *) [ -f unformatted.txt ] && cat unformatted.txt && exit 3;; esac; exit 0 ;;
  state)
    if [ "$2" = "list" ]; then
      [ -f state.txt ] && cat state.txt
    else
      echo "# $4:"; echo "resource \\"aws_db_instance\\" \\"main\\" {"; echo "    id       = \\"db-1\\""; echo "    password = \\"hunter2\\""; echo "}"
    fi ;;
  workspace)
    if [ "$2" = select ] && [ -n "$TF_WORKSPACE" ]; then echo "Error: the workspace is overridden by TF_WORKSPACE" >&2; exit 1; fi
    if [ "$2" = list ]; then
      cur=$(cat .terraform/environment 2>/dev/null || echo default)
      for w in default $(cat workspaces.txt 2>/dev/null); do if [ "$w" = "$cur" ]; then echo "* $w"; else echo "  $w"; fi; done
    else mkdir -p .terraform; echo "$4" > .terraform/environment; echo "Switched to workspace $4."; fi ;;
  *) echo "unknown $cmd" >&2; exit 2 ;;
esac
`;

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

export interface Box {
  readonly root: string;
  readonly bin: string;
  readonly data: string;
  /** Every call the fake terraform received, one line each (`|` after each field). */
  calls(): string[];
  /** The calls that changed something. */
  applies(): string[];
  write(path: string, text?: string): void;
}

/** A throwaway workspace with a fake `terraform` in its bin folder and an `infra` and a `prod` directory. */
export function project(files: Record<string, string> = {}): Box {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-terraform-")));
  boxes.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(root, "calls.log");
  writeFileSync(log, "");
  writeFileSync(join(root, "show.json"), SHOW);
  writeFileSync(join(bin, "terraform"), script(root));
  chmodSync(join(bin, "terraform"), 0o755);
  const write = (path: string, text = "") => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries({
    "infra/main.tf": 'resource "aws_instance" "web" {}\n',
    "envs/prod/main.tf": "# prod\n",
    ...files,
  }))
    write(path, text);
  const lines = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  return {
    root,
    bin,
    data: join(root, "data"),
    calls: lines,
    applies: () => lines().filter((line) => /\|apply\|/u.test(line)),
    write,
  };
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "terraform" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

type View = {
  scope: { viewId: string };
  root: Node & { children: Node[] };
  fallback: { text: string };
};

/** A consumer over a fake host: settings come from `config` (plus the fake terraform's folder as `path`). */
export function app(
  box: Box,
  config: Record<string, unknown> = { dir: "infra" },
  options: { refuseJobs?: boolean; now?: () => number } = {},
) {
  let current: Record<string, unknown> = { path: [box.bin], dir: "infra", ...config };
  let revision = 0;
  const panels: { children: Node[]; fallback: string }[] = [];
  const statuses: { text: string; kind: string; tone: string }[] = [];
  const effects: { kind: string; [key: string]: unknown }[] = [];
  let admitted = "";
  /** What the user answers to a confirmation; `asks` collects the questions. */
  const answer = { yes: false };
  const asks: string[] = [];
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: current };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as { kind: string; delivery?: { view: View } };
      effects.push(effect);
      admitted = effect.kind;
      if (effect.kind === "dialog.ask") asks.push((effect as { message?: string }).message ?? "");
      const view = effect.delivery?.view;
      if (view && !isPublicClientNode(view.root))
        throw new Error(`The host would refuse this tree: ${JSON.stringify(view.root)}`);
      if (view?.scope.viewId === "terraform")
        panels.push({ children: view.root.children, fallback: view.fallback.text });
      if (view?.scope.viewId === "terraform-status")
        statuses.push({
          text:
            view.root.kind === "badges"
              ? (view.root.items[0]?.label ?? "")
              : view.root.kind === "text"
                ? view.root.text
                : "",
          kind: view.root.kind,
          tone: view.root.kind === "badges" ? (view.root.items[0]?.tone ?? "") : "",
        });
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute" && admitted === "dialog.ask")
      return {
        status: "completed",
        value: { outcome: "answered", selected: [], text: null, confirmed: answer.yes },
      };
    if (method === "host.effect.execute")
      return admitted === "job.register" && options.refuseJobs
        ? { status: "refused", reason: "not-authorized" }
        : { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const registration = { registrationId: "r", revision: "v1" };
  const jobs = new Jobs(20);
  const reports: JobReport[] = [];
  jobs.notify = (report) => void reports.push(report);
  const host = new Host(instance, request);
  const plans = new Plans(box.data, options.now);
  const consumer = new Consumer(
    host,
    plans,
    jobs,
    new Publisher(
      host,
      { panel: registration, status: registration },
      { badges: true, table: true, code: true, diff: true },
    ),
    box.root,
  );
  const scope = (run = "run") =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      runId: run,
      operationId: "op",
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  const latest = () => panels.at(-1)?.children ?? [];
  const press = (nodeId: string) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope("panel"),
      nodeId,
      value: { kind: "press" },
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  return {
    consumer,
    jobs,
    plans,
    reports,
    effects,
    answer,
    asks,
    panels,
    statuses,
    latest,
    call: (tool: string, input: unknown = {}, signal?: AbortSignal, remainingMs = 60000) =>
      consumer.invoke(
        "occ",
        scope(),
        tool,
        input as never,
        remainingMs,
        signal,
      ) as unknown as Promise<Result>,
    /** Plans and returns the digest of the saved plan. */
    planned: async (input: unknown = {}) =>
      (
        (await consumer.invoke(
          "occ",
          scope(),
          "tf.plan",
          input as never,
          60000,
        )) as unknown as Result
      ).digest,
    /** The text an approval card shows for a call. */
    preview: (tool: string, input: unknown) =>
      consumer.invoke("occ", scope(), `${tool}.preview`, input as never, 60000),
    command: (text = "") => consumer.command("occ", scope("panel"), text),
    press,
    type: (nodeId: string, text: string) =>
      consumer.action({
        occurrenceId: "occ",
        scope: scope("panel"),
        nodeId,
        value: { kind: "input", text },
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    hook: () =>
      consumer.hook("occ", {
        phase: "model.before_request",
        requestId: "r",
        instructions: [],
        scope: scope(),
      } as never),
    texts: () => flat(latest()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    kinds: () => flat(latest()).map((node) => node.kind),
    tableRows: () => flat(latest()).flatMap((node) => (node.kind === "table" ? node.rows : [])),
    code: () => flat(latest()).flatMap((node) => (node.kind === "code" ? [node.text] : [])),
    diffs: () => flat(latest()).flatMap((node) => (node.kind === "diff" ? [node.text] : [])),
    badges: () =>
      flat(latest()).flatMap((node) =>
        node.kind === "badges" ? node.items.map((item) => `${item.label}|${item.tone}`) : [],
      ),
    setConfig: (next: Record<string, unknown>) => {
      current = { path: [box.bin], dir: "infra", ...next };
      revision++;
    },
  };
}
