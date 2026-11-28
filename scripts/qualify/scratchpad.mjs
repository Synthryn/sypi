// Scratchpad end to end on the real runtime: the model writes a notes pad (approved), /pad shows it
// formatted, "Add to pad" puts text in the inbox, Pin keeps a pad above the list, the model reads
// the pad back, and the files are plain markdown in the package's data folder for this workspace.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const PLAN = "# Plan\n\n- [ ] ship the pad\n- [x] write tests";
export const scripts = {
  "keep a plan pad": {
    steps: [{ tool: "pad.write", args: { name: "plan", text: PLAN } }],
    final: "Noted.",
  },
  "read the plan pad": { steps: [{ tool: "pad.read", args: { name: "plan" } }], final: "Read." },
  "add to the plan": {
    steps: [{ tool: "pad.write", args: { name: "plan", text: "- [ ] release" } }],
    final: "Added.",
  },
};

const view = async ({ plugins }, viewId) => {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const shown = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === viewId,
  );
  return JSON.stringify(shown.at(-1)?.delivery.view.root ?? "");
};

export async function scratchpad({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "scratchpad");
  const stopApprovals = autoApprove(client);
  const shot = (name) =>
    log(capture(run, join(out, name), { settle: 4, rows: 46, cellsOnly: true, timeout: 30 }));

  await sendMessage(client, "keep a plan pad");
  const pads = join(run.state, "data", "scratchpad", "pads");
  const [workspaceFolder] = readdirSync(pads);
  const library = join(pads, workspaceFolder ?? "");
  check(
    "the pad is a plain markdown file in the data folder, kept per workspace",
    readFileSync(join(library, "plan.md"), "utf8") === PLAN,
  );

  await pluginCommand(client, "pad", "plan");
  const shown = await until("the pad panel", async () => {
    const root = await view(client, "scratchpad");
    return root.includes("ship the pad") ? root : undefined;
  });
  check(
    "the panel shows the pad formatted: heading apart, boxes as glyphs, with Attach to message",
    shown.includes('"text":"Plan"') &&
      shown.includes("[ ] ship the pad") &&
      shown.includes("[x] write tests") &&
      shown.includes("client:insert:payload:pad"),
  );

  await pluginCommand(client, "pad-add", "an idea from a selection");
  await until("the inbox pad", async () =>
    (await view(client, "scratchpad")).includes("an idea from a selection"),
  );
  check(
    "Add to pad put the text in the inbox pad",
    readFileSync(join(library, "inbox.md"), "utf8") === "an idea from a selection",
  );

  await pluginCommand(client, "pad", "plan");
  await viewAction(
    client,
    await until("the Pin button", () => findAction(client, "scratchpad", /^pin$/u)),
    { kind: "press" },
  );
  check(
    "Pin is remembered in the workspace's folder",
    (await until("the pin file", () => {
      try {
        return readFileSync(join(library, ".pinned"), "utf8");
      } catch {
        return undefined;
      }
    })) === "plan",
  );
  await pluginCommand(client, "pad", "inbox");
  check(
    "the pinned pad stays above the list while another is chosen",
    (
      await until("the pinned group", async () => {
        const root = await view(client, "scratchpad");
        return root.includes('"nodeId":"pinned"') ? root : undefined;
      })
    ).includes("◆ plan"),
  );
  shot("scratchpad-1-pinned.png");

  await sendMessage(client, "add to the plan");
  await sendMessage(client, "read the plan pad");
  const results = (await transcript(client)).flatMap((entry) => {
    try {
      return entry.kind === "tool" ? [JSON.parse(entry.content)] : [];
    } catch {
      return [];
    }
  });
  check(
    "the read result returns the pad with the line the model appended",
    results.some((r) => r.name === "plan" && r.text === `${PLAN}\n- [ ] release`),
  );
  stopApprovals();
}
