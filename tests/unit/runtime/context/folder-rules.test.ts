import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { contextSettings } from "../../../../packages/runtime/src/profiles/context-settings.ts";
import { loadConfiguredRuleFiles } from "../../../../packages/runtime/src/context/rule-files.ts";
import { captureProviderRequestContext } from "../../../../packages/runtime/src/context/request-context.ts";
import {
  appendAdmittedUserMessage,
  appendAssistantMessage,
  appendToolResults,
} from "../../../../packages/runtime/src/context/request-conversation.ts";
import {
  openJournal,
  type JournalScope,
  type OpenJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";

type Admitted = Parameters<typeof captureProviderRequestContext>[0]["admitted"];

const profileId = "folder-rules-profile";
const account = { provider: "responses", accountBindingId: "folder-rules-account" } as const;
let temporary: string;
let root: string;
let journal: OpenJournal;

const put = (path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

const big = (name: string): string => `${name} ${"x".repeat(30 * 1024)}`;

beforeEach(async () => {
  temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-folder-rules-"));
  root = join(temporary, "work");
  mkdirSync(join(root, ".git"), { recursive: true });
  journal = await openJournal(join(temporary, "journal.sqlite"));
});
afterEach(async () => {
  await journal.close();
  rmSync(temporary, { recursive: true, force: true });
});

/** A turn in `root`: `use` records one finished tool call, `next` builds the request after it. */
async function turn() {
  const settings = contextSettings({ ruleUserFile: "" });
  const ruleFiles = await loadConfiguredRuleFiles(root, settings);
  const scope: JournalScope = {
    identity: { runtimeId: "folder-r", historyId: "folder-h", sessionId: "folder-s" },
    clientId: "folder-client",
    submissionId: "folder-turn",
  };
  const message = { text: "Look at the web package." };
  await journal.admit({ scope, payload: { profileId, message } });
  const admitted = {
    admission: {
      scope,
      profileId,
      receipt: {},
      message,
      profile: {
        profile: {
          profileId,
          sections: { instructions: { values: { text: "" } }, context: { values: {} } },
        },
      },
    },
    execution: { profileId, runId: "folder-run", generation: "g", configRevision: "c" },
    skillInstructions: {
      status: "ready",
      skills: [],
      hasCurrentAuthority: () => true,
      isCurrent: async () => true,
    },
    ruleFiles,
    folderRules: {
      root,
      below: (folders: readonly string[]) =>
        loadConfiguredRuleFiles(root, settings, process.env, { folders, loaded: ruleFiles.text }),
    },
  } as unknown as Admitted;
  await appendAdmittedUserMessage(journal, admitted);
  let step = 0;
  return {
    use: async (
      path: string,
      result: object = { status: "completed", operation: "read", text: "x", revision: "r" },
    ) => {
      const callId = `call-${++step}`;
      await appendAssistantMessage({
        journal,
        admitted,
        ...account,
        requestId: `reply-${step}`,
        apiKey: "folder-key",
        text: "",
        opaque: [
          {
            type: "function_call",
            call_id: callId,
            name: "read",
            arguments: JSON.stringify({ path, range: null }),
          },
        ],
      });
      if ((result as { status: string }).status === "completed") {
        await journal.recordIntent(scope, callId, { kind: "managed-file-read" });
        await journal.recordResult(scope, callId, "completed");
      }
      await appendToolResults({
        journal,
        admitted,
        ...account,
        results: [{ callId, result }] as unknown as Parameters<
          typeof appendToolResults
        >[0]["results"],
      });
    },
    next: async () => {
      const { fields, trailingContext } = await captureProviderRequestContext({
        journal,
        admitted,
        ...account,
        requestId: `request-${++step}`,
        apiKey: "folder-key",
        tools: new Set(["read"]),
      });
      return {
        system: fields["instructions"],
        input: fields["input"] as unknown[],
        tail: trailingContext,
      };
    },
  };
}

it("sends a subfolder's rules from the request after the first read there, and keeps them", async () => {
  put("AGENTS.md", "Root rule.");
  put("packages/AGENTS.md", "Packages rule.");
  put("packages/web/AGENTS.md", "Web rule.");
  put("packages/api/AGENTS.md", "Api rule.");
  const run = await turn();
  const before = await run.next();
  expect(JSON.stringify(before)).not.toContain("Web rule.");

  await run.use("packages/web/src.ts");
  const after = await run.next();
  expect(after.tail).toMatch(
    /### packages\/AGENTS\.md\nPackages rule\.[\s\S]*### packages\/web\/AGENTS\.md\nWeb rule\./u,
  );
  expect(JSON.stringify(after.input.at(-1))).toContain("Web rule.");
  expect(after.tail).not.toContain("Api rule.");
  expect(after.tail).not.toContain("Root rule.");
  // What a provider has cached is untouched: only the last item differs.
  expect(after.system).toBe(before.system);

  await run.use("notes.ts");
  const later = await run.next();
  expect(later.tail).toContain("Web rule.");
  expect(later.input.slice(0, after.input.length - 1)).toEqual(after.input.slice(0, -1));
});

it("reads no rules for a refused read, an installed package or a folder outside the workspace", async () => {
  put("packages/web/AGENTS.md", "Web rule.");
  put("node_modules/dep/AGENTS.md", "Dependency rule.");
  mkdirSync(join(temporary, "other"));
  writeFileSync(join(temporary, "other", "AGENTS.md"), "Outside rule.");
  symlinkSync(join(temporary, "other"), join(root, "linked"), "junction");
  const run = await turn();
  await run.use("packages/web/src.ts", { status: "denied", reason: "policy" });
  await run.use("node_modules/dep/index.js");
  await run.use("../other/a.ts");
  await run.use("linked/a.ts");
  expect((await run.next()).tail).toBe("");
});

it("counts the rules already sent toward the total limit and never repeats their text", async () => {
  // Four files of 30 KiB: the workspace's own and two subfolders' fit in 96 KiB, the last does not.
  put("AGENTS.md", big("root"));
  put("a/AGENTS.md", big("first"));
  put("b/AGENTS.md", big("second"));
  put("c/AGENTS.md", big("third"));
  put("d/AGENTS.md", big("root"));
  const run = await turn();
  for (const folder of ["a", "b", "c", "d"]) await run.use(`${folder}/file.ts`);
  const { tail } = await run.next();
  expect(tail).toContain("### a/AGENTS.md\nfirst");
  expect(tail).toContain("### b/AGENTS.md\nsecond");
  expect(tail).not.toContain("### c/AGENTS.md");
  expect(tail).not.toContain("### d/AGENTS.md");
});
