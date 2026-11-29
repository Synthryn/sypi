/**
 * Answers shaped like Confluence Cloud's REST APIs as Atlassian documents them: v2 (`/wiki/api/v2`) objects
 * with `id`, `spaceId`, `version` and a `body` per representation, `results` + `_links.next` lists; v1
 * (`/wiki/rest/api/search`) results with `content`, `excerpt` and `resultGlobalContainer`. `serve` is the
 * whole server: the unit harness and the fake server of the end-to-end scenario both answer through it.
 */
export const SITE = "https://acme.atlassian.net";
export const ENG = "100001";
export const DOCS = "100002";
export const PAGE = "1001";
export const ADF_PAGE = "1002";
export const CHILD = "1003";
export const NEW_ID = "2001";

export const SPACES = [
  { id: ENG, key: "ENG", name: "Engineering", type: "global", status: "current" },
  { id: DOCS, key: "DOCS", name: "Documentation", type: "global", status: "current" },
];

/** A page body in storage format: every construct the reader maps, and some it can only name. */
export const STORAGE = [
  "<h1>Release roadmap</h1>",
  '<p>Plan with <strong>bold</strong>, <em>italic</em>, <code>code</code> and a <a href="https://example.com/x">link</a> &amp; entities&nbsp;&mdash; done.</p>',
  '<ac:structured-macro ac:name="info" ac:schema-version="1"><ac:parameter ac:name="title">Heads up</ac:parameter><ac:rich-text-body><p>Freeze is on <strong>Friday</strong>.</p></ac:rich-text-body></ac:structured-macro>',
  "<h2>Goals</h2>",
  "<ul><li>Ship search<ul><li>Spaces list</li></ul></li><li>Ship pages</li></ul>",
  "<ol><li>First</li><li>Second</li></ol>",
  "<ac:task-list><ac:task><ac:task-id>1</ac:task-id><ac:task-status>complete</ac:task-status><ac:task-body>Write docs</ac:task-body></ac:task><ac:task><ac:task-id>2</ac:task-id><ac:task-status>incomplete</ac:task-status><ac:task-body>Tag release</ac:task-body></ac:task></ac:task-list>",
  '<ac:structured-macro ac:name="code" ac:schema-version="1"><ac:parameter ac:name="language">python</ac:parameter><ac:plain-text-body><![CDATA[if a < b and c > d:\n    print("ok")]]></ac:plain-text-body></ac:structured-macro>',
  "<table><colgroup><col /><col /></colgroup><tbody><tr><th>Name</th><th>Score</th></tr><tr><td><p>Ana</p></td><td>9 | 10</td></tr><tr><td>Bo</td><td></td></tr></tbody></table>",
  '<ac:structured-macro ac:name="expand"><ac:parameter ac:name="title">More detail</ac:parameter><ac:rich-text-body><p>Hidden words.</p></ac:rich-text-body></ac:structured-macro>',
  '<ac:structured-macro ac:name="toc" ac:schema-version="1" />',
  '<ac:structured-macro ac:name="drawio" ac:schema-version="1"><ac:parameter ac:name="diagramName">arch</ac:parameter></ac:structured-macro>',
  '<p>See <ac:link><ri:page ri:content-title="Design notes" /></ac:link>, <ac:link><ri:user ri:account-id="abc" /><ac:plain-text-link-body><![CDATA[Ana Lopez]]></ac:plain-text-link-body></ac:link> and status <ac:structured-macro ac:name="status"><ac:parameter ac:name="title">IN PROGRESS</ac:parameter></ac:structured-macro>.</p>',
  '<p><ac:image ac:alt="Diagram"><ri:attachment ri:filename="arch.png" /></ac:image></p>',
  "<blockquote><p>Quoted line</p></blockquote><hr />",
].join("");

/** The same sort of page in Atlassian document format, as a page of the new editor sends it. */
export const ADF = JSON.stringify({
  type: "doc",
  version: 1,
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Meeting notes" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Agreed " },
        { type: "text", text: "firmly", marks: [{ type: "strong" }] },
        { type: "text", text: " on " },
        {
          type: "text",
          text: "docs",
          marks: [{ type: "link", attrs: { href: "https://example.com/docs" } }],
        },
        { type: "hardBreak" },
        { type: "mention", attrs: { id: "u1", text: "@Ana" } },
      ],
    },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Alpha" }] },
            {
              type: "orderedList",
              content: [
                {
                  type: "listItem",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Nested" }] }],
                },
              ],
            },
          ],
        },
        {
          type: "listItem",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Beta" }] }],
        },
      ],
    },
    {
      type: "taskList",
      content: [
        { type: "taskItem", attrs: { state: "DONE" }, content: [{ type: "text", text: "Ship" }] },
      ],
    },
    {
      type: "codeBlock",
      attrs: { language: "js" },
      content: [{ type: "text", text: "const a = 1;" }],
    },
    {
      type: "panel",
      attrs: { panelType: "warning" },
      content: [{ type: "paragraph", content: [{ type: "text", text: "Careful" }] }],
    },
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Key" }] }],
            },
            {
              type: "tableHeader",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Value" }] }],
            },
          ],
        },
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }],
            },
            {
              type: "tableCell",
              content: [{ type: "paragraph", content: [{ type: "text", text: "1" }] }],
            },
          ],
        },
      ],
    },
    { type: "extension", attrs: { extensionKey: "roadmap" } },
    { type: "blockCard", attrs: { url: "https://example.com" } },
  ],
});

export interface StoredPage {
  id: string;
  title: string;
  spaceId: string;
  parentId: string;
  version: number;
  storage?: string;
  adf?: string;
}
export const pages = (): Record<string, StoredPage> => ({
  [PAGE]: {
    id: PAGE,
    title: "Release roadmap",
    spaceId: ENG,
    parentId: "900",
    version: 7,
    storage: STORAGE,
  },
  [ADF_PAGE]: {
    id: ADF_PAGE,
    title: "Meeting notes",
    spaceId: DOCS,
    parentId: "",
    version: 2,
    adf: ADF,
  },
  [CHILD]: {
    id: CHILD,
    title: "Design notes",
    spaceId: ENG,
    parentId: PAGE,
    version: 1,
    storage: "<p>Short body.</p>",
  },
});

const pageObject = (page: StoredPage, site: string) => ({
  id: page.id,
  status: "current",
  title: page.title,
  spaceId: page.spaceId,
  parentId: page.parentId || null,
  version: { number: page.version, createdAt: "2026-11-20T10:00:00.000Z", message: "" },
  body: page.adf
    ? { atlas_doc_format: { representation: "atlas_doc_format", value: page.adf } }
    : { storage: { representation: "storage", value: page.storage ?? "" } },
  _links: {
    webui: `/spaces/${page.spaceId === ENG ? "ENG" : "DOCS"}/pages/${page.id}/${page.title.replaceAll(" ", "+")}`,
    base: `${site}/wiki`,
  },
});

const hit = (page: StoredPage) => ({
  content: {
    id: page.id,
    type: "page",
    status: "current",
    title: page.title,
    _links: {
      webui: `/spaces/${page.spaceId === ENG ? "ENG" : "DOCS"}/pages/${page.id}/${page.title.replaceAll(" ", "+")}`,
    },
  },
  title: page.title,
  excerpt: `…the @@@hl@@@${page.title.split(" ")[0]}@@@endhl@@@ plan…`,
  url: `/spaces/${page.spaceId === ENG ? "ENG" : "DOCS"}/pages/${page.id}`,
  resultGlobalContainer: {
    title: page.spaceId === ENG ? "Engineering" : "Documentation",
    displayUrl: `/spaces/${page.spaceId === ENG ? "ENG" : "DOCS"}`,
  },
  lastModified: "2026-11-20T10:00:00.000Z",
});

export const failure = (status: number, title: string, detail = ""): [number, unknown] => [
  status,
  {
    errors: [
      {
        status,
        code: title.toUpperCase().replaceAll(" ", "_"),
        title,
        ...(detail ? { detail } : {}),
      },
    ],
  },
];

export interface Created {
  readonly spaceId: string;
  readonly parentId?: string;
  readonly title: string;
  readonly storage: string;
}
/** A Confluence with a few pages; writes change it, and a created page is listed in `created`. */
export function createServer(site = SITE) {
  const store = pages();
  const created: Created[] = [];
  const serve = (method: string, url: string, body: Record<string, unknown>): [number, unknown] => {
    const [path = "", query = ""] = url.split("?");
    const params = new URLSearchParams(query);
    if (method === "GET" && path === "/wiki/rest/api/search") {
      const cql = params.get("cql") ?? "";
      const words = /text ~ "((?:[^"\\]|\\.)*)"/u.exec(cql)?.[1]?.toLowerCase() ?? "";
      const space = /space = "([^"]+)"/u.exec(cql)?.[1];
      const found = Object.values(store).filter(
        (page) =>
          (!space || (space === "ENG") === (page.spaceId === ENG)) &&
          (words === "" || `${page.title} ${page.storage ?? ""}`.toLowerCase().includes(words)),
      );
      const limit = Number(params.get("limit") ?? 25);
      return [
        200,
        {
          results: [
            ...found.slice(0, limit).map(hit),
            { user: { accountId: "u1" }, title: "Ana", url: "/people/u1" },
          ],
          start: 0,
          limit,
          size: Math.min(found.length, limit),
          totalSize: found.length,
          _links: found.length > limit ? { next: "/rest/api/search?next=1" } : {},
        },
      ];
    }
    if (method === "GET" && path === "/wiki/api/v2/spaces") {
      const key = params.get("keys");
      const all = key ? SPACES.filter((space) => space.key === key) : SPACES;
      return [200, { results: all.slice(0, Number(params.get("limit") ?? 25)), _links: {} }];
    }
    const spaceId = /^\/wiki\/api\/v2\/spaces\/(\d+)$/u.exec(path)?.[1];
    if (method === "GET" && spaceId) {
      const found = SPACES.find((space) => space.id === spaceId);
      return found ? [200, found] : failure(404, "Not Found");
    }
    const id = /^\/wiki\/api\/v2\/pages\/(\d+)$/u.exec(path)?.[1];
    if (method === "GET" && id) {
      const page = store[id];
      return page
        ? [200, pageObject(page, site)]
        : failure(404, "Not Found", "No page with this id.");
    }
    if (method === "POST" && path === "/wiki/api/v2/pages") {
      const text = (body["body"] as { value?: string } | undefined)?.value ?? "";
      created.push({
        spaceId: String(body["spaceId"]),
        ...(typeof body["parentId"] === "string" ? { parentId: body["parentId"] } : {}),
        title: String(body["title"]),
        storage: text,
      });
      return [
        200,
        {
          id: NEW_ID,
          status: "current",
          title: body["title"],
          spaceId: body["spaceId"],
          _links: { webui: `/spaces/ENG/pages/${NEW_ID}/New`, base: `${site}/wiki` },
        },
      ];
    }
    if (method === "PUT" && id) {
      const page = store[id];
      if (!page) return failure(404, "Not Found");
      const version = (body["version"] as { number?: number } | undefined)?.number;
      if (version !== page.version + 1)
        return failure(409, "Conflict", `Version ${String(version)} is not the next version.`);
      page.storage = (body["body"] as { value?: string }).value ?? "";
      page.version = version;
      return [200, pageObject(page, site)];
    }
    return failure(404, "Not Found", `no such route in the fixture: ${method} ${path}`);
  };
  return { serve, store, created };
}
