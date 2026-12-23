import { afterEach, describe, expect, it } from "vitest";
import { eventually } from "../../../../helpers/eventually.ts";
import {
  inMemoryMcp,
  type McpFakeSignIn,
  type McpServerView,
  type McpSource,
} from "../../../../../apps/sypi/src/runtime/mcp.ts";
import { peerMcp } from "../../../../../apps/sypi/src/runtime/mcp-peer.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { MCP_OPEN, mcpFeature } from "../../../../../apps/sypi/src/features/mcp/index.tsx";

const copied: string[] = [];
copySink.current = (text) => void copied.push(text);

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  copied.length = 0;
});

const WEB: McpServerView = {
  id: "web",
  name: "Web",
  enabled: true,
  scope: "global",
  transport: { kind: "remote", url: "https://example.com/mcp" },
  hasSecret: false,
  envSet: [],
  status: "disconnected",
  tools: [],
};
const LOCAL: McpServerView = {
  ...WEB,
  id: "local",
  name: "Local",
  transport: { kind: "stdio", command: "/usr/bin/local", argv: [] },
};

const SIGN_IN: McpFakeSignIn = {
  begin: () => ({
    url: "https://auth.example.com/authorize?state=abc",
    authorizationOrigin: "https://auth.example.com",
    scope: "read write",
    callbackListening: false,
  }),
  finish: (pasted) =>
    pasted === "bad" ? { error: "that is not the code" } : { account: "ada@example.com" },
};

async function mount(
  source: McpSource = inMemoryMcp([WEB, LOCAL], undefined, SIGN_IN),
  settings: Record<string, Record<string, unknown>> = {},
) {
  const m = await mountFeature(mcpFeature({ source }), ["palette"], {
    settings,
    columns: 110,
    rows: 32,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(MCP_OPEN);
  await m.settle();
  return { ...m, source };
}
type Mounted = Awaited<ReturnType<typeof mount>>;
/** The button an earlier press asked the source for may not be drawn yet: wait until it is. */
const press = async (m: Mounted, name: RegExp) => {
  const button = await eventually(async () => {
    await m.settle();
    return m.view.getByRole("button", { name });
  });
  await m.view.user.press(button);
  await m.settle();
};
const type = async (m: Mounted, text: string) => {
  await m.view.user.keyboard(text);
  await m.settle();
};

/** The Sign in buttons on screen: the words with a capital S, which the consent text never uses. */
const signInButtons = (m: Mounted): number => (m.view.frame().match(/Sign in\b/gu) ?? []).length;

describe("MCP OAuth sign-in", () => {
  it("offers Sign in on a remote server only, and shows where the browser goes and what it asks", async () => {
    const m = await mount();
    expect(signInButtons(m)).toBe(1);
    await press(m, /Sign in/u);
    const frame = m.view.frame();
    expect(frame).toContain("Web asks you to sign in at https://auth.example.com");
    expect(frame).toContain("Access requested: read write");
    expect(frame).toContain("https://auth.example.com/authorize?state=abc");
  });

  it("completes with a pasted code and then says who is signed in, offering Sign out", async () => {
    const m = await mount();
    await press(m, /Sign in/u);
    await type(m, "the-code");
    await press(m, /Finish sign-in/u);
    expect(m.view.frame()).toContain("Signed in as ada@example.com");
    expect(m.view.frame()).not.toContain("Finish sign-in");
    expect(signInButtons(m)).toBe(0);
    await press(m, /Sign out/u);
    expect(m.view.frame()).not.toContain("Signed in as");
    expect(signInButtons(m)).toBe(1);
  });

  it("keeps the panel open with the reason when the code is refused, and Cancel leaves no sign-in", async () => {
    const m = await mount();
    await press(m, /Sign in/u);
    await type(m, "bad");
    await press(m, /Finish sign-in/u);
    expect(m.view.frame()).toContain("Sign-in failed: that is not the code");
    await press(m, /^Cancel$/u);
    expect(m.view.frame()).not.toContain("Finish sign-in");
    expect(m.view.frame()).not.toContain("Signed in as");
  });

  it("copies the address for a browser on another machine", async () => {
    const m = await mount();
    await press(m, /Sign in/u);
    await press(m, /Copy address/u);
    expect(copied).toEqual(["https://auth.example.com/authorize?state=abc"]);
    expect(m.view.frame()).toContain("Copied");
  });

  it("shows an expired sign-in and offers to sign in again", async () => {
    const source = inMemoryMcp([{ ...WEB, oauth: { state: "expired", account: "ada" } }]);
    const m = await mount(source);
    expect(m.view.frame()).toContain("sign-in expired");
    expect(signInButtons(m)).toBe(1);
  });

  it("waits for the browser's redirect and finishes by itself when the runtime has a listener", async () => {
    const base = inMemoryMcp([WEB], undefined, {
      ...SIGN_IN,
      begin: (server) => ({ ...SIGN_IN.begin(server), callbackListening: true }),
    });
    let polls = 0;
    // The browser comes back only after the waiting state has been seen, however slow the frame read.
    let browserBack = false;
    const source: McpSource = {
      ...base,
      signInStatus: async (id) => {
        polls += 1;
        if (browserBack) {
          browserBack = false;
          await base.finishSignIn(id, "from-browser");
        }
        return base.signInStatus(id);
      },
    };
    const m = await mount(source, { mcp: { signInPollMs: 100 } });
    await press(m, /Sign in/u);
    expect(m.view.frame()).toContain("Waiting for the browser...");
    // Pending sign-in keeps polling and keeps showing the waiting state.
    await eventually(() => expect(polls).toBeGreaterThanOrEqual(2));
    await m.settle();
    expect(m.view.frame()).toContain("Waiting for the browser...");
    browserBack = true;
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("Signed in as ada@example.com");
    });
    expect(polls).toBeGreaterThanOrEqual(3);
  });

  it("follows the labels and the hidden-scopes setting", async () => {
    const m = await mount(undefined, {
      mcp: { signInLabel: "Connect account", showScopes: false },
    });
    expect(m.view.frame()).toContain("Connect account");
    await press(m, /Connect account/u);
    expect(m.view.frame()).not.toContain("Access requested");
    m.config.set(configWith({ mcp: { consentText: "Go to {origin} for {name}" } }));
    await m.settle();
    expect(m.view.frame()).toContain("Go to https://auth.example.com for Web");
  });
});

describe("MCP sign-in over the peer", () => {
  it("reads who is signed in, hides a token flag the sign-in replaced, and relays every step", async () => {
    const calls: string[] = [];
    const peer = {
      getMcpSettings: () =>
        Promise.resolve({
          revision: 1,
          servers: {
            web: {
              source: "global",
              definition: {
                id: "web",
                name: "Web",
                enabled: true,
                transport: { kind: "remote", url: "https://example.com/mcp" },
              },
            },
          },
        }),
      listMcpConnections: () => Promise.resolve([]),
      getMcpCredentialStatus: () => Promise.resolve(true),
      getMcpOAuthStatus: () => Promise.resolve({ state: "signed-in" as const, account: "ada" }),
      beginMcpOAuth: () => {
        calls.push("begin");
        return Promise.resolve({
          url: "https://a/authorize",
          authorizationOrigin: "https://a",
          callbackListening: false,
        });
      },
      completeMcpOAuth: (_p: string, _id: string, pasted: string) => {
        calls.push(`complete:${pasted}`);
        return Promise.resolve({ state: "signed-in" as const });
      },
      cancelMcpOAuth: () => {
        calls.push("cancel");
        return Promise.resolve({ state: "none" as const });
      },
      signOutMcpOAuth: () => {
        calls.push("signout");
        return Promise.resolve({ state: "none" as const });
      },
    };
    const source = peerMcp(peer as never, () => "profile-a");
    const listing = await source.list();
    expect(listing).toMatchObject({
      ok: true,
      servers: [{ id: "web", hasSecret: false, oauth: { state: "signed-in", account: "ada" } }],
    });
    expect(await source.beginSignIn("web")).toMatchObject({ ok: true });
    await source.finishSignIn("web", "code");
    await source.cancelSignIn("web");
    await source.signOut("web");
    expect(calls).toEqual(["begin", "complete:code", "cancel", "signout"]);
  });
});
