import { app, project } from "./helpers.ts";
import { KEV_FEED, osvAnswer, PACKAGE_LOCK } from "./osv-data.ts";

export { ADVISORIES, PACKAGE_LOCK } from "./osv-data.ts";

export const dest = (id: string, method: string, url: string) => ({
  destinationId: id,
  destinationRevision: "r1",
  method,
  url,
});
export const OSV_DESTINATIONS = [
  dest("osv-get", "GET", "https://api.osv.dev/v1/"),
  dest("osv-post", "POST", "https://api.osv.dev/v1/"),
];
export const KEV_URL =
  "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";
export const KEV_DESTINATION = dest(
  "kev",
  "GET",
  "https://www.cisa.gov/sites/default/files/feeds/",
);

export const CARGO_LOCK = `[[package]]
name = "app"
version = "0.1.0"

[[package]]
name = "serde"
version = "1.0.150"
source = "registry+https://github.com/rust-lang/crates.io-index"
dependencies = [
 "serde_derive",
]

[[package]]
name = "gitdep"
version = "0.2.0"
source = "git+https://example.test/x"
`;
export const PNPM_LOCK = `lockfileVersion: '9.0'

importers:
  .:
    dependencies:
      left-pad:
        specifier: ^1.3.0
        version: 1.3.0

packages:

  left-pad@1.3.0:
    resolution: {integrity: sha512-x}

  '@scope/thing@2.1.0(react@18.0.0)':
    resolution: {integrity: sha512-y}

  /old-style/3.0.1_peer@1:
    resolution: {integrity: sha512-z}

snapshots:

  left-pad@1.3.0: {}
`;
export const YARN_V1 = `# yarn lockfile v1


"@babel/core@^7.0.0", "@babel/core@^7.1.0":
  version "7.1.2"
  resolved "https://x"

debug@^4.0.0:
  version "4.3.4"
`;
export const YARN_BERRY = `__metadata:
  version: 8

"chalk@npm:^5.0.0":
  version: 5.3.0
  resolution: "chalk@npm:5.3.0"

"app@workspace:.":
  version: 0.0.0-use.local
`;
export const POETRY = `[[package]]
name = "requests"
version = "2.19.0"
description = "x"

[package.dependencies]
urllib3 = ">=1"
`;
export const UV = `version = 1

[[package]]
name = "jinja2"
version = "3.0.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "mine"
version = "0.1.0"
source = { editable = "." }
`;
export const GO_SUM = `github.com/gin-gonic/gin v1.7.0 h1:abc=
github.com/gin-gonic/gin v1.7.0/go.mod h1:abc=
golang.org/x/text v0.3.5 h1:def=
`;

export interface Sent {
  readonly method: string;
  readonly url: string;
  readonly body: Record<string, unknown>;
}
export function server(extra: { kev?: object | null; detailStatus?: Record<string, number> } = {}) {
  const sent: Sent[] = [];
  const reply = (effect: Record<string, unknown>): unknown => {
    const request = {
      method: String(effect["method"]),
      url: String(effect["url"]),
      body: effect["body"] ? (JSON.parse(effect["body"] as string) as Record<string, unknown>) : {},
    };
    sent.push(request);
    if (request.url === KEV_URL) {
      if (extra.kev === null) return null;
      return { statusCode: 200, body: KEV_FEED, ...extra.kev };
    }
    return osvAnswer(
      request.url.replace("https://api.osv.dev/v1/", ""),
      request.body,
      extra.detailStatus,
    );
  };
  return { sent, reply };
}

export const settings = (more: Record<string, unknown> = {}) => ({
  destinations: OSV_DESTINATIONS,
  ...more,
});
export const start = (
  config: Record<string, unknown>,
  fake = server(),
  files?: Record<string, string>,
) => {
  const { root } = project(files ?? { "package-lock.json": PACKAGE_LOCK });
  return { box: app(root, config, fake.reply), fake, root };
};
