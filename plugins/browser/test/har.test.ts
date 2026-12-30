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

const address = (path: string) => {
  const url = `https://id.example.test${path}`;
  const har = new HarRecorder().build({ url, title: url }, "0");
  return JSON.stringify(har);
};

it.each([
  ["40 hex digits", "4f2a9c1e8b7d6a5f3e2c1b0a9f8e7d6c5b4a3f2e"],
  ["32 lower-case letters and digits", "k3j9x2m7q4w8z1r6t5y0u3i8o2p7a4s9"],
  ["parts joined by dots", "k3j9x2m7q4w8.z1r6t5y0u3i8.o2p7a4s9d1f6"],
])("keeps no token of %s in a path", (_name, token) => {
  expect(address(`/reset/${token}/go`)).not.toContain(token.slice(-8));
});

it.each([
  ["hex", "?ref=4f2a9c1e8b7d6a5f3e2c1b0a9f8e7d6c5b4a3f2e"],
  ["lower-case", "?ref=k3j9x2m7q4w8z1r6t5y0u3i8o2p7a4s9"],
  ["base64url", "?d=aB3dEfGh-JkLm_NoPqRsTuVw1xYz"],
  [
    "a JWT",
    "?t=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk",
  ],
  ["lower-case parts in a path", "/reset/k3j9x2-m7q4w8-z1r6t5-y0u3i8-o2p7a4"],
  ["lower-case parts with underscores", "/invite/q7w2_e9r4_t1y6_u8i3_o5p0_a2s4_d6f8/go"],
])("keeps no token of %s", (_name, rest) => {
  const text = address(rest);
  expect(text).toContain("[redacted]");
  expect(text).not.toMatch(/4f2a9c1e8b7d|k3j9x2|aB3dEfGh|dBjftJeZ|q7w2_e9r4/u);
});

it.each([
  "550e8400-e29b-41d4-a716-446655440000",
  "550E8400-E29B-41D4-A716-446655440000",
  "018f4c3a-7b2e-7c91-a3d4-5e6f7a8b9c0d",
  "main.4f2a9c1e8b7d6a5f3e2c1b0a9f8e7d6c.js",
  "how-to-upgrade-to-version-3-2026-12-30",
  "getting-started",
  "api.eu-west-1.amazonaws.com",
  "iphone-15-pro-max-256gb-space-black-2024",
  "python3-12-vs-python3-13-benchmarks-2024",
  "top-10-things-to-do-in-new-york-in-2025",
  "release_notes_2024_12_30_final_v2",
  "sha256-and-md5-checksums-for-release-4-1",
  "windows-11-24h2-x64-setup-guide-part-2",
  "node-22-lts-end-of-life-schedule-2027",
  "order-2024-000123-000456",
  "INV-2024-12-000000123",
  "user_1234567890123456789",
  "1234567890123456789",
  "i-0abc123def456789a",
  "PROJ-12345",
  "dQw4w9WgXcQ",
  "9fceb02",
  "2026-12-30T15:04:05Z",
  "ec2-52-14-201-9.us-east-2.compute.amazonaws.com",
])("keeps %s readable in a path and a parameter", (part) => {
  expect(address(`/docs/${part}`)).toContain(`/docs/${part}`);
  expect(address(`/docs?ref=${part}`)).toContain(`ref=${part}`);
});
