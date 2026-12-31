import { expect, it } from "vitest";
import type { RuntimeContext } from "../../../../packages/runtime/src/service/application/context.ts";
import { folderPermissionPrompt } from "../../../../packages/runtime/src/service/application/folder-permission-prompt.ts";
import { initialSession } from "../../../../packages/runtime/src/service/application/session-state.ts";
import { AskBroker } from "../../../../packages/runtime/src/tools/ask.ts";

const FOLDER = "/work/app";
type Session = ReturnType<RuntimeContext["windowOf"]>["session"];

/** A runtime with one window that answers each question with its button `press` picks, and the questions it showed. */
function window(press: (buttons: readonly string[]) => string | undefined) {
  const questions: string[] = [];
  const asks = new AskBroker();
  const session = initialSession(
    "/state",
    { id: "p", revision: "1" } as Session["profile"],
    false,
    {
      runtimeId: "r",
      historyId: "h",
      sessionId: "p",
    },
  );
  const ctx = {
    launchWorkspace: { identity: FOLDER },
    windows: new Map([["w", { session, generation: 1 }]]),
    windowListeners: new Set(),
    isAttached: () => true,
    runTools: { asks },
    fanout: (frame: Uint8Array) => {
      const { params } = JSON.parse(new TextDecoder().decode(frame)) as {
        params: { frame?: string };
      };
      const event = params.frame === undefined ? {} : JSON.parse(params.frame).event;
      if (event.kind !== "ask.requested") return true;
      questions.push(event.question);
      const label = press(event.options.map((option: { label: string }) => option.label));
      queueMicrotask(() =>
        asks.answer(event.askId, label === undefined ? null : { selected: [label], text: "" }),
      );
      return true;
    },
  } as unknown as RuntimeContext;
  const ask = (capabilities: readonly string[]) =>
    folderPermissionPrompt(ctx)({
      profileId: "p",
      folderIdentity: FOLDER,
      origin: "catalog",
      packageId: "deployer",
      name: "Deployer",
      digest: "d",
      capabilities,
      grantedFolder: "/work/other",
    });
  return { ask, questions };
}

const many = Array.from({ length: 200 }, (_, at) => `service.${"name-".repeat(4)}${at}`);

it("shows every capability before the card that gives them in every folder", async () => {
  const { ask, questions } = window(([yes]) => yes);
  expect(await ask(many)).toBe("allow");
  expect(questions.length).toBeGreaterThan(1);
  const shown = questions.flatMap((question) => question.split(/[\s,]+/u));
  for (const capability of many.slice(0, -1)) expect(shown).toContain(capability);
  expect(shown).toContain(`${many.at(-1)}.`);
});

it("takes a refusal of an early card as the refusal", async () => {
  const { ask, questions } = window((buttons) => buttons[1]);
  expect(await ask(many)).toBe("deny");
  expect(questions).toHaveLength(1);
});

it("asks a short list on one card", async () => {
  const { ask, questions } = window(([yes]) => yes);
  expect(await ask(["network", "files"])).toBe("allow");
  expect(questions).toEqual([
    "Permissions\nDeployer has permission only in /work/other. Give it permission in every folder?\nIt may use: network, files.",
  ]);
});
