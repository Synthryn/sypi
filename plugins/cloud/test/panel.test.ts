import { afterEach, describe, expect, it } from "vitest";
import type { Node } from "../src/panel.ts";
import { app, cleanup, clients, REPLIES, type Harness, type Replies } from "./helpers.ts";

afterEach(cleanup);
const start = (config: Record<string, unknown> = {}, replies: Replies = REPLIES) =>
  app(clients(replies).paths, config);
const node = <K extends Node["kind"]>(h: Harness, kind: K, id: string) =>
  h
    .nodes()
    .find(
      (entry): entry is Extract<Node, { kind: K }> => entry.kind === kind && entry.nodeId === id,
    );

describe("/cloud panel", () => {
  it("shows the account as badges and the resources as a table", async () => {
    const h = start();
    await h.command();
    const where = node(h, "badges", "where");
    expect(where?.items.map((item) => item.label)).toEqual(["aws", "default"]);
    const table = node(h, "table", "resources");
    expect(table?.columns.map((column) => column.label)).toContain("State");
    expect(table?.rows.map((row) => row[0])).toEqual(["i-0abc", "i-0def"]);
    expect(h.panels.at(-1)?.required).toEqual(
      expect.arrayContaining(["badges", "table", "choice", "input", "button", "group"]),
    );
  });

  it("draws a production account in the danger tone", async () => {
    const h = start({ awsProfile: "prod-main", awsRegion: "eu-west-1" });
    await h.command();
    expect(node(h, "badges", "where")?.items).toEqual([
      { label: "aws", tone: "info" },
      { label: "prod-main", tone: "danger" },
      { label: "eu-west-1", tone: "neutral" },
      { label: "production", tone: "danger" },
      { label: "pinned by settings", tone: "neutral" },
    ]);
    expect(node(h, "choice", "account")).toBeUndefined();
  });

  it("offers the providers found, the accounts the client knows and the kinds", async () => {
    const h = start();
    await h.command();
    expect(node(h, "choice", "provider")?.options.map((option) => option.id)).toEqual([
      "aws",
      "gcloud",
      "az",
    ]);
    expect(node(h, "choice", "account")?.options.map((option) => option.id)).toEqual([
      "default",
      "prod-main",
    ]);
    expect(node(h, "choice", "kind")?.options.map((option) => option.id)).toEqual([
      "instances",
      "functions",
      "buckets",
      "databases",
    ]);
  });

  it("switches provider, account and kind", async () => {
    const h = start();
    await h.command("gcloud functions");
    expect(node(h, "table", "resources")?.rows[0]?.[0]).toBe("thumb");
    await h.choose("kind", "buckets");
    expect(node(h, "table", "resources")?.rows[0]?.[0]).toBe("acme-assets");
    await h.choose("provider", "az");
    expect(node(h, "badges", "where")?.items[1]?.label).toBe("Dev Subscription");
    await h.choose("provider", "aws");
    await h.choose("account", "prod-main");
    expect(node(h, "badges", "where")?.items.map((item) => item.label)).toEqual([
      "aws",
      "prod-main",
      "production",
    ]);
  });

  it("describes a name and reads logs from the boxes", async () => {
    const h = start();
    await h.command("functions");
    await h.type("describe", "resize");
    expect(node(h, "code", "detail-text")?.text).toContain("nodejs22.x");
    await h.type("logs", "resize 2h");
    expect(node(h, "code", "detail-text")?.text).toContain("resized 3 images");
    await h.type("logs", "");
    expect(node(h, "code", "detail-text")).toBeUndefined();
    await h.type("describe", "ghost");
    expect(h.texts().join("\n")).toContain("No function named ghost");
  });

  it("panelRows limits the table", async () => {
    const h = start({ panelRows: 1 });
    await h.command();
    expect(node(h, "table", "resources")?.rows).toHaveLength(1);
    expect(h.texts().join("\n")).toContain("1 more");
  });

  it("explains a failure and a missing client instead of throwing", async () => {
    const failing = start(
      {},
      {
        aws: [
          { when: "ec2 describe-instances", code: 255, err: "An error occurred (AccessDenied)" },
        ],
      },
    );
    await failing.command();
    expect(failing.texts().join("\n")).toContain("AccessDenied");
    const none = start({}, {});
    await none.command();
    expect(none.texts().join("\n")).toContain("No cloud client found");
    expect(node(none, "badges", "where")?.items[0]).toEqual({
      label: "no client",
      tone: "warning",
    });
  });

  it("refuses an unknown word", async () => {
    await expect(start().command("kubernetes")).rejects.toThrow("Use /cloud");
  });
});
