import { afterEach, describe, expect, it } from "vitest";
import { mount, rowWith, unmountCards } from "./harness.tsx";
import { setPluginNames } from "../../../../../apps/sypi/src/features/tool-cards/plugin-names.ts";

afterEach(async () => {
  setPluginNames([]);
  await unmountCards();
});

const open = { tools: { collapsedWeb: false } };
const read = (text: string) => ({
  id: "b1",
  name: "browser.read",
  input: "{}",
  output: JSON.stringify({
    sourceUrl: "https://docs.example/guide",
    title: "Guide",
    contentType: "text/markdown",
    text,
    truncated: false,
    links: [{ text: "next", url: "https://docs.example/next" }],
  }),
  ok: true,
});
const screenshot = {
  id: "b2",
  name: "browser.screenshot",
  input: "{}",
  output: JSON.stringify({
    type: "image",
    mimeType: "image/jpeg",
    // A whole 1x1 picture: the newer SyTUI refuses a file that is cut short.
    data: "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxD/2Q==",
    sourceUrl: "https://docs.example/guide",
  }),
  ok: true,
};

describe("browser cards", () => {
  it("draws a page read as Markdown, following the fetch card settings", async () => {
    const m = await mount([read("# Guide\n\n- point one\n- point two")], open);
    const frame = m.view.frame();
    expect(frame).toContain("https://docs.example/guide");
    expect(frame).toContain("point one");
    expect(frame).not.toContain("# Guide");
    await unmountCards();
    const plain = await mount([read("# Guide\n\n- point one")], {
      ...open,
      search: { fetchMarkdown: false },
    });
    expect(plain.view.frame()).toContain("# Guide");
  });

  it("draws a screenshot as an inline image, not as encoded text", async () => {
    const m = await mount([screenshot], open, true);
    expect(m.view.screen.queryByRole("region", { name: "image 1" })).not.toBeNull();
    expect(m.view.frame()).not.toContain("/9j/4AAQ");
  });

  it("shows an error from a browser tool as plain text", async () => {
    const m = await mount(
      [{ ...read(""), output: "No page is open; call browser.open first", ok: false }],
      open,
    );
    expect(m.view.frame()).toContain("No page is open");
  });

  it("is titled with the package and the tool's human title, like every other package's card", async () => {
    setPluginNames([
      {
        id: "browser",
        displayName: "Browser",
        tools: [{ name: "browser.read", title: "Read page" }],
      },
    ]);
    const m = await mount([read("# Guide")], open);
    expect(rowWith(m.view.frame(), "Read page")).toContain("Browser \u00b7 Read page");
  });
});
