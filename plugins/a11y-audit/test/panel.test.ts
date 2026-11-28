import { afterEach, describe, expect, it } from "vitest";
import { CATALOG } from "../src/catalog.ts";
import type { Node } from "../src/panel.ts";
import { node, type Planted } from "./fixtures.ts";
import { app, cleanup, flat, labels, scope, signal, texts, type Box } from "./helpers.ts";

afterEach(cleanup);

const command = (box: Box, text = "") =>
  box.a11y.command("occurrence", scope, text, 60000, signal());
const press = (box: Box, nodeId: string) =>
  box.a11y.action(
    {
      occurrenceId: "occurrence",
      scope,
      nodeId,
      value: { kind: "press" },
      remainingMs: 60000,
    } as never,
    signal(),
  );
const typed = (box: Box, nodeId: string, text: string) =>
  box.a11y.action(
    {
      occurrenceId: "occurrence",
      scope,
      nodeId,
      value: { kind: "input", text },
      remainingMs: 60000,
    } as never,
    signal(),
  );
const panel = (box: Box) => box.panels.at(-1)?.children ?? [];
const group = (nodes: readonly Node[], label: RegExp) =>
  flat(nodes).find((item) => item.kind === "group" && label.test(item.label));

describe("/a11y panel", () => {
  it("is empty and offers to audit before anything ran", async () => {
    const box = app();
    await box.a11y.action(
      {
        occurrenceId: "o",
        scope,
        nodeId: "unknown",
        value: { kind: "press" },
        remainingMs: 1000,
      } as never,
      signal(),
    );
    expect(texts(panel(box))).toContain("Nothing audited yet.");
    expect(flat(panel(box)).some((item) => item.nodeId === "audit")).toBe(true);
  });

  it("groups violations by impact with selector, snippet, help and an ask-the-agent button", async () => {
    const box = app({ defaultUrl: "http://localhost:3000/" });
    await command(box);
    const children = panel(box);
    const badges = children.find((item) => item.kind === "badges");
    expect(badges).toMatchObject({
      items: [
        { label: "4 critical", tone: "danger" },
        { label: "1 serious", tone: "warning" },
        { label: "2 minor", tone: "neutral" },
      ],
    });
    expect(labels(children)).toEqual(
      expect.arrayContaining([
        "Critical: 4 elements",
        "Serious: 1 element",
        "Minor: 2 elements",
        "image-alt: 4 elements",
      ]),
    );
    expect(group(children, /^Moderate/u)).toBeUndefined();
    const critical = group(children, /^Critical/u);
    expect(critical?.kind === "group" && critical.children.map((item) => item.nodeId)).toEqual([
      "v:image-alt",
    ]);
    const alt = group(children, /^image-alt/u);
    const parts = alt?.kind === "group" ? alt.children : [];
    expect(parts.map((item) => item.kind)).toEqual([
      "text",
      "text",
      "code",
      "text",
      "code",
      "text",
      "button",
    ]);
    expect(parts[1]).toMatchObject({ text: "#logo" });
    expect(parts[2]).toMatchObject({ language: "html", text: '<img id="logo" src="logo.png">' });
    expect(parts[5]).toMatchObject({ text: "and 2 more elements" });
    const ask = parts.at(-1);
    expect(ask).toMatchObject({ kind: "button", label: "Ask the agent to fix" });
    expect(ask?.nodeId).toBe(
      "client:insert:Fix the image-alt accessibility violations on http://localhost:3000/ (first: #logo), then run a11y.audit again to confirm.",
    );
    expect(texts(children).some((text) => text.includes("WCAG 1.1.1"))).toBe(true);
  });

  it("falls back to text where the client draws no badges or code", async () => {
    const box = app({}, { drawn: { code: false, badges: false } });
    await command(box);
    const kinds = new Set(flat(panel(box)).map((item) => item.kind));
    expect(kinds.has("badges")).toBe(false);
    expect(kinds.has("code")).toBe(false);
    expect(texts(panel(box))).toContain('<img id="logo" src="logo.png">');
  });

  it("follows the panel settings: snippets, ask button, rules and elements shown", async () => {
    const plain = app({ panelSnippets: false, askAgent: false, panelNodes: 1 });
    await command(plain);
    const alt = group(panel(plain), /^image-alt/u);
    const kinds = alt?.kind === "group" ? alt.children.map((item) => item.kind) : [];
    expect(kinds).toEqual(["text", "text", "text"]);
    const few = app({ panelRules: 2, panelNodes: 0 });
    await command(few);
    expect(
      flat(panel(few)).filter((item) => item.kind === "group" && item.nodeId.startsWith("v:")),
    ).toHaveLength(2);
    expect(texts(panel(few))).toContain("Also: duplicate-id (2)");
    expect(
      flat(panel(few)).some(
        (item) => item.nodeId.startsWith("client:insert:") && item.nodeId.includes("duplicate-id"),
      ),
    ).toBe(false);
  });

  it("audits what was typed: an address, an address without a scheme, or a workspace file", async () => {
    const box = app();
    await command(box, "https://localhost:4000/a");
    await command(box, "localhost:5000/b");
    await command(box, "public/index.html");
    const [one, two, three] = box.navigations();
    expect(one).toBe("https://localhost:4000/a");
    expect(two).toBe("http://localhost:5000/b");
    expect(three).toMatch(/^file:\/\/.*public\/index\.html$/u);
    expect(texts(panel(box)).some((text) => text.includes("public/index.html"))).toBe(true);
  });

  it("Audit again repeats the last target; a typed target replaces it", async () => {
    const box = app();
    await command(box, "http://localhost:4000/first");
    await press(box, "audit");
    await typed(box, "target", "http://localhost:4000/second");
    await press(box, "audit");
    expect(box.navigations()).toEqual([
      "http://localhost:4000/first",
      "http://localhost:4000/first",
      "http://localhost:4000/second",
      "http://localhost:4000/second",
    ]);
  });

  it("shows why an audit was refused and keeps the last result", async () => {
    const box = app();
    await command(box);
    await command(box, "https://example.com/");
    const children = panel(box);
    expect(texts(children).some((text) => text.includes("allowRemote"))).toBe(true);
    expect(group(children, /^Critical/u)).toBeDefined();
  });

  it("says when the client does not run message buttons, and for unknown presses", async () => {
    const box = app();
    await command(box);
    await press(box, "client:insert:Fix it");
    expect(texts(panel(box)).some((text) => text.includes("Buttons that fill the message"))).toBe(
      true,
    );
    await press(box, "elsewhere");
    expect(texts(panel(box)).some((text) => text.includes("no longer available"))).toBe(true);
  });

  it("refreshes an opened panel after the model's audit", async () => {
    const box = app();
    await command(box);
    box.plant({ rules: { "page-has-h1": { count: 1, nodes: [node("body")] } } });
    await box.a11y.invoke("o", scope, {}, 60000, signal());
    expect(labels(panel(box))).toContain("Moderate: 1 element");
    expect(labels(panel(box))).not.toContain("Critical: 4 elements");
  });

  it("stays inside the host's frame limits however much is found", async () => {
    const box = app({ panelRules: 40, panelNodes: 5, nodesPerRule: 50, snippetChars: 1000 });
    const rules: Planted["rules"] = {};
    for (const info of CATALOG)
      rules[info.id] = {
        count: 80,
        nodes: Array.from({ length: 50 }, (_, at) =>
          node(
            `body > div:nth-of-type(${at + 1}) > span`,
            `<span>${"w".repeat(900)}</span>`,
            "detail",
          ),
        ),
      };
    box.plant({ rules });
    await command(box);
    const all = flat(panel(box));
    const ids = all.map((item) => item.nodeId);
    expect(all.length + 1).toBeLessThanOrEqual(128);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => Buffer.byteLength(id) <= 256)).toBe(true);
    expect(all.every((item) => item.kind !== "group" || item.children.length <= 32)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(panel(box)))).toBeLessThan(60_000);
    expect(group(panel(box), /^Critical/u)).toBeDefined();
    expect(group(panel(box), /^Minor/u)).toBeDefined();
  });

  it("names every rule even when the panel has no room for all of them, and every impact stays visible", async () => {
    const box = app({ panelRules: 40, panelNodes: 5 });
    const rules: Planted["rules"] = {};
    for (const info of CATALOG)
      rules[info.id] = {
        count: 5,
        nodes: Array.from({ length: 5 }, (_, at) => node(`#n${at}`, "<b>x</b>")),
      };
    box.plant({ rules });
    await command(box);
    const expanded = flat(panel(box)).filter(
      (item) => item.kind === "group" && item.nodeId.startsWith("v:"),
    );
    const listed = texts(panel(box))
      .filter((text) => text.startsWith("Also: "))
      .join(", ");
    expect(expanded.length).toBeGreaterThan(5);
    expect(expanded.length).toBeLessThan(CATALOG.length);
    for (const info of CATALOG)
      expect(
        expanded.some((item) => item.nodeId === `v:${info.id}`) ||
          listed.includes(`${info.id} (5)`),
      ).toBe(true);
    expect(labels(panel(box))).toEqual(
      expect.arrayContaining(["Critical: 30 elements", "Minor: 5 elements"]),
    );
  });

  it("declares exactly the node kinds the tree uses", async () => {
    const { interactionsOf } = await import("../src/panel.ts");
    const box = app();
    await command(box);
    expect(interactionsOf(panel(box)).toSorted()).toEqual([
      "badges",
      "button",
      "code",
      "group",
      "input",
      "text",
    ]);
  });
});
