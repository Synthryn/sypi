import { afterEach, describe, expect, it } from "vitest";
import { cvss3 } from "../src/cvss.ts";
import { readLockfiles } from "../src/lockfiles.ts";
import { cleanup, project } from "./helpers.ts";
import {
  CARGO_LOCK,
  dest,
  GO_SUM,
  KEV_DESTINATION,
  KEV_URL,
  OSV_DESTINATIONS,
  PACKAGE_LOCK,
  PNPM_LOCK,
  POETRY,
  server,
  settings,
  start,
  UV,
  YARN_BERRY,
  YARN_V1,
  type Sent,
} from "./osv-fixtures.ts";

afterEach(cleanup);

describe("lockfile parsing", () => {
  it("reads every supported lockfile and leaves out links, workspaces, git and editable entries", () => {
    const { root } = project({
      "package-lock.json": PACKAGE_LOCK,
      "Cargo.lock": CARGO_LOCK,
      "pnpm-lock.yaml": PNPM_LOCK,
      "yarn.lock": YARN_V1 + "\n" + YARN_BERRY,
      "poetry.lock": POETRY,
      "uv.lock": UV,
      "go.sum": GO_SUM,
    });
    const locked = readLockfiles(root);
    const names = locked.packages
      .map((pkg) => `${pkg.ecosystem}:${pkg.name}@${pkg.version}`)
      .toSorted();
    expect(names).toEqual(
      [
        "npm:lodash@4.17.20",
        "npm:minimist@1.2.0",
        "npm:clean@1.0.0",
        "npm:@s/pkg@2.0.0",
        "crates.io:serde@1.0.150",
        "npm:left-pad@1.3.0",
        "npm:@scope/thing@2.1.0",
        "npm:old-style@3.0.1",
        "npm:@babel/core@7.1.2",
        "npm:debug@4.3.4",
        "npm:chalk@5.3.0",
        "PyPI:requests@2.19.0",
        "PyPI:jinja2@3.0.0",
        "Go:github.com/gin-gonic/gin@1.7.0",
        "Go:golang.org/x/text@0.3.5",
      ].toSorted(),
    );
    expect(locked.files).toHaveLength(7);
  });

  it("changes its digest with any lockfile and reports an unreadable one", () => {
    const { root } = project({ "package-lock.json": PACKAGE_LOCK, "yarn.lock": YARN_V1 });
    const first = readLockfiles(root).digest;
    expect(readLockfiles(root).digest).toBe(first);
    const other = project({ "package-lock.json": PACKAGE_LOCK.replace("4.17.20", "4.17.21") });
    expect(readLockfiles(other.root).digest).not.toBe(first);
    const broken = project({ "package-lock.json": "{not json" });
    expect(readLockfiles(broken.root).problems[0]).toContain("package-lock.json");
  });
});

describe("CVSS 3", () => {
  it("scores base vectors the way FIRST does", () => {
    expect(cvss3("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H")).toBe(9.8);
    expect(cvss3("CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N")).toBe(6.1);
    expect(cvss3("CVSS:3.0/AV:L/AC:L/PR:L/UI:N/S:U/C:H/I:N/A:N")).toBe(5.5);
    expect(cvss3("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N")).toBe(0);
    expect(
      cvss3("CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N"),
    ).toBeUndefined();
    expect(cvss3("CVSS:3.1/AV:X")).toBeUndefined();
  });
});

const queriesOf = (sent: readonly Sent[]) =>
  sent.filter((one) => one.url.endsWith("/querybatch")).map((one) => one.body["queries"]);

describe("vulns_check", () => {
  it("maps lockfile releases to OSV queries, follows next_page_token and reads each advisory once", async () => {
    const { box, fake } = start(settings());
    const result = await box.call("vulns_check", {});
    const queries = queriesOf(fake.sent) as {
      package: object;
      version: string;
      page_token?: string;
    }[][];
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContainEqual({
      package: { ecosystem: "npm", name: "lodash" },
      version: "4.17.20",
    });
    expect(queries[0]).toHaveLength(4);
    expect(queries[1]).toEqual([
      { package: { ecosystem: "npm", name: "minimist" }, version: "1.2.0", page_token: "p2" },
    ]);
    const details = fake.sent.filter((one) => one.method === "GET").map((one) => one.url);
    expect(details.toSorted()).toEqual(
      ["GHSA-lodash", "GHSA-min1", "GHSA-min2", "GHSA-scoped"].map(
        (id) => `https://api.osv.dev/v1/vulns/${id}`,
      ),
    );
    expect(result["columns"]).toEqual([
      "package",
      "installed",
      "advisory",
      "severity",
      "fixed in",
      "exploited",
    ]);
    expect(result["rows"]).toEqual([
      ["minimist", "1.2.0", "GHSA-min2 CVE-2021-44906", "critical 9.8", "1.2.6", ""],
      ["minimist", "1.2.0", "GHSA-min1 CVE-2020-7598", "moderate", "1.2.3", ""],
      ["lodash", "4.17.20", "GHSA-lodash CVE-2021-23337", "high 7.2", "4.17.21", ""],
      ["@s/pkg", "2.0.0", "GHSA-scoped", "unknown", "", ""],
    ]);
    expect(result["summary"]).toBe(
      "4 advisories in 3 of 4 locked releases (1 critical, 1 high, 1 moderate, 1 unknown).",
    );
    expect(result["checked"]).toBe(4);
  });

  it("narrows by severity, filter and limit", async () => {
    const { box } = start(settings());
    const names = async (input: object) =>
      ((await box.call("vulns_check", input))["rows"] as string[][]).map((row) => row[0]);
    expect(await names({ severity: "high" })).toEqual(["minimist", "lodash", "@s/pkg"]);
    expect(await names({ filter: "LODASH" })).toEqual(["lodash"]);
    expect(await names({ limit: 1 })).toEqual(["minimist"]);
    await expect(box.call("vulns_check", { severity: "huge" })).rejects.toThrow("severity must be");
    await expect(box.call("vulns_check", { nope: 1 })).rejects.toThrow("Invalid input");
  });

  it("says so when nothing is vulnerable and when there is no lockfile", async () => {
    const clean = start(settings(), server(), {
      "package-lock.json": JSON.stringify({
        packages: { "node_modules/clean": { version: "1.0.0" } },
      }),
    });
    const result = await clean.box.call("vulns_check", {});
    expect(result["rows"]).toEqual([]);
    expect(result["summary"]).toBe(
      "No known vulnerabilities in 1 locked releases (package-lock.json).",
    );
    const none = start(settings(), server(), { "package.json": "{}" });
    const empty = await none.box.call("vulns_check", {});
    expect(empty["summary"]).toBe("No supported lockfile in this workspace.");
    expect(none.fake.sent).toEqual([]);
  });

  it("explains a missing consent without sending anything, and a host refusal", async () => {
    const unconnected = start({});
    const result = await unconnected.box.call("vulns_check", {});
    expect(result["summary"]).toContain("OSV is not connected");
    expect(unconnected.fake.sent).toEqual([]);
    const getOnly = start({ destinations: [OSV_DESTINATIONS[0]] });
    expect((await getOnly.box.call("vulns_check", {}))["summary"] as string).toContain(
      "not connected",
    );
    const refused = start(settings(), { sent: [], reply: () => null });
    expect((await refused.box.call("vulns_check", {}))["summary"]).toContain("refused or failed");
    const down = start(settings(), { sent: [], reply: () => ({ statusCode: 503, body: "" }) });
    expect((await down.box.call("vulns_check", {}))["summary"]).toContain(
      "api.osv.dev answered 503",
    );
  });

  it("keeps an advisory it cannot read in full as a bare id, with a note", async () => {
    const { box } = start(settings(), server({ detailStatus: { "GHSA-lodash": 500 } }));
    const result = await box.call("vulns_check", {});
    expect((result["rows"] as string[][]).find((row) => row[0] === "lodash")).toEqual([
      "lodash",
      "4.17.20",
      "GHSA-lodash",
      "unknown",
      "",
      "",
    ]);
    expect(result["notes"]).toContain("1 advisories could not be read in full.");
  });

  it("keeps a lookup per lockfile digest for the session; refresh and a changed lockfile ask again", async () => {
    const { box, fake, root } = start(settings());
    await box.call("vulns_check", {});
    const count = fake.sent.length;
    await box.call("vulns_check", { severity: "high" });
    expect(fake.sent).toHaveLength(count);
    await box.call("vulns_check", { refresh: true });
    expect(fake.sent).toHaveLength(count * 2);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(`${root}/package-lock.json`, PACKAGE_LOCK.replace("4.17.20", "4.17.21"));
    await box.call("vulns_check", {});
    expect(fake.sent.length).toBeGreaterThan(count * 2);
  });

  it("does not remember a failed lookup", async () => {
    const { box, fake } = start({});
    await box.call("vulns_check", {});
    box.nextConfig(settings());
    const result = await box.call("vulns_check", {});
    expect(result["rows"]).not.toEqual([]);
    expect(fake.sent.length).toBeGreaterThan(0);
  });
});

const kevSettings = (more: Record<string, unknown> = {}) =>
  settings({ kev: true, destinations: [...OSV_DESTINATIONS, KEV_DESTINATION], ...more });

describe("known-exploited marks (kev)", () => {
  it("is off by default: the CISA feed is never requested", async () => {
    const { box, fake } = start(settings({ destinations: [...OSV_DESTINATIONS, KEV_DESTINATION] }));
    await box.call("vulns_check", {});
    expect(fake.sent.some((one) => one.url === KEV_URL)).toBe(false);
  });

  it("marks CVEs on the list, also through a GHSA id's alias, once the setting is turned on", async () => {
    const { box, fake } = start(settings({ destinations: [...OSV_DESTINATIONS, KEV_DESTINATION] }));
    const quiet = (await box.call("vulns_check", {}))["rows"] as string[][];
    expect(quiet.length).toBeGreaterThan(0);
    expect(quiet.every((row) => row[5] === "")).toBe(true);
    box.nextConfig(kevSettings());
    const result = await box.call("vulns_check", {});
    expect(
      (result["rows"] as string[][]).filter((row) => row[5] === "yes").map((row) => row[2]),
    ).toEqual(["GHSA-min2 CVE-2021-44906"]);
    expect(result["summary"]).toContain("1 known exploited");
    expect(fake.sent.filter((one) => one.url === KEV_URL)).toHaveLength(1);
  });

  it("reads a feed the host cut at its size cap and says the later entries are not marked", async () => {
    const { box } = start(kevSettings(), server({ kev: { truncated: true } }));
    const result = await box.call("vulns_check", {});
    expect((result["notes"] as string[]).join(" ")).toContain(
      "cut at the destination's response size cap",
    );
    expect((result["rows"] as string[][]).some((row) => row[5] === "yes")).toBe(true);
  });

  it("still lists the advisories when the feed is not connected or refused", async () => {
    const missing = start(kevSettings({ destinations: OSV_DESTINATIONS }));
    const result = await missing.box.call("vulns_check", {});
    expect(result["rows"]).not.toEqual([]);
    expect((result["notes"] as string[])[0]).toContain("Known-exploited marks skipped");
    const refused = start(kevSettings(), server({ kev: null }));
    expect(((await refused.box.call("vulns_check", {}))["notes"] as string[])[0]).toContain(
      "skipped",
    );
  });
});

describe("osvUrl and kevUrl", () => {
  it("send the lookup to the configured mirror, and refuse an address that is not a plain folder URL", async () => {
    const mirror = start({
      osvUrl: "https://osv.mirror.test/api/",
      destinations: [
        dest("m-get", "GET", "https://osv.mirror.test/api/"),
        dest("m-post", "POST", "https://osv.mirror.test/api/"),
      ],
    });
    const result = await mirror.box.call("vulns_check", {});
    expect(result["rows"]).toEqual([]);
    expect(mirror.fake.sent.map((one) => one.url)).toEqual([
      "https://osv.mirror.test/api/querybatch",
    ]);
    for (const bad of [
      "ftp://x/",
      "https://x/v1",
      "https://u:p@x/v1/",
      "https://x/v1/?a=1",
      "nope",
    ]) {
      const broken = start({ osvUrl: bad });
      await expect(broken.box.call("vulns_check", {})).rejects.toThrow("osvUrl must be");
    }
    const kev = start({ kev: true, kevUrl: "ftp://x/y.json" });
    await expect(kev.box.call("vulns_check", {})).rejects.toThrow("kevUrl must be");
  });
});

describe("limits", () => {
  it("vulnPackages bounds the releases asked, and vulnDetails the advisories read in full", async () => {
    const few = start(settings({ vulnPackages: 2 }));
    const result = await few.box.call("vulns_check", {});
    expect(result["checked"]).toBe(2);
    expect(result["truncated"]).toBe(true);
    expect((queriesOf(few.fake.sent)[0] as unknown[]).length).toBe(2);
    const one = start(settings({ vulnDetails: 1 }));
    const brief = await one.box.call("vulns_check", {});
    expect(one.fake.sent.filter((sent) => sent.method === "GET")).toHaveLength(1);
    expect((brief["notes"] as string[]).join(" ")).toContain("read in full (vulnDetails)");
  });

  it("is switched off with the package's enabled setting and refuses a bad setting", async () => {
    const off = start(settings({ enabled: false }));
    await expect(off.box.call("vulns_check", {})).rejects.toThrow("turned off");
    const bad = start(settings({ vulnPackages: 0 }));
    await expect(bad.box.call("vulns_check", {})).rejects.toThrow("vulnPackages");
  });
});
