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
const rig = (over: Partial<Configuration> = {}) => {
  const config = { ...DEFAULTS, enabled: true, ...over };
  const request = (() =>
    Promise.resolve({ configRevision: "c", configuration: config })) as unknown as Request;
  return new Guard(new Host({ instanceId: "i" } as PluginHostInstance, request));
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
  expect(first).toBe("token=«secret:1»\nok");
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
  expect(texts(out)[2]).toBe("Authorization: Bearer «secret:4»");
});

it("puts the real value back in a tool call", async () => {
  const guard = rig();
  await guard.hook("o", results(KEY));
  const out = await guard.hook("o", tool(["-H", "Authorization: token «secret:1»", "https://x"]));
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
  expect((await guard.hook("o", tool(["«secret:9»"]))).status).toBe("unchanged");
});

it("keeps one placeholder per secret across turns and separate per session", async () => {
  const guard = rig();
  const a = texts(await guard.hook("o", results(`one ${KEY}`)));
  const b = texts(await guard.hook("o", results(`other ${KEY} and ${KEY}`)));
  expect(a).toEqual(["one «secret:1»"]);
  expect(b).toEqual(["other «secret:1» and «secret:1»"]);
  expect((await guard.hook("o", tool(["«secret:1»"], "s2"))).status).toBe("unchanged");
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
