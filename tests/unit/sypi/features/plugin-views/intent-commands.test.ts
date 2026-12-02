import { describe, expect, it } from "vitest";
import {
  runIntent,
  type Intent,
} from "../../../../../apps/sypi/src/features/plugin-views/intents.ts";

/** Package `acme` holds `tools.x` as an action id: it is `acme.tools`' command `x`, not acme's. */
function run(verb: Intent["verb"], text: string) {
  const ran: string[] = [];
  const known: Record<string, true> = {
    "plugin.command.acme.tools.x": true,
    "plugin.command.acme.grab": true,
  };
  const actions = {
    get: (id: string) => (known[id] === true ? {} : undefined),
    run: (id: string) => {
      ran.push(id);
      return Promise.resolve({ ok: true });
    },
  };
  const labels = {
    intentRefusedText: "refused",
    clipboardRefusedText: "clipboard refused",
    clipboardRead: "always",
    selectionRead: "always",
    maxPayloadBytes: 1000,
    clipboardSentText: "sent",
    clipboardFailedText: "failed",
  };
  const result = runIntent({ verb, text, nodeId: "n" }, {
    client: {},
    actions,
    copy: () => undefined,
    labels,
    packageId: "acme",
    payloads: new Map(),
    readText: () => Promise.resolve({ ok: true, text: "hi" }),
    pending: { current: undefined },
  } as never);
  return { result, ran };
}

describe("command names in client intents", () => {
  it("refuse a dotted name that would address another package's command", async () => {
    for (const [verb, text, refused] of [
      ["run", "tools.x", "refused"],
      ["clipboard", "tools.x", "clipboard refused"],
      ["selection", "tools.x", "clipboard refused"],
    ] as const) {
      const { result, ran } = run(verb, text);
      expect(await result).toBe(refused);
      expect(ran).toEqual([]);
    }
  });

  it("still run the package's own command", async () => {
    const own = run("run", "grab now");
    expect(await own.result).toBe("");
    expect(own.ran).toEqual(["plugin.command.acme.grab"]);
    const shared = run("clipboard", "grab");
    expect(await shared.result).toContain("sent");
    expect(shared.ran).toEqual(["plugin.command.acme.grab"]);
  });
});
