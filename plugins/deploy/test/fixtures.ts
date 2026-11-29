/** What each provider's API answers, in the shapes their documentation shows (trimmed to the fields read). */
const NOW = Date.parse("2026-11-29T12:00:00Z");
export const clock = () => NOW;
const ago = (ms: number) => NOW - ms;
const iso = (ms: number) => new Date(ago(ms)).toISOString();

export const VERCEL_LIST = {
  deployments: [
    {
      uid: "dpl_AAAA1111BBBB",
      name: "web",
      url: "web-aaaa.vercel.app",
      state: "READY",
      created: ago(5 * 60_000),
      target: "production",
      projectId: "prj_123",
      meta: {
        githubCommitRef: "main",
        githubCommitSha: "0123456789abcdef",
        githubCommitMessage: "Fix header\n\nlong body",
      },
    },
    {
      uid: "dpl_CCCC2222DDDD",
      name: "web",
      url: "web-cccc.vercel.app",
      state: "ERROR",
      created: ago(3 * 3_600_000),
      target: null,
      projectId: "prj_123",
      meta: {
        githubCommitRef: "feat/x",
        githubCommitSha: "fedcba9876543210",
        githubCommitMessage: "WIP",
      },
    },
    {
      uid: "dpl_EEEE3333FFFF",
      url: "web-eeee.vercel.app",
      state: "BUILDING",
      created: ago(30_000),
      projectId: "prj_123",
      meta: {},
    },
  ],
};
export const VERCEL_EVENTS = [
  { type: "stdout", created: 3, text: "\u001b[32mDone\u001b[0m" },
  { type: "stderr", created: 2, payload: { text: "warn: slow" } },
  { type: "command", created: 1, text: "pnpm build" },
];

export const NETLIFY_LIST = [
  {
    id: "5f1e0000aaaa",
    state: "ready",
    branch: "main",
    commit_ref: "abcdef0123456",
    title: "Add pricing",
    context: "production",
    ssl_url: "https://site.netlify.app",
    deploy_ssl_url: "https://5f1e0000aaaa--site.netlify.app",
    created_at: iso(2 * 3_600_000),
  },
  {
    id: "6a2f1111bbbb",
    state: "error",
    branch: "fix",
    commit_ref: "1111111aaaa",
    title: "Broken",
    context: "deploy-preview",
    error_message: "Build script returned non-zero exit code: 2",
    created_at: iso(86_400_000 * 2),
  },
  { id: "7b303333cccc", state: "enqueued", branch: "main", created_at: iso(10_000) },
];
export const NETLIFY_LOG = [
  { message: "12:00:01 PM: Starting build", section: "starting" },
  { message: "12:00:09 PM: Error: boom", section: "building" },
];

export const CLOUDFLARE_ACCOUNTS = { result: [{ id: "acc1" }] };
export const CLOUDFLARE_LIST = {
  result: [
    {
      id: "11111111-2222-3333-4444-555555555555",
      short_id: "11111111",
      environment: "production",
      url: "https://11111111.docs.pages.dev",
      created_on: iso(60 * 60_000),
      latest_stage: { name: "deploy", status: "success" },
      deployment_trigger: {
        metadata: { branch: "main", commit_hash: "abcdef0123", commit_message: "Docs" },
      },
    },
    {
      id: "99999999-2222-3333-4444-555555555555",
      short_id: "99999999",
      environment: "preview",
      url: "https://99999999.docs.pages.dev",
      created_on: iso(1000),
      latest_stage: { name: "build", status: "active" },
      deployment_trigger: {
        metadata: { branch: "wip", commit_hash: "0000000", commit_message: "x" },
      },
    },
  ],
};
export const CLOUDFLARE_LOGS = {
  result: {
    total: 2,
    data: [
      { ts: "2026-11-29T11:00:01Z", line: "Cloning repository" },
      { ts: "2026-11-29T11:00:05Z", line: "Build failed: oops" },
    ],
  },
};

export const FLY_LIST = {
  data: {
    app: {
      hostname: "api.fly.dev",
      releases: {
        nodes: [
          {
            id: "rel-3",
            version: 3,
            status: "succeeded",
            inProgress: false,
            description: "Release v3 created",
            reason: "deploy",
            createdAt: iso(60_000),
            imageRef: "registry.fly.io/api:deployment-3",
          },
          {
            id: "rel-2",
            version: 2,
            status: "failed",
            inProgress: false,
            description: "Release v2 created",
            reason: "deploy",
            createdAt: iso(7_200_000),
            imageRef: "registry.fly.io/api:deployment-2",
          },
          {
            id: "rel-1",
            version: 1,
            status: "running",
            inProgress: true,
            description: "",
            reason: "",
            createdAt: iso(1000),
            imageRef: "",
          },
        ],
      },
    },
  },
};
export const FLY_LOGS = {
  data: [
    {
      id: "1",
      attributes: {
        timestamp: "2026-11-29T11:59:00Z",
        message: "listening on :8080",
        region: "iad",
        level: "info",
      },
    },
    {
      id: "2",
      attributes: {
        timestamp: "2026-11-29T11:59:30Z",
        message: "GET /health 200",
        region: "iad",
        level: "info",
      },
    },
  ],
};
