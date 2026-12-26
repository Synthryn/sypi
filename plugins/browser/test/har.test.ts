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
  const url = "https://user:pw-S1@id.example.test/cb?code=codeS2&state=ok&sig=sigS3";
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
  expect(text).toContain("state=ok");
});
