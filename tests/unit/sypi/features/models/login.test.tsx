import { describe, expect, it } from "vitest";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import type { ModelsSource } from "../../../../../apps/sypi/src/runtime/models.ts";
import { mountModels, seededSource } from "./harness.tsx";

const open = async (source: ModelsSource = seededSource(), settings = {}) => {
  const m = await mountModels(source, settings, { rows: 60 });
  await m.actions.run("provider.login");
  await m.settle();
  return m;
};

/** Puts the caret in the field with this label, as a click would. */
const focus = async (m: Awaited<ReturnType<typeof open>>, label: RegExp) => {
  await m.view.user.press(m.view.getByRole("textbox", { name: label }));
  await m.settle();
};

describe("provider sign-in", () => {
  it("lists the providers, signed-in accounts first, and a refused one says why", async () => {
    const m = await open();
    const frame = m.frame();
    expect(frame).toContain("Sign out of Groq (default)");
    for (const name of ["Beta", "Copilot subscription", "Claude subscription", "Local server"]) {
      expect(frame).toContain(name);
    }
    expect(frame).toContain("device code");
    expect(frame).toContain("browser");
    // The refused provider sorts last, below the fold of the list: filter to it.
    await m.keys("Closed");
    expect(m.frame()).toContain("Closed host");
    expect(m.frame()).toContain("not routable yet");
  });

  it("shows the device code big with its address, copies it, and completes when the runtime reports success", async () => {
    const source = seededSource();
    const copied: string[] = [];
    copySink.current = (text) => void copied.push(text);
    const m = await open(source, { models: { signInModels: "copilot=gpt-demo" } });
    await m.keys("Copilot{Enter}");
    expect(m.frame()).toContain("gpt-demo");
    await m.press(/Start sign-in/u);
    expect(m.frame()).toContain("ABCD-1234");
    expect(m.frame()).toContain("https://device.example/activate");
    expect(m.frame()).toContain("Waiting for you to approve");
    await m.press(/Copy code/u);
    expect(copied).toEqual(["ABCD-1234"]);
    expect(m.frame()).toContain("Copied.");
    source.approveDevice();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await m.settle();
    expect(m.frame()).toContain("Signed in to Copilot subscription.");
    expect(m.frame()).not.toContain("ABCD-1234");
    const listed = await source.providers();
    expect(listed.ok && listed.providers.find((p) => p.id === "copilot")?.accounts).toHaveLength(1);
  });

  it("shows what an agent install would download, installs only on approval, then signs in", async () => {
    const source = seededSource();
    const m = await open(source);
    await m.keys("Agent host{Enter}");
    // The agent takes the first model of the plan once signed in: there is no model to type.
    expect(m.frame()).not.toContain("Model");
    await m.press(/Start sign-in/u);
    const shown = m.frame();
    expect(shown).toContain("Install Agent host's agent?");
    expect(shown).toContain("https://dl.example/agent-1.5.2.zip");
    expect(shown).toContain("50.0 MiB");
    // The warning and the choice stay in view while the release details scroll.
    expect(shown).toContain("edits files and runs commands itself");
    expect(shown).toContain("Install this release");
    await m.view.user.scroll(m.view.getByText(/Downloaded from/u), 4);
    await m.settle();
    expect(m.frame()).toContain("ab".repeat(32));
    await m.view.user.scroll(m.view.getByText(/SHA-256$/u), 20);
    await m.settle();
    expect(m.frame()).toContain("proprietary");
    expect(m.frame()).toContain("Install this release");
    expect(source.agentCalls).toEqual(["status", "disclose"]);
    // Declining downloads nothing.
    await m.press(/Cancel/u);
    expect(m.frame()).toContain("Start sign-in");
    expect(source.agentCalls).toEqual(["status", "disclose"]);
    await m.press(/Start sign-in/u);
    await m.press(/Install this release/u);
    expect(source.agentCalls.filter((call) => call.startsWith("install"))).toEqual([
      "install:1.5.2",
    ]);
    expect(m.frame()).toContain("https://agent.example/signin");
    expect(m.frame()).toContain("opened its own Google sign-in");
    source.approveDevice();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await m.settle();
    expect(m.frame()).toContain("Signed in to Agent host.");
  });

  it("does not report an update that the runtime refused because the release changed", async () => {
    const m = await open(seededSource({}, true));
    await m.keys("Agent host{Enter}");
    await m.press(/Update agent/u);
    await m.press(/Install this release/u);
    expect(m.frame()).not.toContain("Updated");
    expect(m.frame()).toContain("The published release changed");
  });

  it("stores an API key through the runtime and never draws it", async () => {
    const source = seededSource();
    const m = await open(source, { models: { signInModels: "beta=beta-1" } });
    await m.keys("Beta{Enter}");
    await m.keys("sk-secret-123");
    expect(m.frame()).not.toContain("sk-secret");
    expect(m.frame()).toContain("*".repeat(13));
    await m.press(/Save key/u);
    expect(source.keys).toEqual([
      { provider: "beta", accountId: "beta", model: "beta-1", key: "sk-secret-123" },
    ]);
    expect(m.frame()).not.toContain("sk-secret");
    expect(m.frame()).toContain("Signed in to Beta. The key is saved.");
  });

  it("asks before a remote address from the settings is used; Cancel stores nothing, Allow signs in", async () => {
    const source = seededSource();
    const m = await open(source, {
      models: {
        signInModels: "custom=m1",
        signInUrls: "custom=https://llm.example.com/v1/chat/completions",
      },
    });
    await m.keys("Custom endpoint{Enter}");
    expect(m.frame()).not.toContain("confirm");
    await m.press(/^Sign in$/u);
    expect(m.frame()).toContain("Send your prompts to https://llm.example.com?");
    expect(source.keys).toHaveLength(0);
    await m.press(/Cancel/u);
    expect(m.frame()).toContain("Endpoint URL");
    expect(source.keys).toHaveLength(0);
    await m.press(/^Sign in$/u);
    await m.press(/Allow/u);
    expect(source.keys).toMatchObject([{ provider: "custom", model: "m1" }]);
    expect(m.frame()).toContain("Signed in to Custom endpoint");
  });

  it("starts on an empty endpoint address, then takes the key", async () => {
    const source = seededSource();
    const m = await open(source, { models: { signInModels: "custom=m1" } });
    await m.keys("Custom endpoint{Enter}");
    await m.keys("http://127.0.0.1:9/v1/chat/completions");
    await focus(m, /API key/u);
    await m.keys("sk-local-1{Enter}");
    expect(source.keys).toMatchObject([{ provider: "custom", key: "sk-local-1" }]);
  });

  it("submits the key when Enter is pressed in the key field", async () => {
    const source = seededSource();
    const m = await open(source, { models: { signInModels: "beta=beta-1" } });
    await m.keys("Beta{Enter}");
    await m.keys("sk-enter-1");
    await m.keys("{Enter}");
    expect(source.keys).toEqual([
      { provider: "beta", accountId: "beta", model: "beta-1", key: "sk-enter-1" },
    ]);
    expect(m.frame()).toContain("Signed in to Beta. The key is saved.");
  });

  it("edits a masked key in the middle and with deletions", async () => {
    const source = seededSource();
    const m = await open(source, { models: { signInModels: "beta=beta-1" } });
    await m.keys("Beta{Enter}");
    await m.keys("abcdef");
    await m.keys("{Backspace}");
    await m.keys("{Backspace}");
    await m.keys("{ArrowLeft}{ArrowLeft}X");
    await m.keys("Y");
    await m.press(/Save key/u);
    expect(source.keys[0]?.key).toBe("abXcdY");
  });

  it("draws the key mask the setting names and asks for a key when one is required", async () => {
    const source = seededSource();
    const m = await open(source, { models: { signInModels: "beta=beta-1", keyMask: "#" } });
    await m.keys("Beta{Enter}");
    await m.press(/Save key/u);
    expect(m.frame()).toContain("Enter the key.");
    expect(source.keys).toHaveLength(0);
    await focus(m, /API key/u);
    await m.keys("abc");
    expect(m.frame()).toContain("###");
    expect(m.frame()).not.toContain("***");
  });

  it("shows the runtime's reason when storing the key fails", async () => {
    const source = seededSource({ apiKey: "the key was rejected" });
    const m = await open(source, { models: { signInModels: "beta=beta-1" } });
    await m.keys("Beta{Enter}");
    await m.keys("abc");
    await m.press(/Save key/u);
    expect(m.frame()).toContain("the key was rejected");
    expect(m.frame()).not.toContain("Signed in to Beta");
  });

  it("walks a browser sign-in: address, pasted code, finish", async () => {
    const source = seededSource();
    const m = await open(source, { models: { signInModels: "claude=claude-demo" } });
    await m.keys("Claude{Enter}");
    await m.press(/Start sign-in/u);
    expect(m.frame()).toContain("https://auth.example/authorize?state=abc");
    expect(m.frame()).toContain("Code or final address");
    await m.press(/Finish sign-in/u);
    expect(m.frame()).toContain("paste the code or the final address");
    await focus(m, /Code or final address/u);
    await m.keys("the-code");
    await m.press(/Finish sign-in/u);
    expect(m.frame()).toContain("Signed in to Claude subscription.");
  });

  it("fills in no model nobody chose, and takes one from the provider's list, never typed", async () => {
    const source = seededSource();
    const m = await open(source);
    await m.keys("Claude{Enter}");
    expect(m.frame()).not.toContain("Claude A");
    expect(m.frame()).not.toContain("textbox");
    await m.press(/Choose a model/u);
    expect(m.frame()).toContain("Claude B");
    await m.keys("{ArrowDown}{Enter}");
    expect(m.frame()).toContain("Claude B");
    await m.press(/Start sign-in/u);
    await focus(m, /Code or final address/u);
    await m.keys("pasted-code");
    // What was typed or pasted is on screen, in the field.
    expect(m.frame()).toContain("pasted-code");
    await m.press(/Finish sign-in/u);
    const listed = await source.providers();
    expect(listed.ok && listed.providers.find((p) => p.id === "claude")?.accounts[0]).toMatchObject(
      { accountId: "claude", model: "claude-b" },
    );
  });

  it("shows the runtime's reason, with the HTTP class, when the code is refused", async () => {
    const reason = "Provider token exchange failed (HTTP 401 unauthorized); login again";
    const m = await open(seededSource({ finish: reason }));
    await m.keys("Claude{Enter}");
    await m.press(/Choose a model/u);
    await m.keys("{Enter}");
    await m.press(/Start sign-in/u);
    await focus(m, /Code or final address/u);
    await m.keys("bad-code");
    await m.press(/Finish sign-in/u);
    expect(m.frame()).toContain("HTTP 401 unauthorized");
    // The field and its text stay, to correct and try again.
    expect(m.frame()).toContain("bad-code");
  });

  it("confirms a finished sign-in with a Continue that closes the sheet", async () => {
    const m = await open();
    await m.keys("Claude{Enter}");
    await m.press(/Choose a model/u);
    await m.keys("{Enter}");
    await m.press(/Start sign-in/u);
    await focus(m, /Code or final address/u);
    await m.keys("the-code");
    await m.press(/Finish sign-in/u);
    expect(m.frame()).toContain("Signed in to Claude subscription.");
    await m.press(/Continue/u);
    expect(m.frame()).not.toContain("Signed in to Claude subscription.");
    expect(m.frame()).not.toContain("Search providers");
  });

  it("opens on the key press, before the providers are read, and fills in when they are", async () => {
    const source = seededSource();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const providers = source.providers.bind(source);
    const m = await mountModels(
      { ...source, providers: () => gate.then(providers) },
      {},
      { rows: 60 },
    );
    void m.actions.run("provider.login");
    await m.settle();
    expect(m.frame()).toContain("Sign in to a provider");
    expect(m.frame()).toContain("Loading providers...");
    expect(m.frame()).not.toContain("Beta");
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await m.settle();
    expect(m.frame()).toContain("Beta");
    expect(m.frame()).not.toContain("Loading providers...");
  });

  it("names the account after its provider instead of asking for a name", async () => {
    const source = seededSource();
    const m = await open(source, { models: { signInModels: "beta=beta-1" } });
    await m.keys("Beta{Enter}");
    expect(m.frame()).not.toContain("Account name");
    await m.keys("sk-one-1{Enter}");
    expect(source.keys.map((key) => key.accountId)).toEqual(["beta"]);
  });

  it("shows the provider's refusal of a key in the form, keeps the form, and saves nothing", async () => {
    const source = seededSource({ apiKey: "Beta rejected the key (HTTP 401)" });
    const m = await open(source, { models: { signInModels: "beta=beta-1" } });
    await m.keys("Beta{Enter}");
    await m.keys("sk-wrong-1{Enter}");
    expect(m.frame()).toContain("Beta rejected the key (HTTP 401)");
    expect(m.frame()).toContain("Save key");
    expect(m.frame()).not.toContain("Signed in to Beta");
    expect(source.keys).toEqual([]);
  });

  it("offers the models an accepted key lists, and starting on one switches to it", async () => {
    const source = seededSource();
    const m = await open(source);
    await m.keys("Groq{Enter}");
    // The models are listed after the key is accepted, so the form does not ask first.
    expect(m.frame()).not.toContain("Model");
    await m.keys("sk-groq-2{Enter}");
    expect(m.frame()).toContain("Signed in to Groq. The key is saved.");
    expect(m.frame()).toContain("Start on a model");
    expect(m.frame()).toContain("Groq Small");
    await m.view.user.press(m.view.getByText(/Groq Small/u));
    await m.settle();
    expect(source.selected.map(({ entry }) => entry.model)).toEqual(["groq-small"]);
    expect(source.selected[0]?.entry.credentialId).toBe(
      source.keys[0] && `credential-groq-${source.keys[0].accountId}`,
    );
  });

  it("asks for the model before a sign-in that does not list one", async () => {
    const source = seededSource();
    const m = await open(source);
    await m.keys("Copilot{Enter}");
    await m.press(/Start sign-in/u);
    expect(m.frame()).toContain("Choose the model this account should use.");
    expect(m.frame()).not.toContain("ABCD-1234");
  });

  it("lets a pasted key leave the model to the runtime when the form offers none", async () => {
    const source = seededSource();
    const m = await open(source);
    await m.keys("Beta{Enter}");
    await m.keys("sk-beta-1{Enter}");
    expect(source.keys).toEqual([
      { provider: "beta", accountId: "beta", model: "", key: "sk-beta-1" },
    ]);
  });

  it("signs out through the runtime", async () => {
    const source = seededSource();
    const m = await open(source);
    await m.keys("Sign out of Groq{Enter}");
    expect(source.signedOut).toEqual(["credential-groq"]);
    expect(m.frame()).toContain("Signed out of Groq.");
  });

  it("Enter on a signed-in provider found by name opens it and does not sign it out", async () => {
    const source = seededSource();
    const m = await open(source);
    await m.keys("Groq{Enter}");
    expect(source.signedOut).toEqual([]);
    expect(m.frame()).toContain("Sign in to Groq");
    expect(m.frame()).toContain("API key");
  });

  it("cancelling a waiting sign-in tells the runtime", async () => {
    const source = seededSource();
    const m = await open(source, { models: { signInModels: "copilot=gpt-demo" } });
    await m.keys("Copilot{Enter}");
    await m.press(/Start sign-in/u);
    await m.press(/Cancel/u);
    expect(source.cancelled).toEqual(["login-1"]);
    expect(m.frame()).toContain("Copilot subscription");
    expect(m.frame()).not.toContain("ABCD-1234");
  });

  it("follows its labels", async () => {
    const m = await open(seededSource(), {
      models: { loginPlaceholder: "Find a host", groupSignedIn: "Accounts" },
    });
    expect(m.frame()).toContain("Find a host");
    expect(m.frame()).toContain("Accounts");
  });
});
