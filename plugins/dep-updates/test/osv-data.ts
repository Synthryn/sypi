// Pure fixtures shared by the plugin's tests and the headless qualification's fake OSV server.

export const PACKAGE_LOCK = JSON.stringify({
  lockfileVersion: 3,
  packages: {
    "": { name: "app", version: "1.0.0" },
    "node_modules/lodash": { version: "4.17.20" },
    "node_modules/minimist": { version: "1.2.0" },
    "node_modules/clean": { version: "1.0.0" },
    "node_modules/a/node_modules/@s/pkg": { version: "2.0.0" },
    "node_modules/linked": { link: true, version: "9.9.9" },
  },
});

export const ADVISORIES: Record<string, object> = {
  "GHSA-lodash": {
    id: "GHSA-lodash",
    aliases: ["CVE-2021-23337", "GHSA-lodash"],
    summary: "Command injection in lodash",
    severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:H" }],
    affected: [
      {
        package: { ecosystem: "npm", name: "lodash" },
        ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "4.17.21" }] }],
      },
      { package: { ecosystem: "npm", name: "other" }, ranges: [{ events: [{ fixed: "9.9.9" }] }] },
    ],
  },
  "GHSA-min1": {
    id: "GHSA-min1",
    aliases: ["CVE-2020-7598"],
    summary: "Prototype pollution in minimist",
    database_specific: { severity: "MODERATE" },
    affected: [
      {
        package: { ecosystem: "npm", name: "minimist" },
        ranges: [{ events: [{ introduced: "0" }, { fixed: "1.2.3" }] }],
      },
    ],
  },
  "GHSA-min2": {
    id: "GHSA-min2",
    aliases: ["CVE-2021-44906"],
    summary: "Prototype pollution again",
    severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H" }],
    affected: [
      {
        package: { ecosystem: "npm", name: "minimist" },
        ranges: [{ events: [{ introduced: "0" }, { fixed: "1.2.6" }] }],
      },
    ],
  },
  "GHSA-scoped": { id: "GHSA-scoped", summary: "Scoped", affected: [] },
};
export const KEV_FEED = JSON.stringify({
  vulnerabilities: [{ cveID: "CVE-2021-44906" }, { cveID: "CVE-2000-0001" }],
});

/** A fake OSV: querybatch pages minimist over two calls; `vulns/{id}` answers from ADVISORIES. */
export const json = (body: unknown, statusCode = 200) => ({
  statusCode,
  body: JSON.stringify(body),
});

/** What OSV answers for `route` (the path below its base): querybatch pages minimist over two calls, `vulns/{id}` reads ADVISORIES. */
export function osvAnswer(
  route: string,
  body: Record<string, unknown>,
  detailStatus: Readonly<Record<string, number>> = {},
): { statusCode: number; body: string } {
  if (route === "querybatch") {
    const queries = body["queries"] as {
      package: { name: string };
      version: string;
      page_token?: string;
    }[];
    return json({
      results: queries.map((query) => {
        if (query.package.name === "lodash") return { vulns: [{ id: "GHSA-lodash" }] };
        if (query.package.name === "minimist")
          return query.page_token === "p2"
            ? { vulns: [{ id: "GHSA-min2" }] }
            : { vulns: [{ id: "GHSA-min1" }], next_page_token: "p2" };
        if (query.package.name === "@s/pkg") return { vulns: [{ id: "GHSA-scoped" }] };
        return {};
      }),
    });
  }
  const id = decodeURIComponent(route.replace("vulns/", ""));
  const status = detailStatus[id];
  if (status) return json({ code: status }, status);
  return ADVISORIES[id] ? json(ADVISORIES[id]) : json({ code: 5 }, 404);
}
