import { describe, expect, it } from "vitest";
import { interactionsOf, panelChildren, type View } from "../src/panel.ts";

const VIEW: View = {
  status: "ok",
  facts: ["a", "b"],
  range: "",
  markdown: "## 1.0.0",
  preview: "diff",
  changelog: "CHANGELOG.md",
  canWrite: true,
  polished: false,
  canPolish: true,
};
const ids = (view: View) => panelChildren(view).map((node) => node.nodeId);

describe("panel", () => {
  it("a draft and a diff far beyond a host frame are cut to fit one", () => {
    const huge = "é".repeat(200_000);
    const nodes = panelChildren({ ...VIEW, markdown: huge, preview: huge });
    expect(Buffer.byteLength(JSON.stringify(nodes))).toBeLessThan(60_000);
    expect(JSON.stringify(nodes)).toContain("(cut)");
  });

  it("offers Write only when there is something to write, and Polish or Offline by state", () => {
    expect(ids(VIEW)).toEqual(expect.arrayContaining(["write", "polish"]));
    expect(ids({ ...VIEW, canWrite: false, canPolish: false })).not.toContain("write");
    expect(ids({ ...VIEW, canWrite: false, canPolish: false })).not.toContain("polish");
    expect(ids({ ...VIEW, polished: true })).toContain("offline");
    expect(ids({ ...VIEW, polished: true })).not.toContain("polish");
  });

  it("buttons come before the long texts so Write stays in view", () => {
    const order = ids(VIEW);
    expect(order.indexOf("write")).toBeLessThan(order.indexOf("draft"));
  });

  it("declares the interaction kinds it uses", () => {
    expect(interactionsOf(panelChildren(VIEW)).toSorted((a, b) => a.localeCompare(b))).toEqual([
      "button",
      "group",
      "input",
      "text",
    ]);
  });
});
