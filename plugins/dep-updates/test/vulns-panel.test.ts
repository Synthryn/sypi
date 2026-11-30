import { afterEach, describe, expect, it } from "vitest";
import { cleanup, flat } from "./helpers.ts";
import { dest, OSV_DESTINATIONS, server, settings, start } from "./osv-fixtures.ts";

afterEach(cleanup);

describe("/vulns panel", () => {
  it("lists packages with severity chips, aliases, fixed versions and open buttons, worst first", async () => {
    const { box } = start(settings());
    expect(await box.vulns()).toEqual({ status: "shown" });
    expect(box.groups()).toEqual(["minimist 1.2.0 (2)", "lodash 4.17.20 (1)", "@s/pkg 2.0.0 (1)"]);
    expect(box.texts()).toContain("GHSA-min2  CVE-2021-44906");
    expect(box.texts()).toContain("Command injection in lodash — fixed in 4.17.21");
    expect(box.texts()).toContain("Scoped — no fixed version listed");
    expect(box.chips()).toContainEqual([
      "critical 1/danger",
      "high 1/danger",
      "moderate 1/warning",
      "unknown 1/neutral",
    ]);
    expect(box.chips()).toContainEqual(["critical 9.8/danger"]);
    expect(box.chips()).toContainEqual(["moderate/warning"]);
    expect(box.chips()).toContainEqual(["unknown/neutral"]);
    expect(box.buttons().filter((button) => button.label === "Open advisory")).toHaveLength(4);
    expect(box.buttons().map((button) => button.nodeId)).toContain("mode:outdated");
  });

  it("opens an advisory in the browser through the url.open effect, built from the report", async () => {
    const { box } = start(settings());
    await box.vulns();
    const button = box.buttons().find((one) => one.nodeId.endsWith("|GHSA-lodash"));
    expect(button).toBeDefined();
    await box.press(button?.nodeId ?? "");
    expect(box.effects.filter((effect) => effect["kind"] === "url.open")).toEqual([
      { kind: "url.open", url: "https://osv.dev/vulnerability/GHSA-lodash" },
    ]);
    await box.press("open:x|https://evil.test/");
    expect(box.effects.filter((effect) => effect["kind"] === "url.open")).toHaveLength(1);
    expect(box.texts()).toContain("That advisory is no longer listed.");
  });

  it("filters by severity choice and name, pages, and looks up again only on request", async () => {
    const { box, fake } = start(settings({ rowsShown: 1 }));
    await box.vulns();
    const count = fake.sent.length;
    expect(box.groups()).toEqual(["minimist 1.2.0 (2)"]);
    await box.press("next");
    expect(box.groups()).toEqual(["lodash 4.17.20 (1)"]);
    await box.choose("minsev", "critical");
    expect(box.groups()).toEqual(["minimist 1.2.0 (1)"]);
    await box.choose("minsev", "low");
    await box.type("filter", "scoped");
    expect(box.groups()).toEqual([]);
    await box.type("filter", "@s");
    expect(box.groups()).toEqual(["@s/pkg 2.0.0 (1)"]);
    expect(fake.sent).toHaveLength(count);
    await box.press("refresh");
    expect(fake.sent).toHaveLength(count * 2);
  });

  it("switches between the outdated list and the vulnerabilities", async () => {
    const { box } = start(settings());
    await box.vulns();
    await box.press("mode:outdated");
    expect(box.buttons().map((button) => button.nodeId)).toContain("mode:vulns");
    await box.press("mode:vulns");
    expect(box.groups()[0]).toBe("minimist 1.2.0 (2)");
  });

  it("shows why there is nothing to list: no consent, or the plugin turned off", async () => {
    const { box } = start({});
    await box.vulns();
    expect(box.texts()[0]).toContain("OSV is not connected");
    expect(box.buttons().map((button) => button.label)).toEqual([
      "Look up again",
      "Outdated packages",
    ]);
    const off = start(settings({ enabled: false }));
    await off.box.vulns();
    expect(off.box.texts()[0]).toContain("turned off");
  });

  it("follows the settings when they change: kev marks and the tones", async () => {
    const { box } = start(
      settings({
        destinations: [
          ...OSV_DESTINATIONS,
          dest("kev", "GET", "https://www.cisa.gov/sites/default/files/feeds/"),
        ],
      }),
    );
    await box.vulns();
    expect(box.chips()).toContainEqual(["critical 9.8/danger"]);
    expect(box.texts()).not.toContain("exploited");
    box.nextConfig(
      settings({
        kev: true,
        vulnTones: { critical: "warning" },
        destinations: [
          ...OSV_DESTINATIONS,
          dest("kev", "GET", "https://www.cisa.gov/sites/default/files/feeds/"),
        ],
      }),
    );
    await box.vulns();
    expect(box.chips()).toContainEqual(["critical 9.8/warning", "exploited (CISA KEV)/warning"]);
    expect(box.chips().some((chips) => chips.some((chip) => chip.startsWith("exploited 1")))).toBe(
      true,
    );
    expect(flat(box.latest()).length).toBeLessThan(128);
  });

  it("stays within the host's 128 nodes with a long list", async () => {
    const many = Object.fromEntries(
      Array.from({ length: 40 }, (_, at) => [`node_modules/lodash${at}`, { version: "1.0.0" }]),
    );
    const fake = server();
    const reply = (effect: Record<string, unknown>) => {
      if (String(effect["url"]).endsWith("/querybatch")) {
        const queries = JSON.parse(String(effect["body"])).queries as unknown[];
        return {
          statusCode: 200,
          body: JSON.stringify({
            results: queries.map(() => ({
              vulns: [{ id: "GHSA-lodash" }, { id: "GHSA-min1" }, { id: "GHSA-min2" }],
            })),
          }),
        };
      }
      return fake.reply(effect);
    };
    const { box } = start(
      settings({ rowsShown: 12 }),
      { sent: [], reply },
      {
        "package-lock.json": JSON.stringify({ packages: many }),
      },
    );
    await box.vulns();
    expect(flat(box.latest()).length).toBeLessThan(128);
    expect(box.groups()).toHaveLength(8);
  });
});
