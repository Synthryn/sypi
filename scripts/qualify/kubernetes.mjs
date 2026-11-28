// kubernetes end to end over a fake kubectl: the model lists contexts, pods, describes a crashing
// pod and reads its previous logs, scales on the dev context, is refused on the protected prod
// context until the call allows it, and applies a manifest only with the digest of the diff it was
// shown (a manifest edited afterwards is refused); the status line names the context (danger tone on
// prod); /k8s shows the pods as a table, switches context, describes a pod and diffs a manifest.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installFakeKubectl } from "./fake-kubectl.mjs";
import {
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  startMessage,
  sleep,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const MANIFEST = "kind: Deployment\nspec:\n  replicas: 3\n";
// The digest ties an apply to the manifest and the target the diff was shown for.
const digest = (text) => createHash("sha256").update(`dev\n\n${text}`).digest("hex").slice(0, 32);
const reviewed = digest(MANIFEST);

export const scripts = {
  "list the contexts": {
    steps: [{ tool: "k8s.contexts", args: {} }],
    final: "Those are the contexts.",
  },
  "show the pods": {
    steps: [{ tool: "k8s.get", args: { kind: "pods" } }],
    final: "Those are the pods.",
  },
  "describe the worker": {
    steps: [{ tool: "k8s.describe", args: { kind: "pods", name: "worker-5c4d-xyz" } }],
    final: "It keeps crashing.",
  },
  "read the worker logs": {
    steps: [{ tool: "k8s.logs", args: { pod: "worker-5c4d-xyz", previous: true } }],
    final: "It ran out of memory.",
  },
  "scale web to five": {
    steps: [{ tool: "k8s.scale", args: { name: "web", replicas: 5 } }],
    final: "Scaled on dev.",
  },
  "scale production web to nine": {
    steps: [{ tool: "k8s.scale", args: { name: "web", replicas: 9, context: "prod-eu" } }],
    final: "Production refused it.",
  },
  "force production web to nine": {
    steps: [
      {
        tool: "k8s.scale",
        args: { name: "web", replicas: 9, context: "prod-eu", allowProtected: true },
      },
    ],
    final: "Production scaled after the explicit flag.",
  },
  "diff the manifest": {
    steps: [{ tool: "k8s.diff", args: { path: "web.yaml" } }],
    final: "That is the diff.",
  },
  "apply the reviewed manifest": {
    steps: [{ tool: "k8s.apply", args: { path: "web.yaml", digest: reviewed } }],
    final: "Applied what was reviewed.",
  },
};

const delivered = async ({ plugins }, viewId) => {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  return snapshot.deliveries
    .filter(({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === viewId)
    .map(({ delivery }) => delivery.view.root);
};
const panel = async (client) => JSON.stringify((await delivered(client, "k8s")).at(-1) ?? "");
const status = async (client) => (await delivered(client, "k8s-status")).at(-1);

/** Sends a message and watches, while its turn runs, for a status segment that satisfies `want`. */
async function statusWhile(client, text, want) {
  const { ended } = await startMessage(client, text);
  const state = { over: false };
  void ended.then(() => {
    state.over = true;
    return true;
  });
  let seen;
  while (!state.over && seen === undefined) {
    const root = await status(client);
    if (root !== undefined && want(root)) seen = root;
    else await sleep(20);
  }
  await ended;
  return seen;
}

export async function kubernetes({ run, out, model, log }) {
  const kubectl = installFakeKubectl(join(out, "bin"));
  const calls = () =>
    readFileSync(join(out, "bin", "calls.log"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const changes = () => calls().filter((args) => ["scale", "apply"].includes(args[0]));
  writeFileSync(join(run.workspace, "web.yaml"), MANIFEST);
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "kubernetes");
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-kubernetes",
        packageId: "kubernetes",
        value: { kubectl, panelRows: 8 },
      },
    ],
    guard,
  );
  await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
  await sleep(1500);
  const shot = (name, options = {}) =>
    log(
      capture(run, join(out, name), {
        settle: 3,
        rows: 50,
        cellsOnly: true,
        timeout: 12,
        ...options,
      }),
    );
  const asked = [];
  peer.onPluginApproval((approval) => asked.push(approval.operation));

  for (const prompt of [
    "list the contexts",
    "show the pods",
    "describe the worker",
    "read the worker logs",
    "scale web to five",
    "scale production web to nine",
  ])
    await sendMessage(client, `please ${prompt}`);
  const tools = () =>
    transcript(client).then((rows) => rows.filter((entry) => entry.kind === "tool"));
  const result = async (pattern) => (await tools()).some((entry) => pattern.test(entry.content));
  check(
    "k8s.contexts marked prod-eu protected",
    (await result(/"protected"/u)) && (await result(/prod-eu/u)),
  );
  check("k8s.get showed the crashing pod with its restarts", await result(/CrashLoopBackOff/u));
  check(
    "describe and previous logs came back",
    (await result(/Back-off restarting failed container/u)) &&
      (await result(/panic: out of memory/u)),
  );
  check(
    "scale reached dev, with the context given explicitly",
    changes().some((args) => args.join(" ") === "scale deployment/web --replicas=5 --context=dev"),
  );
  check(
    "every change asked on its own (every call)",
    asked.some((text) => text.includes('"everyCall":true') && text.includes("replicas")),
  );
  check(
    "production was refused and nothing reached kubectl for it",
    (await result(/protected context/u)) &&
      !changes().some((args) => args.includes("--context=prod-eu")),
  );
  const named = await statusWhile(
    client,
    "please show the pods",
    (root) => root.text === "k8s dev",
  );
  check("the status line names the context while a turn runs", named?.text === "k8s dev");
  shot("kubernetes-1-transcript.png", { rows: 90 });

  await sendMessage(client, "please force production web to nine");
  check(
    "allowProtected let the one production change through",
    changes().some((args) => args.includes("--context=prod-eu")),
  );

  await sendMessage(client, "please diff the manifest");
  check(
    "the diff is a server dry run, tidied, with a digest",
    (await result(/replicas: 3/u)) && (await result(new RegExp(reviewed, "u"))),
  );
  writeFileSync(join(run.workspace, "web.yaml"), `${MANIFEST}# edited after the diff\n`);
  const before = changes().length;
  await sendMessage(client, "please apply the reviewed manifest");
  check(
    "a manifest edited after its diff was not applied",
    changes().length === before && (await result(/changed since k8s\.diff/u)),
  );
  writeFileSync(join(run.workspace, "web.yaml"), MANIFEST);
  await sendMessage(client, "please apply the reviewed manifest");
  check(
    "the reviewed manifest applied",
    changes().some((args) => args[0] === "apply"),
  );

  await pluginCommand(client, "k8s", "");
  const listed = await panel(client);
  check(
    "/k8s shows the pods table under the context badge",
    listed.includes('"table"') && listed.includes("worker-5c4d-xyz") && listed.includes("dev"),
  );
  shot("kubernetes-2-panel.png");
  await viewAction(
    client,
    await until("the context choice", () => findAction(client, "k8s", /^context$/u)),
    {
      kind: "choice",
      optionId: "prod-eu",
    },
  );
  await until("prod-eu in the danger tone", async () =>
    (await panel(client)).includes('"tone":"danger"'),
  );
  shot("kubernetes-3-protected.png");
  await viewAction(
    client,
    await until("the describe box", () => findAction(client, "k8s", /^describe$/u)),
    {
      kind: "input",
      text: "pods/worker-5c4d-xyz",
    },
  );
  await until("the description", async () => (await panel(client)).includes("Back-off restarting"));
  await viewAction(
    client,
    await until("the diff box", () => findAction(client, "k8s", /^diff-path$/u)),
    {
      kind: "input",
      text: "web.yaml",
    },
  );
  await until("the diff node", async () => (await panel(client)).includes('"kind":"diff"'));
  shot("kubernetes-4-diff.png");

  // kubectl's current context moves to a protected one: the next message draws it in the danger tone.
  writeFileSync(join(out, "bin", "fixtures", "current"), "prod-eu\n");
  const prod = await statusWhile(client, "please show the pods", (root) => root.kind === "badges");
  check(
    "the status line shows the protected context in the danger tone",
    prod?.items?.[0]?.label === "k8s prod-eu" && prod.items[0].tone === "danger",
  );
}
