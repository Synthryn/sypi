import { expect, it } from "vitest";
import type { Cdp } from "../src/cdp.ts";
import { HarRecorder } from "../src/har.ts";

it("keeps no sign-in code, token or credential from a sign-in flow", () => {
  const handlers = new Map<string, (params: unknown, sessionId: string) => void>();
  const recorder = new HarRecorder();
  recorder.attach(
    {
      on: (method: string, listener: (params: unknown, sessionId: string) => void) =>
        handlers.set(method, listener),
    } as unknown as Cdp,
    "s",
  );
  const emit = (method: string, params: unknown) => handlers.get(method)?.(params, "s");
  const url = "https://user:pw-S1@id.example.test/cb?code=codeS2&page=ok&sig=sigS3";
  emit("Network.requestWillBeSent", {
    requestId: "1",
    timestamp: 1,
    wallTime: 1,
    request: {
      url,
      method: "GET",
      headers: {
        Authorization: "Bearer authS4",
        "X-Api-Key": "keyS5",
        Referer: "https://a.test/?code=refS6",
      },
    },
  });
  emit("Network.responseReceived", {
    requestId: "1",
    response: {
      status: 302,
      headers: { Location: "https://a.test/#access_token=locS7" },
    },
  });
  const archive = recorder.build({ url, title: url }, "0");
  const text = JSON.stringify(archive);
  expect(text).not.toMatch(/S[1-7]/u);
  expect(text).toContain("page=ok");
});

it.each([
  ["encoded once", (inner: string) => encodeURIComponent(inner)],
  ["encoded twice", (inner: string) => encodeURIComponent(encodeURIComponent(inner))],
  ["not encoded", (inner: string) => inner],
  ["beside a broken escape", (inner: string) => `%FF%zz${encodeURIComponent(inner)}`],
])("keeps no secret of an address inside another address, %s", (_name, encode) => {
  const handlers = new Map<string, (params: unknown, sessionId: string) => void>();
  const recorder = new HarRecorder();
  recorder.attach(
    {
      on: (method: string, listener: (params: unknown, sessionId: string) => void) =>
        handlers.set(method, listener),
    } as unknown as Cdp,
    "s",
  );
  const inner = "https://a.test/cb?code=codeS1#access_token=tokenS2";
  const url = `https://id.example.test/go?page=2&redirect_uri=${encode(inner)}&ticket=ticketS3&key=keyS4&sid=sidS5`;
  handlers.get("Network.requestWillBeSent")?.(
    {
      requestId: "1",
      timestamp: 1,
      wallTime: 1,
      request: { url, method: "GET", headers: { Referer: url } },
    },
    "s",
  );
  const text = JSON.stringify(recorder.build({ url, title: url }, "0"));
  expect(text).not.toMatch(/S[1-5]/u);
  expect(text).toContain("page=2");
  expect(text).toContain("a.test");
});

const encoded = encodeURIComponent;
it.each([
  ["after a harmless parameter", `?to=${encoded("https://a.test/cb?client_id=app&code=codeS1")}`],
  ["after one, encoded twice", `?to=${encoded(encoded("/cb?x=1&access_token=tokenS1"))}`],
  ["in a query that is one address", `?${encoded("https://a.test/cb?code=codeS1")}`],
  ["in a path segment", `/${encoded("https://a.test/cb?x=1&code=codeS1")}`],
  ["in a path segment before a parameter", `/${encoded("https://a.test/?code=codeS1")}/a=b`],
  ["in a password parameter", "?pwd=S1&pass=S1&passwd=S1&passphrase=S1"],
  ["after a semicolon", "/cb;code=codeS1"],
  ["with a slash in it", "?code=4/codeS1"],
  ["behind many parameters", `?${"k=".repeat(5000)}&code=codeS1`],
  ["in sign-in protocol parameters", "?SAMLResponse=S1&code_verifier=S1&state=S1&nonce=S1&otp=S1"],
  ["in a random path part", "/reset/aB3dEfGhS1JkLmNoPqRsTuVw"],
])("keeps no secret %s", (_name, rest) => {
  const recorder = new HarRecorder();
  const url = `https://id.example.test${rest}`;
  const text = JSON.stringify(recorder.build({ url, title: url }, "0"));
  expect(text).not.toContain("S1");
  expect(text).toContain("id.example.test");
});
