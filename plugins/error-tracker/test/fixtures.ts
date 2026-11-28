/**
 * Answers shaped like the Sentry-compatible public REST API documents them: an issue's counts are text
 * (`count`) or integers (`userCount`), `assignedTo` is an actor object or null, and an event lists its
 * `entries`, the `exception` entry holding `values` (oldest first) with a stacktrace of `frames` (oldest
 * call first, `lineNo`, `inApp`, `context` pairs).
 */
const ORG = "https://errors.test/organizations/acme";
const WEB = { id: "11", name: "Web", slug: "web", platform: "python" };
const API = { id: "12", name: "Api Gateway", slug: "api-gateway", platform: "node" };

export const PROJECTS = [WEB, API];

const issue = (
  id: number,
  shortId: string,
  title: string,
  project: typeof WEB,
  extra: Record<string, unknown> = {},
) => ({
  id: String(id),
  shortId,
  title,
  culprit: "app.views in handler",
  permalink: `${ORG}/issues/${id}/`,
  level: "error",
  status: "unresolved",
  substatus: "ongoing",
  count: "412",
  userCount: 37,
  firstSeen: "2026-11-01T08:00:00.000Z",
  lastSeen: "2026-11-27T10:15:00.000Z",
  project,
  assignedTo: null,
  metadata: { type: title.split(":")[0], value: "" },
  isUnhandled: true,
  stats: { "24h": [[1764000000, 3]] },
  ...extra,
});
export const KEY_ERROR = issue(1001, "WEB-1A", "KeyError: 'user'", WEB);
export const ISSUES = [
  KEY_ERROR,
  issue(1002, "WEB-2B", "TimeoutError: upstream", WEB, {
    count: "8",
    userCount: 2,
    level: "warning",
  }),
  issue(2001, "API-GATEWAY-3", "TypeError: undefined is not a function", API, {
    count: "1500",
    userCount: 210,
    level: "fatal",
    assignedTo: { type: "user", id: "5", name: "Ana L", email: "ana@example.org" },
  }),
];

const frame = (
  filename: string,
  fn: string,
  lineNo: number,
  inApp: boolean,
  context: [number, string][] = [],
) => ({
  filename,
  absPath: filename,
  function: fn,
  module: filename.split("/").at(-1)?.replace(/\.py$/u, ""),
  lineNo,
  colNo: null,
  inApp,
  context,
});
/** The newest event of WEB-1A: the failing frame is the last one. */
export const LATEST = {
  id: "e1",
  eventID: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  groupID: "1001",
  title: "KeyError: 'user'",
  message: "KeyError: 'user'",
  platform: "python",
  dateCreated: "2026-11-27T10:15:00.000Z",
  user: { id: "9", email: "sam@example.org", ip_address: null },
  release: { version: "web@1.4.2" },
  tags: [
    { key: "environment", value: "production" },
    { key: "release", value: "web@1.4.2" },
    { key: "level", value: "error" },
  ],
  entries: [
    {
      type: "exception",
      data: {
        values: [
          {
            type: "KeyError",
            value: "'user'",
            module: "builtins",
            stacktrace: {
              frames: [
                frame(
                  "/usr/lib/python3/site-packages/flask/app.py",
                  "full_dispatch_request",
                  880,
                  false,
                ),
                frame("/srv/app/src/app/server.py", "dispatch", 4, true),
                frame("/srv/app/src/app/views.py", "handler", 4, true, [
                  [2, "    session = load()"],
                  [3, "    # the cookie may be missing"],
                  [4, "    return session['user']"],
                  [5, ""],
                ]),
              ],
            },
          },
        ],
      },
    },
    { type: "breadcrumbs", data: { values: [] } },
  ],
};
/** An event whose frames name files the workspace does not have. */
export const OUTSIDE = {
  ...LATEST,
  entries: [
    {
      type: "exception",
      data: {
        values: [
          {
            type: "KeyError",
            value: "'user'",
            stacktrace: {
              frames: [
                frame("/opt/other/lib/thing.py", "run", 77, true, [
                  [76, "    value = compute()"],
                  [77, "    return value['user']"],
                ]),
              ],
            },
          },
        ],
      },
    },
  ],
};
export const EVENTS = [
  {
    id: "e2",
    eventID: "ff00",
    title: "KeyError: 'user'",
    dateCreated: "2026-11-27T10:15:00.000Z",
    tags: [
      { key: "environment", value: "production" },
      { key: "release", value: "web@1.4.2" },
    ],
    user: { username: "sam" },
  },
  {
    id: "e3",
    eventID: "ee11",
    title: "KeyError: 'user'",
    dateCreated: "2026-11-27T09:00:00.000Z",
    tags: [{ key: "environment", value: "staging" }],
    user: null,
  },
];
export const ORGANIZATIONS = [{ id: "1", slug: "acme", name: "Acme" }];
