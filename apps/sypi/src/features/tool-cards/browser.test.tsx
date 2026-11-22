import { afterEach, describe, expect, it } from "vitest";
import { mount, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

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
    data: "/9j/4AAQSkZJRgABAQ==",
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
    expect(m.view.screen.queryByText("image 1")).not.toBeNull();
    expect(m.view.frame()).not.toContain("/9j/4AAQ");
  });

  it("shows an error from a browser tool as plain text", async () => {
    const m = await mount(
      [{ ...read(""), output: "No page is open; call browser.open first", ok: false }],
      open,
    );
    expect(m.view.frame()).toContain("No page is open");
  });
});
