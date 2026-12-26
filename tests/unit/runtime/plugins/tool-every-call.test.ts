import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { setCommandSafety } from "../../../../packages/runtime/src/sessions/command-policy.ts";
import { describeCommand } from "../../../../packages/runtime/src/plugins/backends/command.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  pluginConsentPreparation,
  type PluginConsentTarget,
} from "../../../../packages/runtime/src/plugins/dispatch-effects.ts";
import type { EffectBackendContext } from "../../../../packages/runtime/src/plugins/effects.ts";

const occurrence = {
  instance: {
    profileId: "p",
    generation: "g",
    configRevision: "c",
    stateNamespace: "ns",
    package: { origin: "local:eval", id: "eval-kernel", digest: `sha256:${"a".repeat(64)}` },
  },
  runId: "run",
  configRevision: "c",
  permissionMode: "inherit-profile",
  operationId: "op",
};

async function setup() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-every-call-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  const grants = createGrantService({ store: journal.grants, workspaceId: root, notify() {} });
  const asked: PluginConsentTarget[] = [];
  /** What the person picks for the next prompt. */
  let answer: "once" | "workspace" = "once";
  const prepare = pluginConsentPreparation(
    grants.enforcement,
    async (target) => {
      asked.push(target);
      const offers = await grants.offers(target);
      const offer = offers.offers.find((item) => item.scope.kind === "workspace");
      await grants.decide(
        target.approvalId,
        target.target,
        {
          decision: answer === "once" ? "allow-once" : "always-workspace",
          offerId: answer === "once" ? offers.defaultOfferId : (offer?.id ?? ""),
          expectedEpoch: offers.epoch,
          revision: offers.revision,
          highRiskConfirmed: false,
        },
        () => true,
      );
      return true;
    },
    undefined,
    (effect) =>
      effect.kind === "command.prepare" ? describeCommand(effect.argv, effect.cwd) : undefined,
  );
  let serial = 0;
  const nextContext = (): EffectBackendContext => {
    serial += 1;
    return {
      occurrence,
      occurrenceId: `occ-${serial}`,
      actionId: `act-${serial}`,
      actionRevision: "1",
      signal: new AbortController().signal,
      deadline: performance.now() + 5000,
      assertCurrent() {},
    } as unknown as EffectBackendContext;
  };
  const command = async (argv: readonly string[]) =>
    await prepare(
      { kind: "command.prepare", argv, cwd: "." },
      nextContext(),
      (await grants.read("p")).epoch,
    );
  const call = async (everyCall: boolean, code = "print(1)") => {
    const context = nextContext();
    const epoch = (await grants.read("p")).epoch;
    return await prepare(
      {
        kind: "tool.invoke",
        toolId: "eval.run",
        revision: "r1",
        description: "Run a cell",
        arguments: { code },
        ...(everyCall ? { everyCall: true as const } : {}),
      },
      context,
      epoch,
    );
  };
  return {
    asked,
    call,
    command,
    grants,
    pick: (choice: "once" | "workspace") => {
      answer = choice;
    },
    close: async () => {
      await journal.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("an every-call tool refuses a saved grant: it offers none and prompts on each call", async () => {
  const t = await setup();
  try {
    t.pick("workspace");
    await expect(t.call(true)).rejects.toThrow("asks for approval on every call");
    expect((await t.grants.read("p")).grants).toEqual([]);
    t.pick("once");
    await t.call(true, "print(2)");
    await t.call(true, "print(3)");
    expect(t.asked).toHaveLength(3);
    expect(t.asked.every((target) => target.persistentUnavailableReason !== undefined)).toBe(true);
    expect(t.asked.map((target) => target.target.operation)).toEqual([
      expect.stringContaining("print(1)"),
      expect.stringContaining("print(2)"),
      expect.stringContaining("print(3)"),
    ]);
  } finally {
    await t.close();
  }
});

it("a grant saved for the same tool is not honoured once it asks on every call, and other tools are unaffected", async () => {
  const t = await setup();
  try {
    t.pick("workspace");
    await t.call(false);
    expect(t.asked).toHaveLength(1);
    await t.call(false);
    expect(t.asked).toHaveLength(1);
    t.pick("once");
    await t.call(true);
    expect(t.asked).toHaveLength(2);
  } finally {
    await t.close();
  }
});

it("a package's command that turns critical or matches an ask rule asks again despite a saved grant, and says so", async () => {
  const t = await setup();
  try {
    t.pick("workspace");
    await t.command(["npm", "test"]);
    await t.command(["npm", "test"]);
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]?.target.operation).toBe("Run npm test in .");

    setCommandSafety({ ask: ["npm test"] });
    t.pick("once");
    await t.command(["npm", "test"]);
    await t.command(["npm", "test"]);
    expect(t.asked).toHaveLength(3);
    expect(JSON.parse(t.asked[2]?.target.operation ?? "")).toEqual({
      kind: "command.prepare",
      command: "Run npm test in .",
      critical: 'matches the always-ask pattern "npm test"',
      everyCall: true,
    });
    t.pick("workspace");
    await expect(t.command(["rm", "-rf", "/"])).rejects.toThrow("asks every time");
  } finally {
    setCommandSafety({ ask: [] });
    await t.close();
  }
});
