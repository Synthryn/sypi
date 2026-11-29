/**
 * Answers shaped like Notion's REST API (version 2022-06-28) as its reference documents it: every object
 * has `object` and `id`, lists are `{results, has_more, next_cursor}`, rich text carries `plain_text`,
 * `annotations` and `href`, a block holds its payload under its own type name.
 */
export const PAGE = "a1b2c3d4-0000-4000-8000-000000000001";
export const SUB = "a1b2c3d4-0000-4000-8000-000000000002";
export const DB = "a1b2c3d4-0000-4000-8000-0000000000d1";
export const ROW = "a1b2c3d4-0000-4000-8000-0000000000e1";
export const ROW2 = "a1b2c3d4-0000-4000-8000-0000000000e2";

export const rich = (
  content: string,
  marks: Record<string, boolean> = {},
  href: string | null = null,
) => ({
  type: "text",
  text: { content, link: href ? { url: href } : null },
  annotations: {
    bold: false,
    italic: false,
    strikethrough: false,
    underline: false,
    code: false,
    color: "default",
    ...marks,
  },
  plain_text: content,
  href,
});
const R = (content: string) => [rich(content)];

let serial = 0;
export const block = (
  type: string,
  payload: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) => ({
  object: "block",
  id: `b-${++serial}`,
  type,
  has_children: false,
  archived: false,
  [type]: payload,
  ...extra,
});

export const title = (content: string) => ({ id: "title", type: "title", title: R(content) });
export const page = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  object: "page",
  id,
  url: `https://www.notion.so/${name.replaceAll(" ", "-")}-${id.replaceAll("-", "")}`,
  last_edited_time: "2026-11-20T10:00:00.000Z",
  properties: { title: title(name) },
  ...extra,
});

/** The kinds of block a page can hold, nested the way Notion nests them. */
export const NESTED: Record<string, unknown[]> = {
  "b-bullet": [
    block(
      "bulleted_list_item",
      { rich_text: R("Child bullet") },
      { id: "b-child", has_children: true },
    ),
    block("paragraph", { rich_text: R("Explained under the bullet") }),
  ],
  "b-child": [block("to_do", { rich_text: R("Grandchild"), checked: false })],
  "b-table": [
    block("table_row", { cells: [R("Name"), R("Score")] }),
    block("table_row", { cells: [R("Ana"), R("9 | 10")] }),
    block("table_row", { cells: [R("Bo"), []] }),
  ],
  "b-columns": [block("column", {}, { id: "b-col", has_children: true })],
  "b-col": [block("paragraph", { rich_text: R("In a column") })],
  "b-toggle": [block("paragraph", { rich_text: R("Hidden detail") })],
  "b-quote": [block("paragraph", { rich_text: R("Quoted child") })],
};

export const BLOCKS = [
  block("heading_1", { rich_text: R("Roadmap"), is_toggleable: false, color: "default" }),
  block("paragraph", {
    rich_text: [
      rich("Plain "),
      rich("bold", { bold: true }),
      rich(" "),
      rich("italic", { italic: true }),
      rich(" "),
      rich("gone", { strikethrough: true }),
      rich(" "),
      rich("code", { code: true }),
      rich(" and a "),
      rich("link", {}, "https://example.org/x"),
    ],
  }),
  block("heading_2", { rich_text: R("Plans") }),
  block("heading_3", { rich_text: R("Details") }),
  block(
    "bulleted_list_item",
    { rich_text: R("First bullet") },
    { id: "b-bullet", has_children: true },
  ),
  block("bulleted_list_item", { rich_text: R("Second bullet") }),
  block("numbered_list_item", { rich_text: R("One") }),
  block("numbered_list_item", { rich_text: R("Two") }),
  block("to_do", { rich_text: R("Ship it"), checked: true }),
  block("to_do", { rich_text: R("Test it"), checked: false }),
  block("toggle", { rich_text: R("More") }, { id: "b-toggle", has_children: true }),
  block("quote", { rich_text: R("Wise words") }, { id: "b-quote", has_children: true }),
  block("callout", { rich_text: R("Careful"), icon: { type: "emoji", emoji: "⚠️" } }),
  block("code", { rich_text: R("print('hi')\nprint('there')"), language: "python", caption: [] }),
  block("code", { rich_text: R("plain words"), language: "plain text" }),
  block("divider", {}),
  block("equation", { expression: "E = mc^2" }),
  block(
    "table",
    { table_width: 2, has_column_header: true, has_row_header: false },
    { id: "b-table", has_children: true },
  ),
  block("child_page", { title: "Sub page" }, { id: SUB, has_children: true }),
  block("child_database", { title: "Tasks" }, { id: DB }),
  block("link_to_page", { type: "page_id", page_id: SUB }),
  block("bookmark", { url: "https://example.org/read", caption: [] }),
  block("image", {
    type: "external",
    external: { url: "https://example.org/a.png" },
    caption: R("A picture"),
  }),
  block("file", {
    type: "file",
    file: { url: "https://files.example.org/f.pdf" },
    name: "spec.pdf",
    caption: [],
  }),
  block("column_list", {}, { id: "b-columns", has_children: true }),
  block("table_of_contents", { color: "default" }),
  block("ai_block", {}),
  block("paragraph", { rich_text: [] }),
];

export const DB_SCHEMA = {
  object: "database",
  id: DB,
  url: `https://www.notion.so/${DB.replaceAll("-", "")}`,
  title: R("Tasks"),
  last_edited_time: "2026-11-21T10:00:00.000Z",
  properties: {
    Name: { id: "title", name: "Name", type: "title", title: {} },
    Status: { id: "s", name: "Status", type: "status", status: {} },
    Tags: { id: "t", name: "Tags", type: "multi_select", multi_select: {} },
    Points: { id: "p", name: "Points", type: "number", number: {} },
    Done: { id: "d", name: "Done", type: "checkbox", checkbox: {} },
    Due: { id: "u", name: "Due", type: "date", date: {} },
    Notes: { id: "n", name: "Notes", type: "rich_text", rich_text: {} },
    Owner: { id: "o", name: "Owner", type: "people", people: {} },
    Link: { id: "l", name: "Link", type: "url", url: {} },
    Related: { id: "r", name: "Related", type: "relation", relation: {} },
  },
};
const row = (id: string, name: string, status: string, points: number) =>
  page(id, name, {
    properties: {
      Name: title(name),
      Status: { id: "s", type: "status", status: { name: status } },
      Tags: { id: "t", type: "multi_select", multi_select: [{ name: "ui" }, { name: "bug" }] },
      Points: { id: "p", type: "number", number: points },
      Done: { id: "d", type: "checkbox", checkbox: status === "Done" },
      Due: { id: "u", type: "date", date: { start: "2026-12-01", end: "2026-12-05" } },
      Notes: { id: "n", type: "rich_text", rich_text: R("note") },
      Owner: { id: "o", type: "people", people: [{ name: "Ana" }] },
      Link: { id: "l", type: "url", url: "https://example.org" },
      Related: { id: "r", type: "relation", relation: [{ id: "x" }, { id: "y" }] },
    },
  });
export const ROWS = [row(ROW, "Fix header", "In progress", 3), row(ROW2, "Write docs", "Done", 5)];
export const HITS: Record<string, unknown>[] = [
  page(PAGE, "Roadmap"),
  { ...DB_SCHEMA, object: "database" },
  page(SUB, "Sub page", { last_edited_time: "2026-11-19T10:00:00.000Z" }),
];
export const PAGE_OBJECT = page(PAGE, "Roadmap", {
  properties: {
    title: title("Roadmap"),
    Status: { id: "s", type: "status", status: { name: "Active" } },
    Owner: { id: "o", type: "people", people: [{ name: "Ana" }, { name: "Bo" }] },
    Empty: { id: "e", type: "rich_text", rich_text: [] },
  },
});
