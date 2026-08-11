import { describe, expect, it, vi } from "vitest";

import { applyPreferences, getPreferences, mountPreferences } from "./web/preferences.js";

function storage(initial: string | null = null): Storage {
  let value = initial;
  return {
    clear: () => {
      value = null;
    },
    getItem: () => value,
    key: () => null,
    length: 0,
    removeItem: () => {
      value = null;
    },
    setItem: (_key, next) => {
      value = next;
    },
  };
}

function media(query: string): { readonly matches: boolean } {
  return { matches: query.includes("color-scheme") };
}

type Listener = (event: { key?: string; target?: FakeElement }) => void;

class FakeElement {
  readonly children: FakeElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Set<Listener>>();
  parentNode: FakeElement | undefined;
  className = "";
  id = "";
  name = "";
  textContent = "";
  value = "";
  hidden = false;
  disabled = false;
  focused = false;

  readonly tagName: string;

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  append(...children: unknown[]): void {
    for (const child of children) {
      if (!(child instanceof FakeElement)) continue;
      child.parentNode = this;
      this.children.push(child);
    }
  }

  replaceChildren(...children: unknown[]): void {
    for (const child of this.children) child.parentNode = undefined;
    this.children.length = 0;
    this.append(...children);
  }

  removeChild(child: FakeElement): void {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentNode = undefined;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | undefined {
    return this.attributes.get(name);
  }

  addEventListener(name: string, listener: Listener): void {
    const listeners = this.listeners.get(name) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(name, listeners);
  }

  removeEventListener(name: string, listener: Listener): void {
    this.listeners.get(name)?.delete(listener);
  }

  focus(): void {
    this.focused = true;
  }

  click(): void {
    for (const listener of this.listeners.get("click") ?? []) listener({ target: this });
  }

  dispatch(name: string, event: { key?: string } = {}): void {
    for (const listener of this.listeners.get(name) ?? []) listener({ ...event, target: this });
  }

  querySelectorAll(selector: string): FakeElement[] {
    const matches: FakeElement[] = [];
    const visit = (element: FakeElement): void => {
      for (const child of element.children) {
        if (matchesSelector(child, selector)) matches.push(child);
        visit(child);
      }
    };
    visit(this);
    return matches;
  }

  querySelector(selector: string): FakeElement | undefined {
    return this.querySelectorAll(selector)[0];
  }
}

function matchesSelector(element: FakeElement, selector: string): boolean {
  if (selector === "button") return element.tagName === "button";
  if (selector === "select") return element.tagName === "select";
  const role = /^\[role="([^"]+)"\]$/u.exec(selector);
  if (role) return element.getAttribute("role") === role[1];
  const label = /^\[aria-label="([^"]+)"\]$/u.exec(selector);
  if (label) return element.getAttribute("aria-label") === label[1];
  return selector.startsWith(".") && element.className.split(" ").includes(selector.slice(1));
}

class FakeDocument {
  readonly documentElement = {
    dataset: {} as Record<string, string>,
    style: { setProperty: (key: string, value: string) => this.properties.set(key, value) },
  };
  readonly body = new FakeElement("body");
  readonly activeElement = new FakeElement("input");
  readonly properties = new Map<string, string>();
  readonly defaultView = { CustomEvent: FakeCustomEvent };

  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }
}

class FakeCustomEvent {
  readonly type: string;
  readonly detail: unknown;

  constructor(type: string, init: { readonly detail: unknown }) {
    this.type = type;
    this.detail = init.detail;
  }
}

function eventTarget(events: FakeCustomEvent[]) {
  return { dispatchEvent: (event: FakeCustomEvent) => (events.push(event), true) };
}

function speechFixture() {
  const voices = [{ name: "Ava", lang: "en-US", voiceURI: "ava-en" }];
  const listeners = new Map<string, Set<() => void>>();
  const speech = {
    speak: vi.fn<(utterance: unknown) => void>(),
    cancel: vi.fn<() => void>(),
    getVoices: vi.fn<() => typeof voices>(() => voices),
    addEventListener: (name: string, listener: () => void) => {
      const handlers = listeners.get(name) ?? new Set<() => void>();
      handlers.add(listener);
      listeners.set(name, handlers);
    },
    removeEventListener: (name: string, listener: () => void) =>
      listeners.get(name)?.delete(listener),
    emitVoicesChanged: () => {
      for (const listener of listeners.get("voiceschanged") ?? []) listener();
    },
  };
  class Utterance {
    rate = 1;
    voice: { readonly name: string; readonly lang: string; readonly voiceURI: string } | undefined;

    readonly text: string;

    constructor(text: string) {
      this.text = text;
    }
  }
  return { speech, Utterance };
}

describe("preferences", () => {
  it("narrows malformed and obsolete stored values to safe defaults", () => {
    const saved = storage(
      '{"version":1,"values":{"density":"bad; color:red","tts":"on","ttsRate":1.1}}',
    );

    expect(getPreferences(saved)).toMatchObject({
      density: "comfortable",
      tts: "on",
      ttsRate: 1.1,
    });
    expect(getPreferences(storage('{"version":99,"values":{"tts":"on"}}'))).toMatchObject({
      tts: "default",
    });
  });

  it("bounds persisted voice settings without storing arbitrary values", () => {
    const longVoice = "v".repeat(300);
    const preferences = getPreferences(
      storage(JSON.stringify({ version: 2, values: { ttsVoice: longVoice, ttsRate: 9 } })),
    );
    expect(preferences.ttsVoice).toBe("");
    expect(preferences.ttsRate).toBe(1);
  });

  it("uses only fixed CSS values and resolves system preferences", () => {
    const properties = new Map<string, string>();
    const root = {
      dataset: {},
      style: { setProperty: (key: string, value: string) => properties.set(key, value) },
    };
    const result = applyPreferences(
      { density: "compact", colorScheme: "system", reducedMotion: "system", tts: "bad" },
      { root, matchMedia: media },
    );

    expect(result.tts).toBe("default");
    expect(root.dataset).toMatchObject({ colorScheme: "dark", reducedMotion: "normal" });
    expect(properties.get("--sypi-density-space")).toBe("0.5rem");
  });

  it("navigates compact sections and focuses the requested section", () => {
    const documentValue = new FakeDocument();
    const controller = mountPreferences({
      document: documentValue,
      eventTarget: eventTarget([]),
      storage: storage(),
    });
    const navigation = controller.element.querySelectorAll(".sypi-preferences-nav-button");
    expect(navigation.map((button) => button.textContent)).toEqual([
      "Display",
      "Notifications",
      "Read aloud",
    ]);
    expect(documentValue.body.querySelector('[aria-label="Code Font Size"]')).toBeDefined();

    controller.show("read-aloud");
    expect(controller.getSection()).toBe("read-aloud");
    expect(navigation.find((button) => button.dataset.section === "read-aloud")?.focused).toBe(
      true,
    );
    expect(
      controller.element
        .querySelectorAll(".sypi-preferences-panel")
        .find((panel) => panel.dataset.section === "read-aloud")?.dataset.active,
    ).toBe("true");

    const notifications = navigation.find((button) => button.dataset.section === "notifications");
    notifications?.click();
    expect(controller.getSection()).toBe("notifications");
    expect(notifications?.focused).toBe(true);
  });

  it("keeps notification and speech permission actions explicit and batched", async () => {
    const documentValue = new FakeDocument();
    const events: FakeCustomEvent[] = [];
    const { speech, Utterance } = speechFixture();
    const notification = {
      permission: "default",
      requestPermission: vi.fn<() => Promise<string>>(async () => {
        notification.permission = "granted";
        return "granted";
      }),
    };
    const controller = mountPreferences({
      document: documentValue,
      eventTarget: eventTarget(events),
      storage: storage(),
      notification,
      speechSynthesis: speech,
      speechSynthesisUtterance: Utterance,
    });
    expect(speech.speak).not.toHaveBeenCalled();
    expect(controller.getCapabilities()).toMatchObject({
      notifications: true,
      tts: true,
      permission: "default",
    });
    const switches = controller.element.querySelectorAll('[role="switch"]');
    expect(switches).toHaveLength(2);
    switches[0]?.click();
    switches[0]?.click();
    await Promise.resolve();
    expect(events).toHaveLength(1);
    expect(events[0]?.detail).toMatchObject({ notifications: "off" });

    const request = controller.element
      .querySelectorAll("button")
      .find((button) => button.textContent === "Enable notifications");
    request?.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(notification.requestPermission).toHaveBeenCalledTimes(1);
    expect(controller.getCapabilities().permission).toBe("granted");
    expect((controller.get() as { notifications: string }).notifications).toBe("on");
  });

  it("offers bounded voice selection, explicit preview, and stop", () => {
    const documentValue = new FakeDocument();
    const { speech, Utterance } = speechFixture();
    const controller = mountPreferences({
      document: documentValue,
      eventTarget: eventTarget([]),
      storage: storage(),
      speechSynthesis: speech,
      speechSynthesisUtterance: Utterance,
    });
    const voice = controller.element.querySelector('[aria-label="Voice"]');
    const rate = controller.element.querySelector('[aria-label="Speech speed"]');
    if (voice) {
      voice.value = "ava-en";
      voice.dispatch("change");
    }
    if (rate) {
      rate.value = "1.25";
      rate.dispatch("change");
    }
    const preview = controller.element
      .querySelectorAll("button")
      .find((button) => button.textContent === "Preview voice");
    preview?.click();
    expect(speech.speak).toHaveBeenCalledTimes(1);
    const utterance = speech.speak.mock.calls[0]?.[0] as InstanceType<typeof Utterance>;
    expect(utterance).toMatchObject({ text: "This is a SyPi voice preview.", rate: 1.25 });
    expect(utterance.voice).toMatchObject({ voiceURI: "ava-en" });
    const stop = controller.element
      .querySelectorAll("button")
      .find((button) => button.textContent === "Stop");
    expect(stop?.disabled).toBe(false);
    stop?.click();
    expect(speech.cancel).toHaveBeenCalled();
    expect(stop?.disabled).toBe(true);
    expect(controller.get().ttsRate).toBe(1.25);
    expect(controller.get().ttsVoice).toBe("ava-en");
  });

  it("reports unavailable and denied native capabilities without prompting", async () => {
    const unavailableDocument = new FakeDocument();
    const unavailable = mountPreferences({
      document: unavailableDocument,
      eventTarget: eventTarget([]),
      storage: storage(),
      capabilities: { notifications: true, tts: true },
    });
    expect(unavailable.getCapabilities()).toMatchObject({ notifications: false, tts: false });
    await expect(unavailable.requestNotifications()).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(unavailable.previewSpeech()).toMatchObject({ ok: false, reason: "unavailable" });

    const deniedRequest = vi.fn<() => Promise<string>>(async () => "granted");
    const denied = mountPreferences({
      document: new FakeDocument(),
      eventTarget: eventTarget([]),
      storage: storage(),
      notification: { permission: "denied", requestPermission: deniedRequest },
    });
    await expect(denied.requestNotifications()).resolves.toMatchObject({
      ok: false,
      reason: "denied",
    });
    expect(deniedRequest).not.toHaveBeenCalled();
  });

  it("blocks an explicit voice preview while muted and never autoplays on voice changes", () => {
    const { speech, Utterance } = speechFixture();
    const controller = mountPreferences({
      document: new FakeDocument(),
      eventTarget: eventTarget([]),
      storage: storage(),
      muted: true,
      speechSynthesis: speech,
      speechSynthesisUtterance: Utterance,
    });
    speech.emitVoicesChanged();
    expect(speech.speak).not.toHaveBeenCalled();
    expect(controller.previewSpeech()).toMatchObject({ ok: false, reason: "muted" });
  });

  it("keeps native read-aloud failures out of visible status", () => {
    const { speech, Utterance } = speechFixture();
    speech.speak.mockImplementation(() => {
      throw new Error("speech: native stack /Users/dev/private/secret");
    });
    speech.cancel.mockImplementation(() => {
      throw new Error("speech: native stop stack /Users/dev/private/secret");
    });
    const statuses: Array<{ message: string; kind: string }> = [];
    const controller = mountPreferences({
      document: new FakeDocument(),
      eventTarget: eventTarget([]),
      storage: storage(),
      speechSynthesis: speech,
      speechSynthesisUtterance: Utterance,
      onStatus: (status: { message: string; kind: string }) => statuses.push(status),
    });

    expect(controller.previewSpeech()).toMatchObject({ ok: false, reason: "speech" });
    expect(statuses.at(-1)).toMatchObject({
      message: "Read aloud could not start",
      kind: "error",
    });
    expect(controller.stopSpeech()).toMatchObject({ ok: false, reason: "speech" });
    expect(statuses.at(-1)).toMatchObject({
      message: "Read aloud could not stop",
      kind: "error",
    });
    expect(statuses.map(({ message }) => message).join(" ")).not.toContain("/Users");
  });
});
