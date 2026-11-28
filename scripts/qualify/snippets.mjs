// Snippets end to end on the real runtime: the model saves a snippet with variables (approved every
// time), lists and reads it back, a markdown file in the workspace is imported, /snip <name> opens the
// panel with the form, the typed values reach the insert button's prepared text, and an export writes
// one markdown bundle into the workspace after approval.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  sleep,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const BODY = "Standup {{date}} for {{project|sypi}}\nDone: {{done}}\nNext: {{next}}";
export const scripts = {
  "save the standup snippet": {
    steps: [
      {
        tool: "snippets.save",
        args: {
          name: "standup",
          folder: "work",
          body: BODY,
          tags: ["daily"],
          description: "Daily standup note",
        },
      },
    ],
    final: "Saved.",
  },
  "list my snippets": { steps: [{ tool: "snippets.list", args: {} }], final: "Listed." },
  "read the standup": {
    steps: [{ tool: "snippets.get", args: { name: "standup", values: ["done=shipped"] } }],
    final: "Read.",
  },
};

const view = async ({ plugins }, viewId) => {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const shown = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === viewId,
  );
  return JSON.stringify(shown.at(-1)?.delivery.view.root ?? "");
};

export async function snippets({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "snippets");
  const stopApprovals = autoApprove(client);
  const shot = (name, options = {}) =>
    log(
      capture(run, join(out, name), {
        settle: 4,
        rows: 46,
        cellsOnly: true,
        timeout: 30,
        ...options,
      }),
    );

  await sendMessage(client, "save the standup snippet");
  const library = join(run.state, "data", "snippets", "snippets");
  const stored = readFileSync(join(library, "work", "standup.md"), "utf8");
  check(
    "the saved snippet is a markdown file in the data folder with its header and text",
    stored.startsWith("---\ndescription: Daily standup note\ntags: daily\n---\n") &&
      stored.includes(BODY),
  );
  await sendMessage(client, "list my snippets");
  await sendMessage(client, "read the standup");
  const results = (await transcript(client)).flatMap((entry) => {
    try {
      return entry.kind === "tool" ? [JSON.parse(entry.content)] : [];
    } catch {
      return [];
    }
  });
  check(
    "the list result names the snippet with folder and tags",
    results.some((r) =>
      r.rows?.some((row) => row[0] === "standup" && row[1] === "work" && row[2] === "daily"),
    ),
  );
  check(
    "the read result fills the given value, the built-ins and the fallback, and names what is missing",
    results.some(
      (r) =>
        r.ref === "work/standup" &&
        r.missing?.join() === "next" &&
        r.text?.includes("Done: shipped") &&
        r.text.includes("for sypi") &&
        !r.text.includes("{{date}}"),
    ),
  );

  mkdirSync(join(run.workspace, "prompts"), { recursive: true });
  writeFileSync(
    join(run.workspace, "prompts", "review.md"),
    "---\ndescription: Review a diff\ntags: pr\n---\nReview {{file}} for bugs and style.\n",
  );
  await pluginCommand(client, "snip", "import prompts");
  await until("the imported snippet", async () =>
    (await view(client, "snippets")).includes("review"),
  );

  const longBody = "A long reusable paragraph that no button id could carry whole. ".repeat(40);
  writeFileSync(
    join(run.workspace, "prompts", "long.md"),
    `---\ndescription: Long text\n---\n${longBody}\n`,
  );
  await pluginCommand(client, "snip", "import prompts/long.md");
  await pluginCommand(client, "snip", "long");
  const held = await until("the long snippet's held text", async () => {
    const shown = await view(client, "snippets");
    return shown.includes("client:insert:payload:whole") ? shown : undefined;
  });
  check(
    "a snippet longer than a button id is held by the view and inserted by reference to it",
    held.includes("client:copy:payload:whole") && held.includes('"nodeId":"payload:whole"'),
  );

  await pluginCommand(client, "snip", "standup");
  await until("the form", async () => (await view(client, "snippets")).includes("var:done"));
  await viewAction(
    client,
    await until("the done field", () => findAction(client, "snippets", /^var:done$/u)),
    {
      kind: "input",
      text: "wrote tests",
    },
  );
  await viewAction(
    client,
    await until("the next field", () => findAction(client, "snippets", /^var:next$/u)),
    {
      kind: "input",
      text: "capture it",
    },
  );
  const filled = await until("the insert button with the filled text", async () => {
    const shown = await view(client, "snippets");
    return shown.includes("client:insert:") && shown.includes("Done: wrote tests")
      ? shown
      : undefined;
  });
  check(
    "the insert button carries the text with the typed values, the date and the fallback",
    /client:insert:Standup \d{4}-\d{2}-\d{2} for sypi\\nDone: wrote tests\\nNext: capture it/u.test(
      filled,
    ),
  );
  shot("snippets-1-form.png");

  await pluginCommand(client, "snip", "export");
  await sleep(500);
  const exported = await until("the exported bundle", () => {
    try {
      return readFileSync(join(run.workspace, "snippets-export.md"), "utf8");
    } catch {
      return undefined;
    }
  });
  check(
    "the export is one markdown bundle holding both snippets with their names",
    exported.includes("name: standup\nfolder: work") && exported.includes("name: review"),
  );
  await pluginCommand(client, "snip", "");
  shot("snippets-2-library.png");
  stopApprovals();
}
