import { describe, expect, it } from "vitest";
import { eventually } from "../../../../helpers/eventually.ts";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { mount } from "./harness.tsx";

describe("composer + button", () => {
  it("opens a menu whose file choice starts a mention, and Esc closes it", async () => {
    const m = await mount({}, { images: {} });
    try {
      await m.view.user.press(m.view.getByRole("button", { name: "Attach" }));
      await m.settle();
      expect(m.view.frame()).toContain("File or folder");
      await m.view.user.keyboard("{Escape}");
      await m.settle();
      expect(m.view.frame()).not.toContain("File or folder");
      await m.view.user.press(m.view.getByRole("button", { name: "Attach" }));
      await m.settle();
      await m.view.user.press(m.view.getByText("File or folder"));
      await m.settle();
      expect(m.view.frame()).not.toContain("paste or drop its path");
      expect(selectDraft(m.client.get(), "")).toBe("@");
    } finally {
      await m.view.unmount();
    }
  });

  it("the row under the pointer is the one Enter picks, so pointer and arrows share one highlight", async () => {
    const m = await mount({}, { images: {} });
    try {
      await m.view.user.press(m.view.getByRole("button", { name: "Attach" }));
      await m.settle();
      expect(m.view.frame()).toContain("Paste image");
      await m.view.user.hover(m.view.getByText("File or folder"));
      await m.settle();
      await m.view.user.keyboard("{Enter}");
      await m.settle();
      expect(m.view.frame()).not.toContain("File or folder");
      expect(selectDraft(m.client.get(), "")).toBe("@");
    } finally {
      await m.view.unmount();
    }
  });
});

describe("attach menu icons", () => {
  it("each row carries its own glyph (clipboard, picture, folder), none of them the + of the button", async () => {
    const m = await mount({}, { images: {} });
    try {
      await m.view.user.press(m.view.getByRole("button", { name: "Attach" }));
      await m.settle();
      const rows = m.view.frame().split("\n");
      const row = (title: string): string => rows.find((line) => line.includes(title)) ?? "";
      expect(row("Paste image")).toContain("\u29c9");
      expect(row("Select image")).toContain("\u25e9");
      expect(row("File or folder")).toContain("\u2750");
    } finally {
      await m.view.unmount();
    }
  });
});

describe("composer chords", () => {
  it("Ctrl+B toggles the sidebar instead of moving the caret", async () => {
    const m = await mount();
    try {
      const ran: string[] = [];
      m.actions.provide({
        id: "sidebar.left.toggle",
        title: "Toggle left sidebar",
        keys: ["ctrl+b"],
        run: () => void ran.push("left"),
      });
      await m.view.user.keyboard("abc");
      await m.view.user.keyboard("{Control>}b{/Control}");
      await m.view.user.keyboard("X");
      expect(ran).toEqual(["left"]);
      expect(m.view.frame()).toContain("abcX");
    } finally {
      await m.view.unmount();
    }
  });
});

describe("composer slash commands", () => {
  it("an unknown command says so, clears the draft and is not sent to the model", async () => {
    const m = await mount();
    try {
      await m.view.user.keyboard("/nonexistentcmd");
      await m.view.user.keyboard("{Enter}");
      await m.settle();
      expect(m.sent).toEqual([]);
      expect(m.view.frame()).toContain("Unknown command /nonexistentcmd");
      expect(selectDraft(m.client.get(), "")).toBe("");
    } finally {
      await m.view.unmount();
    }
  });

  it("a command that answers in words shows them under the empty composer", async () => {
    const m = await mount();
    try {
      m.actions.provide({
        id: "say.command",
        title: "Say",
        slash: ["say"],
        run: () => ({ ok: true, message: "Reasoning effort: model default." }),
      });
      await m.view.user.keyboard("/say");
      await m.view.user.keyboard("{Enter}");
      await m.settle();
      expect(m.view.frame()).toContain("Reasoning effort: model default.");
      expect(m.view.frame()).toContain("Message SyPi");
    } finally {
      await m.view.unmount();
    }
  });

  it("a path that starts with / is still a message", async () => {
    const m = await mount();
    try {
      await m.view.user.keyboard("/usr/bin/node is missing");
      await m.view.user.keyboard("{Enter}");
      await m.settle();
      expect(m.sent).toEqual(["/usr/bin/node is missing"]);
    } finally {
      await m.view.unmount();
    }
  });

  it("Enter on a command typed before the plugin lists load runs the plugin's, not a built-in it begins", async () => {
    const m = await mount();
    try {
      let finish!: () => void;
      m.actions.hold(new Promise<void>((done) => void (finish = done)));
      await m.view.user.keyboard("/pr");
      expect(m.view.frame()).toContain("/preferences");
      await m.view.user.keyboard("{Enter}");
      await m.settle();
      // Sent as typed (and held until the lists are in), not completed to /preferences.
      expect(["", "/pr"]).toContain(selectDraft(m.client.get(), ""));
      const ran: string[] = [];
      m.actions.provide({
        id: "github.pr",
        title: "Pull requests",
        slash: ["pr"],
        run: () => void ran.push("pr"),
      });
      finish();
      await eventually(async () => {
        await m.settle();
        expect(ran).toEqual(["pr"]);
      });
      // Once the lists are in, Enter completes a partial name again.
      await m.view.user.keyboard("/profil{Enter}");
      await m.settle();
      expect(selectDraft(m.client.get(), "").trim()).toBe("/profile");
    } finally {
      await m.view.unmount();
    }
  });

  it("Tab still completes a command while the plugin lists load", async () => {
    const m = await mount();
    try {
      m.actions.hold(new Promise<void>(() => undefined));
      await m.view.user.keyboard("/profil{Tab}");
      await m.settle();
      expect(selectDraft(m.client.get(), "").trim()).toBe("/profile");
    } finally {
      await m.view.unmount();
    }
  });

  it("a command that refuses empties the composer and shows why", async () => {
    const m = await mount();
    try {
      m.actions.provide({
        id: "refuse.command",
        title: "Refuse",
        slash: ["refuse"],
        run: () => ({ ok: false, reason: "nothing to cancel" }),
      });
      await m.view.user.keyboard("/refuse now");
      await m.view.user.keyboard("{Enter}");
      await m.settle();
      expect(m.sent).toEqual([]);
      expect(m.view.frame()).toContain("nothing to cancel");
      expect(m.view.frame()).toContain("Message SyPi");
      expect(m.view.frame()).not.toContain("/refuse");
    } finally {
      await m.view.unmount();
    }
  });
});
