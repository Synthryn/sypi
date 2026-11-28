// research end to end with the fake model: `/research <question>` arms the question and the next
// request points the model at research.report. With the default researcher role (no web tools) the
// tool explains what is missing and runs nothing; with requireWebTools off, a planner child splits the
// question, researcher children answer the sub-questions in parallel (a follow-up round adds one),
// sources are deduplicated and numbered, a summary cites them (the made-up [7] is dropped), the report
// is saved in the plugin's data folder and the panel shows progress bars, the sources table and the report.
import { existsSync, readdirSync, readFileSync } from "node:fs";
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

const QUESTION = "How do tide pools stay alive?";
const PLAN = ["Which animals live in tide pools?", "How do they survive changing salinity?"];
const FOLLOW_UP = ["How do tide pools cope with low oxygen?"];

const answer = (text, ...urls) =>
  JSON.stringify({ answer: text, sources: urls.map((url) => ({ url, title: url, quote: "" })) });

/** What the scripted model answers: each child task is recognised by its opening line. */
export const scripts = {
  "look into tide pools": { steps: [{ tool: "research.report", args: { question: QUESTION } }] },
  "dig deep into tide pools": {
    steps: [{ tool: "research.report", args: { question: QUESTION } }],
    final: "The report is in.",
  },
  "Plan a research.": { steps: [{ text: JSON.stringify({ questions: PLAN }) }] },
  "Follow up a research.": { steps: [{ text: JSON.stringify({ questions: FOLLOW_UP }) }] },
  "Research this sub-question: Which animals": {
    steps: [
      {
        text: answer(
          "Anemones, crabs and sea stars live there [1][2].",
          "https://oceans.example/tidepools?utm_source=news",
          "https://wiki.example/Tide_pool",
        ),
      },
    ],
  },
  "Research this sub-question: How do they survive": {
    steps: [
      {
        text: answer(
          "They tolerate salt swings through osmoregulation [2]; see also [1].",
          "https://www.oceans.example/tidepools#salinity",
          "https://bio.example/osmoregulation",
        ),
      },
    ],
  },
  "Research this sub-question: How do tide pools cope": {
    steps: [
      { text: answer("Many breathe air at low tide [1].", "https://bio.example/osmoregulation/") },
    ],
  },
  "Write the summary of a research.": {
    steps: [{ text: "Tide pools stay alive by tolerating swings [1][2][3], not by magic [7]." }],
  },
};

/** The newest /research panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "research",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

async function settings(client, value) {
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  await peer.setPluginSettings(
    profileId,
    [{ origin: "local:sypi-research", packageId: "research", value }],
    peer.getProfileEditorState(profileId)?.guard,
  );
  await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
  await sleep(1500);
}

export async function research({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "research");
  await sleep(1500);
  const shot = (name, options = {}) =>
    log(
      capture(run, join(out, name), {
        settle: 3,
        rows: 60,
        cellsOnly: true,
        timeout: 20,
        ...options,
      }),
    );
  const results = async () =>
    (await transcript(client))
      .filter((entry) => entry.kind === "tool")
      .map((entry) => entry.content);

  // /research arms the question; nothing runs yet.
  await pluginCommand(client, "research", QUESTION);
  check(
    "/research arms the question",
    (await panel(client)).includes(`Ready to research: ${QUESTION}`),
  );
  check(
    "the Start button inserts the configured text",
    (await panel(client)).includes("client:insert:Run the research."),
  );

  // Default researcher role has no web tools: the tool says what to install and starts no child.
  await sendMessage(client, "look into tide pools");
  await until("the explanation", async () =>
    (await results()).some((text) => /search-fetch/u.test(text)),
  );
  check(
    "a researcher role without web tools is explained, naming web.search and web.fetch",
    (await results()).some((text) => /web\.search/u.test(text) && /web\.fetch/u.test(text)),
  );
  shot("research-1-no-web-tools.png");

  await settings(client, { requireWebTools: false, budgetSeconds: 120 });
  await sendMessage(client, "dig deep into tide pools");
  await until("the report", async () => (await panel(client)).includes("## Findings"), 60000);
  const text = await panel(client);
  check(
    "the sub-questions of both rounds were researched (progress bars, one per question)",
    [...PLAN, ...FOLLOW_UP].every((question) => text.includes(question)) &&
      (text.match(/"kind":"progress"/gu) ?? []).length === 3,
  );
  check(
    "the same page cited with tracking, www, a fragment or a slash is one source",
    (text.match(/"kind":"table"/gu) ?? []).length === 1 &&
      text.includes("oceans.example") &&
      !text.includes("utm_source=news&") &&
      (text.match(/osmoregulation/gu) ?? []).length >= 1,
  );
  const reports = join(run.state, "data", "research", "reports");
  const saved = existsSync(reports)
    ? readdirSync(reports).filter((name) => name.endsWith(".md"))
    : [];
  const markdown = saved[0] ? readFileSync(join(reports, saved[0]), "utf8") : "";
  check("the report was saved in the data folder", saved.length === 1);
  check(
    "three unique sources are numbered and the made-up citation [7] was dropped",
    /\n3\. \[/u.test(markdown) && !/\n4\. \[/u.test(markdown) && !markdown.includes("[7]"),
  );
  check(
    "the model got the report with its numbered citations",
    (await results()).some((result) => /## Sources/u.test(result) && /\[1\]/u.test(result)),
  );
  shot("research-2-report.png");

  // The saved path is offered to the client as a copy button; Refresh keeps the report.
  check("the panel offers to copy the saved report's path", text.includes("client:copy:"));
  await viewAction(
    client,
    await until("Refresh", () => findAction(client, "research", /^refresh$/u)),
    {
      kind: "press",
    },
  );
  await until("the refreshed panel", async () => (await panel(client)).includes("## Findings"));
  check("the report is disarmed once it ran", !(await panel(client)).includes("Ready to research"));
}
