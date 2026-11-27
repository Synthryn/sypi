// Plan mode end to end: /plan, a held edit, the agent's plan as a card with Approve / Revise / Cancel,
// Approve, and the todo list seeded from the plan. Captured as the status chip, the waiting plan and
// the finished transcript.
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const PLAN = {
  title: "Rework login",
  steps: [
    { text: "Read the session code", files: ["src/session.ts"] },
    { text: "Change the expiry check", files: ["src/session.ts", "src/auth.ts"] },
    { text: "Cover it with tests", files: ["test/session.test.ts"] },
  ],
  risks: ["Existing sessions are signed out", "The refresh token format must not change"],
};

/** What the scripted model does for each prompt. */
export const scripts = {
  "edit the readme": {
    tool: "edit",
    args: {
      path: "README.md",
      expectedRevision: `sha256:${"0".repeat(64)}`,
      replacement: "changed\n",
      intent: null,
    },
  },
  "plan the login rework": { tool: "submit", args: PLAN },
  "carry on": {
    tool: "todo",
    args: {
      op: "init",
      phases: [{ name: PLAN.title, items: PLAN.steps.map((step) => step.text) }],
      phase: null,
      task: null,
      items: null,
      intent: null,
    },
  },
};

/** The newest plan-mode panel's text, one node per line. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "plan-mode",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function plan({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model.provider);
  await installPlugin(client, "plan");
  await sleep(1500);
  const shot = (name, options) => log(capture(run, join(out, name), options));

  // Checkpoint 1: /plan turns plan mode on; the chip and the panel say so.
  await pluginCommand(client, "plan", "");
  await sendMessage(client, "please edit the readme");
  shot("plan-1-planning.png", { settle: 3, cellsOnly: true });
  // The refused call leaves no row; what matters is that the turn ended and nothing was written.
  const rows = await transcript(client);
  check(
    "the edit was held: the turn ended and README.md was not written",
    rows.some((entry) => entry.kind === "assistant" && /Done/u.test(entry.content)) &&
      !existsSync(join(run.workspace, "README.md")),
  );

  // Checkpoint 2: the agent's plan arrives as a card, with the decisions waiting in the panel.
  await sendMessage(client, "plan the login rework");
  await until("the plan to wait for a decision", async () =>
    (await panel(client)).includes("Phase: review"),
  );
  shot("plan-2-review.png", { settle: 3, rows: 60, cellsOnly: true });
  check(
    "the plan came back as a result card",
    (await transcript(client)).some(
      (entry) => entry.kind === "tool" && /"type":"plan"/u.test(entry.content),
    ),
  );

  // Checkpoint 3: Approve ends plan mode; the agent seeds the todo list from the plan's steps.
  const approve = await until("the Approve button", () =>
    findAction(client, "plan-mode", /^approve$/u),
  );
  await viewAction(client, approve, { kind: "press" });
  await until("the plan to be approved", async () =>
    (await panel(client)).includes("Phase: approved"),
  );
  await sendMessage(client, "carry on with the plan");
  await sleep(1500);
  shot("plan-3-approved.png", { settle: 3, rows: 60, cellsOnly: true });
  const todos = (await client.rpc("client.runtime.open", {})).todos ?? [];
  check(
    "the todo list holds the plan's steps",
    todos[0]?.name === PLAN.title &&
      JSON.stringify(todos[0]?.items?.map((item) => item.content)) ===
        JSON.stringify(PLAN.steps.map((step) => step.text)),
  );
}
