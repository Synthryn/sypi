import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BatchActivity, RunTools } from "../../../../packages/runtime/src/agent/run-tools.ts";
import type { ActivityEvent } from "../../../../packages/protocol/src/event-contract.ts";
import type { JournalScope } from "../../../../packages/runtime/src/storage/journal.ts";
import { TodoStore } from "../../../../packages/runtime/src/tools/todo.ts";
import { Redactor } from "../../../../packages/runtime/src/redaction/redactor.ts";

const SLACK = "xoxb-123456789012-abcdefghijkl";
const NPM = `npm_${"a1B2c3D4e5".repeat(4).slice(0, 36)}`;
const PEM = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\n-----END PRIVATE KEY-----";

const source = (values: string[]) => {
  const listeners: (() => void)[] = [];
  return {
    source: {
      values: () => values,
      onChange: (listener: () => void) => void listeners.push(listener),
    },
    change: (next: string[]) => {
      values.splice(0, values.length, ...next);
      for (const listener of listeners) listener();
    },
  };
};

describe("Redactor", () => {
  it("masks provider keys, bearer tokens, private keys and .env assignments and keeps the rest", () => {
    const redactor = new Redactor();
    const text = [
      `slack ${SLACK} and ${NPM}`,
      "Authorization: Bearer abcdefgh12345678",
      PEM,
      "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwx",
      "SECRET_KEY_BASE=hunter2hunter2",
      "ordinary line: src/app.ts",
    ].join("\n");
    const masked = redactor.text("transcript", text);
    for (const secret of [SLACK, NPM, "abcdefgh12345678", "MIIEvQIBADANBgkq", "hunter2hunter2"])
      expect(masked).not.toContain(secret);
    expect(masked).not.toContain("sk-proj-");
    expect(masked).toContain("SECRET_KEY_BASE=[redacted]");
    expect(masked).toContain("ordinary line: src/app.ts");
  });

  it("masks the token shapes of the Google, GitLab, Cursor, Devin and Z.AI sign-ins", () => {
    const shapes = [
      `1//0${"a1B2c3D4e5".repeat(4)}`,
      `GOCSPX-${"a1B2c3D4e5".repeat(3)}`,
      `gldt-${"a1B2c3D4e5".repeat(3)}`,
      `crsr_${"a1B2c3D4e5".repeat(3)}`,
      `devin-session-token$${"a1B2c3D4e5".repeat(3)}`,
      `${"0123456789abcdef".repeat(2)}.A1b2C3d4E5f6`,
    ];
    const masked = new Redactor().text(
      "log",
      shapes.map((shape) => `value ${shape} end`).join("\n"),
    );
    for (const shape of shapes) expect(masked).not.toContain(shape);
    expect(masked.split("\n")).toEqual(shapes.map(() => "value [redacted] end"));
  });

  it("masks GitHub device-login tokens and fine-grained tokens", () => {
    const oauth = `gho_${"a1B2c3D4e5".repeat(4)}`;
    const fine = `github_pat_${"a1B2c3D4e5".repeat(5)}`;
    const masked = new Redactor().text("log", `token ${oauth} then ${fine} done`);
    expect(masked).toBe("token [redacted] then [redacted] done");
  });

  it("applies user patterns and reports the ones that cannot compile", () => {
    const redactor = new Redactor({ patterns: ["ACME-[0-9]{6}", "(", "/internal-[a-z]+/i", "a*"] });
    expect(redactor.text("log", "ticket ACME-123456 host INTERNAL-box")).toBe(
      "ticket [redacted] host [redacted]",
    );
    expect(redactor.invalidPatterns).toEqual(["(", "a*"]);
  });

  it("masks values under token keys and Bearer credentials but keeps bearer prose", () => {
    const redactor = new Redactor();
    const jwt = `eyJ${"a".repeat(10)}.${"b".repeat(10)}.${"c".repeat(10)}`;
    for (const secret of [SLACK, jwt, "Zx9Kq2Lm4Pw8Rt6Vb3Nc7", `ghp_${"A1b2".repeat(6)}`]) {
      expect(redactor.text("log", `{"token": "${secret}"}`)).toBe('{"token": [redacted]}');
      expect(redactor.text("log", `access_token=${secret}`)).toBe("access_token=[redacted]");
      expect(redactor.text("log", `Bearer ${secret}`)).toBe("Bearer [redacted]");
    }
    expect(redactor.text("log", "send a bearer token in the header")).toBe(
      "send a bearer token in the header",
    );
    expect(redactor.text("log", "password: hunter2")).toBe("password: [redacted]");
    expect(redactor.text("log", "GITHUB_TOKEN=hunter2abc")).toBe("GITHUB_TOKEN=[redacted]");
    expect(redactor.text("log", "apiKey=short")).toBe("apiKey=[redacted]");
  });

  it("leaves a surface alone when it is switched off, and uses the configured mask", () => {
    const redactor = new Redactor({ surfaces: { log: false }, mask: "***" });
    expect(redactor.text("log", `key ${SLACK}`)).toContain(SLACK);
    expect(redactor.text("display", `key ${SLACK}`)).toBe("key ***");
    redactor.configure({ surfaces: { log: true } });
    expect(redactor.text("log", `key ${SLACK}`)).toBe("key ***");
  });

  it("masks every string of a JSON value and keeps its shape", () => {
    const value = { a: [SLACK, 3, null], b: { token: "plain-token-value", n: true } };
    expect(new Redactor().data("transcript", value)).toEqual({
      a: ["[redacted]", 3, null],
      b: { token: "plain-token-value", n: true },
    });
  });

  it("gives the model and logs placeholders while the executing tool gets the real value back", () => {
    const vault = new Redactor().vault();
    const command = `curl -H "Authorization: Bearer abcdefgh12345678" ${SLACK}`;
    const shown = vault.conceal(command);
    expect(shown).not.toContain(SLACK);
    expect(shown).not.toContain("abcdefgh12345678");
    expect(vault.conceal(command)).toBe(shown);
    expect(vault.conceal(shown)).toBe(shown);
    expect(vault.reveal(shown)).toContain(SLACK);
    expect(vault.reveal(shown)).toContain("abcdefgh12345678");
    expect(vault.reveal("[redacted:99]")).toBe("[redacted:99]");
  });

  it("also masks a held secret that later appears bare, but not a short one", () => {
    const vault = new Redactor().vault();
    // The password is only recognised next to its key; after that it is held.
    const first = vault.conceal("password=hunter2hunter2 and pin=ab12");
    expect(first).not.toContain("hunter2hunter2");
    const later = vault.conceal("the server accepted hunter2hunter2 for the login, pin 42");
    expect(later).not.toContain("hunter2hunter2");
    expect(vault.reveal(later)).toContain("accepted hunter2hunter2 for");
    // A short value is never matched on its own, so ordinary text stays whole.
    const short = new Redactor().vault();
    short.conceal("password=abc123");
    expect(short.conceal("abc123 is a plain word here")).toBe("abc123 is a plain word here");
  });
});

describe("tool activity", () => {
  const directories: string[] = [];
  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  });

  it("masks the transcript intent while the call keeps the real arguments", () => {
    const directory = mkdtempSync(join(tmpdir(), "redaction-"));
    directories.push(directory);
    const events: ActivityEvent[] = [];
    const scope = { clientId: "c", submissionId: "s" } as unknown as JournalScope;
    const tools = new RunTools({ todos: new TodoStore(directory), heartbeatMs: 0 });
    const activity = new BatchActivity(tools, scope, (event) => events.push(event));
    const call = {
      kind: "command",
      executable: "/usr/bin/curl",
      argv: ["-u", `x:${SLACK}`, SLACK],
    };
    activity.intent("call-1", call, undefined);
    const intent = events.find((event) => event.kind === "run.intent");
    expect(intent?.kind === "run.intent" ? intent.text : "").not.toContain("xoxb-123456789012");
    expect(call.argv).toContain(SLACK);

    tools.redactor.configure({ surfaces: { transcript: false } });
    activity.intent("call-2", call, undefined);
    const second = events.filter((event) => event.kind === "run.intent")[1];
    expect(second?.kind === "run.intent" ? second.text : "").toContain("xoxb-123456789012");
  });

  it("masks a secret the transcript already hid wherever it later appears bare, within the runtime's redactor", () => {
    const directory = mkdtempSync(join(tmpdir(), "redaction-"));
    directories.push(directory);
    const tools = new RunTools({ todos: new TodoStore(directory), heartbeatMs: 0 });
    const seen = tools.redactor.text("transcript", "SECRET_KEY_BASE=hunter2hunter2");
    expect(seen).toBe("SECRET_KEY_BASE=[redacted]");
    // No pattern recognizes this line; only the held secret does.
    expect(tools.redactor.text("transcript", "next: echo hunter2hunter2 | wc")).toBe(
      "next: echo [redacted] | wc",
    );
    expect(tools.redactor.data("transcript", { out: "got hunter2hunter2" })).toEqual({
      out: "got [redacted]",
    });
    // Short strings and unrelated text stay; other surfaces do not learn from the transcript.
    expect(tools.redactor.text("transcript", "a hunter2 here")).toBe("a hunter2 here");
    expect(tools.redactor.text("display", "echo hunter2hunter2")).toBe("echo hunter2hunter2");
    tools.redactor.configure({ surfaces: { transcript: false } });
    expect(tools.redactor.text("transcript", "echo hunter2hunter2")).toBe("echo hunter2hunter2");
  });

  describe("stored secrets", () => {
    it("masks a stored value no pattern recognizes, and only from length heldMinLength", () => {
      const held = source(["plainstoredvalue", "short"]);
      const redactor = new Redactor();
      redactor.watchStored(held.source);
      expect(redactor.text("transcript", "out: plainstoredvalue and short")).toBe(
        "out: [redacted] and short",
      );
      expect(redactor.text("log", "plainstoredvalue")).toBe("[redacted]");
      expect(redactor.text("transcript", "ordinary text")).toBe("ordinary text");
    });

    it("follows changes and the setting", () => {
      const held = source([]);
      const redactor = new Redactor();
      redactor.watchStored(held.source);
      expect(redactor.text("transcript", "rotatedvalue1")).toBe("rotatedvalue1");
      held.change(["rotatedvalue1"]);
      expect(redactor.text("transcript", "rotatedvalue1")).toBe("[redacted]");
      redactor.configure({ storedSecrets: false });
      expect(redactor.text("transcript", "rotatedvalue1")).toBe("rotatedvalue1");
      redactor.configure({ storedSecrets: true, heldMinLength: 20 });
      expect(redactor.text("transcript", "rotatedvalue1")).toBe("rotatedvalue1");
    });

    it("masks the JSON-escaped form of a value with a quote or backslash", () => {
      const redactor = new Redactor();
      redactor.watchStored(source(['pa"ss\\word-long']).source);
      expect(redactor.text("transcript", 'raw pa"ss\\word-long')).toBe("raw [redacted]");
      expect(redactor.text("transcript", '{"k":"pa\\"ss\\\\word-long"}')).toBe(
        '{"k":"[redacted]"}',
      );
      expect(redactor.text("transcript", "unrelated")).toBe("unrelated");
    });

    it("keeps masking with the other sources when one cannot be read", () => {
      const redactor = new Redactor();
      redactor.watchStored({
        values: () => {
          throw new Error("store unavailable");
        },
        onChange: () => undefined,
      });
      redactor.watchStored(source(["goodstoredvalue"]).source);
      expect(redactor.text("transcript", "goodstoredvalue")).toBe("[redacted]");
    });
  });

  it("honours the configured shortest held secret", () => {
    const redactor = new Redactor();
    redactor.text("transcript", "SECRET_KEY_BASE=abcd1234");
    expect(redactor.text("transcript", "echo abcd1234")).toBe("echo [redacted]");
    redactor.configure({ heldMinLength: 12 });
    expect(redactor.text("transcript", "echo abcd1234")).toBe("echo abcd1234");
    redactor.configure({ heldMinLength: 8 });
    expect(redactor.text("transcript", "echo abcd1234 and other text")).toBe(
      "echo [redacted] and other text",
    );
  });
});
