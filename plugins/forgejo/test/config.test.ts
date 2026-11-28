import { describe, expect, it } from "vitest";
import { apiRoot, configuration } from "../src/config.ts";
import { Host } from "../src/host.ts";
import { parseCommand } from "../src/command.ts";

const read = { destinationId: "r", destinationRevision: "1" };
const base = (extra: Record<string, unknown> = {}) => ({
  baseUrl: "https://git.example.org/api/v1",
  read,
  ...extra,
});
const config = (extra: Record<string, unknown> = {}) => {
  const parsed = configuration(base(extra));
  if (!parsed) throw new Error("unconfigured");
  return parsed;
};

describe("the API root", () => {
  it("accepts the instance or its API address, with a path prefix and a trailing slash", () => {
    expect(apiRoot("https://git.example.org")).toBe("https://git.example.org/api/v1");
    expect(apiRoot("https://git.example.org/")).toBe("https://git.example.org/api/v1");
    expect(apiRoot("https://git.example.org/api/v1/")).toBe("https://git.example.org/api/v1");
    expect(apiRoot("https://example.org/git")).toBe("https://example.org/git/api/v1");
    expect(apiRoot("http://127.0.0.1:3000/git/api/v1")).toBe("http://127.0.0.1:3000/git/api/v1");
  });
});

describe("package settings", () => {
  it("is unconfigured without settings and has working defaults with only the destination", () => {
    expect(configuration(null)).toBeNull();
    expect(config()).toMatchObject({
      pageSize: 5,
      panelRows: 8,
      reviewComments: 5,
      diffFiles: 3,
      diffLines: 40,
      logLines: 30,
      mergeMethod: "merge",
      deleteBranch: false,
      status: "state",
      statusLabel: "ci",
      statusOnSettle: true,
      labels: { merge: "Merge", rerun: "Re-run", post: "Post" },
      statusWords: { failure: "failing" },
      statusTones: { failure: "danger" },
    });
  });

  it("takes every setting and refuses what is out of range or of the wrong kind", () => {
    expect(
      config({
        pageSize: 9,
        panelRows: 12,
        mergeMethod: "squash",
        deleteBranch: true,
        status: "counts",
        labels: { merge: "Land" },
        statusTones: { pending: "warning" },
      }),
    ).toMatchObject({
      pageSize: 9,
      panelRows: 12,
      mergeMethod: "squash",
      deleteBranch: true,
      status: "counts",
      labels: { merge: "Land", refresh: "Refresh" },
      statusTones: { pending: "warning", failure: "danger" },
    });
    for (const bad of [
      { pageSize: 0 },
      { pageSize: 31 },
      { diffFiles: 7 },
      { diffLines: 5 },
      { mergeMethod: "fast" },
      { deleteBranch: "yes" },
      { status: "loud" },
      { statusLabel: "" },
      { statusTones: { failure: "red" } },
      { statusWords: { bogus: "x" } },
      { labels: { merge: "" } },
      { labels: { nope: "x" } },
      { unknown: 1 },
    ])
      expect(() => config(bad), JSON.stringify(bad)).toThrow(/Invalid Forgejo configuration/u);
  });

  it("refuses an address that carries credentials or a query, and a missing destination", () => {
    for (const baseUrl of [
      "ftp://git.example.org",
      "https://u:p@git.example.org",
      "https://git.example.org/?x=1",
    ])
      expect(() => configuration({ baseUrl, read })).toThrow("baseUrl");
    expect(() => configuration({ baseUrl: "https://git.example.org" })).toThrow("read needs");
  });

  it("keeps write destinations under the API root, and a directory prefix must end with a slash", () => {
    const url = "https://git.example.org/api/v1/repos/acme/app/";
    expect(config({ writes: [{ ...read, url, urlPrefix: true }] }).writes[0]).toMatchObject({
      prefix: true,
    });
    expect(() => config({ writes: [{ ...read, url: `${url}x`, urlPrefix: true }] })).toThrow(
      "must end with /",
    );
    expect(() => config({ writes: [{ ...read, url: "https://elsewhere.example/x" }] })).toThrow(
      "must be under",
    );
  });
});

const dest = (id: string, url: string, urlPrefix = false) => ({
  destinationId: id,
  destinationRevision: "1",
  url,
  urlPrefix,
});

describe("choosing the POST destination", () => {
  const root = "https://git.example.org/api/v1/repos/acme/app";
  const writes = config({
    writes: [
      dest("dir", `${root}/`, true),
      dest("exact", `${root}/pulls`),
      dest("deep", `${root}/actions/`, true),
    ],
  });

  it("prefers an exact destination, then the longest directory that covers the URL", () => {
    expect(Host.writeDestination(writes, `${root}/pulls`)?.destinationId).toBe("exact");
    expect(Host.writeDestination(writes, `${root}/pulls/7/merge`)?.destinationId).toBe("dir");
    expect(Host.writeDestination(writes, `${root}/actions/runs/1/rerun`)?.destinationId).toBe(
      "deep",
    );
    expect(
      Host.writeDestination(writes, "https://git.example.org/api/v1/repos/acme/other/pulls"),
    ).toBeUndefined();
  });
});

describe("/forge arguments", () => {
  const cfg = config();
  it("reads tabs, states, repositories, numbers and links", () => {
    expect(parseCommand("", cfg)?.show).toEqual({ kind: "list", tab: "pulls", state: "open" });
    expect(parseCommand("issues closed acme/app", cfg)).toEqual({
      repository: "acme/app",
      show: { kind: "list", tab: "issues", state: "closed" },
    });
    expect(parseCommand("run 12", cfg)?.show).toEqual({ kind: "item", item: "run", id: 12 });
    expect(parseCommand("#7", cfg)?.show).toEqual({ kind: "item", item: "pull", id: 7 });
    expect(parseCommand("status", cfg)?.show).toEqual({ kind: "status" });
    expect(parseCommand("https://git.example.org/acme/app/issues/9", cfg)).toEqual({
      repository: "acme/app",
      show: { kind: "item", item: "issue", id: 9 },
    });
  });
  it("refuses unknown words and links to another host", () => {
    expect(parseCommand("whatever", cfg)).toBeUndefined();
    expect(parseCommand("https://other.example/acme/app/pulls/7", cfg)).toBeUndefined();
  });
});
