import { afterEach, expect, test, vi } from "vitest";

vi.mock("../extension/handshake.js", () => ({
  PROTOCOL: "test",
  handshake: async () => ({ hello: {}, answer: async () => ({}) }),
}));

afterEach(() => vi.unstubAllGlobals());

test("a tab that moves while the question is open is not attached", async () => {
  let url = "https://asked.example/page";
  const attach = vi.fn<() => Promise<void>>(async () => {});
  const sent: { id?: number; error?: string }[] = [];
  const page: {
    message: (event: { data: string }) => void;
    consent: (value: unknown, sender: unknown, reply: () => void) => void;
  } = { message: () => {}, consent: () => {} };
  class Socket {
    static OPEN = 1;
    readyState = 1;
    addEventListener(kind: string, fn: (event: { data: string }) => void) {
      if (kind === "message") page.message = fn;
    }
    send(text: string) {
      sent.push(JSON.parse(text));
    }
    close() {}
  }
  const listener = { addListener: () => {} };
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("chrome", {
    storage: { local: { get: async () => ({ token: "t" }) } },
    alarms: { create: () => {}, onAlarm: listener },
    tabs: {
      get: async () => ({ id: 1, title: "t", url }),
      onUpdated: listener,
      onRemoved: listener,
    },
    debugger: { attach, onEvent: listener, onDetach: listener },
    windows: {
      create: async ({ url: target }: { url: string }) => {
        // The page moves, then the person says yes to what they were shown.
        url = "https://other.example/inbox";
        const ask = new URL(target, "https://x").searchParams.get("ask");
        queueMicrotask(() => page.consent({ type: "consent", ask, allow: true }, {}, () => {}));
        return { id: 2 };
      },
      remove: async () => {},
    },
    runtime: {
      onMessage: { addListener: (fn: typeof page.consent) => (page.consent = fn) },
      onStartup: listener,
      onInstalled: listener,
    },
  });
  // @ts-expect-error the extension is plain JavaScript
  await import("../extension/background.js");
  await vi.waitFor(() => expect(page.message.length).toBe(1));
  page.message({ data: "{}" }); // the pairing proof
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  page.message({
    data: JSON.stringify({ id: 7, op: "attach", tabId: 1, origin: "https://asked.example" }),
  });
  await vi.waitFor(() => expect(sent.at(-1)?.id).toBe(7));
  expect(sent.at(-1)?.error).toContain("no longer on the approved origin");
  expect(attach).not.toHaveBeenCalled();
});
