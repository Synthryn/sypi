import { expect, it } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import { DEFAULTS, type Configuration } from "../src/config.ts";
import { Guard } from "../src/guard.ts";
import { Host, type Request } from "../src/host.ts";

const scope = (sessionId = "s1"): PluginHostScope => ({
  runtimeId: "r",
  historyId: "h",
  sessionId,
  profileId: "p",
  runId: "run",
  operationId: "op",
  generation: "g",
  configRevision: "c",
});
const rig = (over: Partial<Configuration> = {}, warn: (message: string) => void = () => {}) => {
  const config = { ...DEFAULTS, enabled: true, ...over };
  const request = (() =>
    Promise.resolve({ configRevision: "c", configuration: config })) as unknown as Request;
  return new Guard(new Host({ instanceId: "i" } as PluginHostInstance, request), warn);
};
const KEY = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");
const results = (...texts: string[]): PluginTransformInput => ({
  phase: "message.before_request",
  scope: scope(),
  run: { kind: "root" },
  messages: [],
  results: texts.map((text, at) => ({ id: `${at}.0`, text })),
});
const texts = (out: Awaited<ReturnType<Guard["hook"]>>) =>
  out.status === "replaced" && "results" in out.value ? out.value.results.map((r) => r.text) : [];
const TOKEN = /«secret:[0-9a-f]{12}»/u;
const tokenIn = (text: string | undefined) => TOKEN.exec(text ?? "")?.[0] ?? "no token";
const tool = (argv: string[], sessionId = "s1"): PluginTransformInput => ({
  phase: "tool.before_effect",
  scope: scope(sessionId),
  run: { kind: "root" },
  batchId: "b",
  tool: { kind: "command", callId: "c1", executable: "curl", argv, cwd: "/w", why: "call" },
});

it("keeps a key in a tool result out of the provider-bound text", async () => {
  const out = await rig().hook("o", results(`token=${KEY}\nok`, "nothing here"));
  const [first] = texts(out);
  expect(first).toBe(`token=${tokenIn(first)}\nok`);
  expect(JSON.stringify(out)).not.toContain(KEY);
});

it("finds listed values, private key blocks, JWTs and auth headers", async () => {
  const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----";
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r";
  const out = await rig({ values: ["hunter2-pass"] }).hook(
    "o",
    results(
      `${pem} and hunter2-pass`,
      `jwt ${jwt}`,
      "Authorization: Bearer abcdefghijklmnop1234",
      "https://u:pw12345@h/x",
    ),
  );
  const all = texts(out).join("|");
  for (const secret of ["MIIabc", "hunter2-pass", jwt, "abcdefghijklmnop1234", "pw12345"])
    expect(all).not.toContain(secret);
  expect(texts(out)[2]).toBe(`Authorization: Bearer ${tokenIn(texts(out)[2])}`);
});

it("puts the real value back in a tool call", async () => {
  const guard = rig();
  const token = tokenIn(texts(await guard.hook("o", results(KEY)))[0]);
  const out = await guard.hook("o", tool(["-H", `Authorization: token ${token}`, "https://x"]));
  expect(out).toMatchObject({
    status: "replaced",
    value: {
      tool: {
        kind: "command",
        callId: "c1",
        argv: ["-H", `Authorization: token ${KEY}`, "https://x"],
      },
    },
  });
  expect((await guard.hook("o", tool(["plain"]))).status).toBe("unchanged");
  expect((await guard.hook("o", tool(["«secret:000000000000»"]))).status).toBe("unchanged");
});

it("keeps one placeholder per secret across turns and separate per session", async () => {
  const guard = rig();
  const a = texts(await guard.hook("o", results(`one ${KEY}`)));
  const b = texts(await guard.hook("o", results(`other ${KEY} and ${KEY}`)));
  const token = tokenIn(a[0]);
  expect(a).toEqual([`one ${token}`]);
  expect(b).toEqual([`other ${token} and ${token}`]);
  expect((await guard.hook("o", tool([token], "s2"))).status).toBe("unchanged");
});

it("does nothing unless enabled", async () => {
  const guard = rig({ enabled: false });
  expect((await guard.hook("o", results(KEY))).status).toBe("unchanged");
});

it("gives every command the named secrets as environment and hides their values in output", async () => {
  const guard = rig({ environment: { DEPLOY_TOKEN: "tok-abc-123456", DB_PASS: "pw-xyz-987654" } });
  const out = await guard.hook("o", tool(["deploy"]));
  expect(out).toMatchObject({
    status: "replaced",
    value: {
      tool: {
        argv: ["deploy"],
        secretEnvironment: { DEPLOY_TOKEN: "tok-abc-123456", DB_PASS: "pw-xyz-987654" },
      },
    },
  });
  const shown = texts(await guard.hook("o", results("env: tok-abc-123456 / pw-xyz-987654")));
  expect(shown.join()).not.toMatch(/tok-abc-123456|pw-xyz-987654/u);
  expect((await rig().hook("o", tool(["deploy"]))).status).toBe("unchanged");
});

it("leaves prose about basic and bearer authentication alone", async () => {
  const prose = [
    "This guide gives a basic understanding of basic authentication.",
    "The basic configuration and basic architecture are described below.",
    "A bearer instrument_certificate is not a token.",
    "HTTP Basic Authentication is defined in RFC 7617.",
  ];
  const guard = rig();
  expect((await guard.hook("o", results(...prose))).status).toBe("unchanged");
  const headers = texts(await guard.hook("o", results("Authorization: Basic dXNlcjpwYXNz")));
  expect(headers[0]).not.toContain("dXNlcjpwYXNz");
});

it("does not hide a shape match where the same text later appears without its shape", async () => {
  const guard = rig();
  await guard.hook("o", results("https://u:parser@h/x"));
  expect((await guard.hook("o", results("fix the parser"))).status).toBe("unchanged");
});

it("cannot be made to reveal a secret by guessing its placeholder", async () => {
  const guard = rig();
  await guard.hook("o", results(KEY));
  expect((await guard.hook("o", tool(["«secret:1»"]))).status).toBe("unchanged");
});

it("restores a value in command arguments and file text, not in a search", async () => {
  const guard = rig();
  const token = tokenIn(texts(await guard.hook("o", results(KEY)))[0]);
  const run = (call: Record<string, unknown>) =>
    guard.hook("o", { ...tool([]), tool: { callId: "c1", ...call } } as PluginTransformInput);
  expect(
    await run({ kind: "write", path: "/w/.env", mode: "create", content: token }),
  ).toMatchObject({ value: { tool: { content: KEY } } });
  expect((await run({ kind: "search", path: "/w", query: token })).status).toBe("unchanged");
});

it("withholds a secret past the store's limit and says so once", async () => {
  const warnings: string[] = [];
  const guard = rig({}, (message) => warnings.push(message));
  const keys = Array.from({ length: 1026 }, (_, at) => `${KEY.slice(0, -6)}${100_000 + at}`);
  const shown = texts(await guard.hook("o", results(keys.join("\n"))));
  expect(shown[0]).not.toContain("ghp_");
  expect(shown[0]).toContain("«secret:withheld»");
  expect(warnings).toHaveLength(1);
});
