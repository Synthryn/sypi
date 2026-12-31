import { describe, expect, it } from "vitest";
import { buildCatalog } from "../../../../../apps/sypi/src/actions/catalog.ts";
import { mount } from "./harness.tsx";

async function mountWithQuit() {
  const mounted = await mount();
  const quits: number[] = [];
  for (const id of ["app.quit", "app.exit"])
    mounted.context.actions.provide({ id, title: "Quit", run: () => void quits.push(1) });
  mounted.client.switchSession("a");
  return { ...mounted, quits };
}

// The test terminal closes itself on a raw Ctrl+C before the app sees it (the shipped client turns that off),
// so Ctrl+C is tested as the action its chord is bound to.
describe("Ctrl+C and Ctrl+D in the composer", () => {
  it("binds Ctrl+C and Ctrl+D to the draft-aware actions", async () => {
    const { view, actions } = await mountWithQuit();
    try {
      const catalog = buildCatalog(actions.list());
      expect(catalog.byKey("ctrl+c")?.id).toBe("composer.interrupt");
      expect(catalog.byKey("ctrl+d")?.id).toBe("composer.eof");
    } finally {
      await view.unmount();
    }
  });

  it("Ctrl+C clears a draft without quitting, and Up brings it back", async () => {
    const { view, quits, actions, settle } = await mountWithQuit();
    try {
      await view.user.keyboard("a draft worth keeping");
      await actions.run("composer.interrupt");
      await settle();
      expect(view.frame()).not.toContain("worth keeping");
      expect(quits).toEqual([]);
      await view.user.keyboard("{ArrowUp}");
      expect(view.frame()).toContain("a draft worth keeping");
    } finally {
      await view.unmount();
    }
  });

  it("Ctrl+D quits on a layout that types another letter there", async () => {
    const { view, quits } = await mountWithQuit();
    try {
      // The Kitty protocol's report of Ctrl+в, whose key is D on a US keyboard.
      await view.user.keyboard("\u001b[1074::100;5u");
      expect(quits).toEqual([1]);
    } finally {
      await view.unmount();
    }
  });

  it("Ctrl+C quits only once the draft is empty", async () => {
    const { view, quits, actions } = await mountWithQuit();
    try {
      await view.user.keyboard("x");
      await actions.run("composer.interrupt");
      expect(quits).toEqual([]);
      await actions.run("composer.interrupt");
      expect(quits).toEqual([1]);
    } finally {
      await view.unmount();
    }
  });

  it("Ctrl+D does nothing with a draft and quits on an empty composer", async () => {
    const { view, quits } = await mountWithQuit();
    try {
      await view.user.keyboard("keep me{Control>}d{/Control}");
      expect(quits).toEqual([]);
      expect(view.frame()).toContain("keep me");
      await view.user.keyboard("{Control>}u{/Control}");
      await view.user.keyboard(
        "{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}",
      );
      await view.user.keyboard("{Control>}d{/Control}");
      expect(quits).toEqual([1]);
    } finally {
      await view.unmount();
    }
  });
});

describe("Alt+D", () => {
  it("deletes the word after the cursor and leaves the rest", async () => {
    const { view, settle } = await mountWithQuit();
    try {
      await view.user.keyboard(
        "one two three{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{Alt>}d{/Alt}",
      );
      await settle();
      expect(view.frame()).toContain("one two");
      expect(view.frame()).not.toContain("three");
      await view.user.keyboard("{Home}{Alt>}d{/Alt}");
      await settle();
      expect(view.frame()).not.toContain("one");
      expect(view.frame()).toContain("two");
    } finally {
      await view.unmount();
    }
  });
});

describe("Ctrl+Z in the composer", () => {
  it("undoes typing while there is a draft and suspends only once it is empty", async () => {
    const mounted = await mountWithQuit();
    const { view, settle, context } = mounted;
    const suspends: number[] = [];
    context.actions.provide({
      id: "app.suspend",
      title: "Suspend to shell",
      keys: ["ctrl+z"],
      run: () => void suspends.push(1),
    });
    try {
      await view.user.keyboard("keep me");
      await view.user.keyboard("{Control>}z{/Control}");
      await settle();
      expect(suspends).toEqual([]);
      expect(view.frame()).not.toContain("keep me");
      await view.user.keyboard("{Control>}z{/Control}");
      expect(suspends).toEqual([1]);
    } finally {
      await view.unmount();
    }
  });
});
