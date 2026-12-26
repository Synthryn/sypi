import { decode, parse, textOf, walk, type El } from "./dom.ts";

interface Article {
  readonly title: string;
  readonly markdown: string;
}

const NOISE_TAG =
  /^(?:script|style|noscript|template|svg|iframe|canvas|form|button|select|dialog|nav|aside|footer|object|embed|audio|video|map|menu)$/u;
const NOISE_ROLE = /^(?:navigation|banner|contentinfo|complementary|search|dialog|alert)$/u;
const NOISE_CLASS =
  /(?:^|[\s_-])(?:comments?|sidebar|side-bar|footer|nav|navbar|menu|breadcrumbs?|share|sharing|social|cookie|consent|banner|popup|modal|advert|ads?|sponsor|promo|newsletter|related|recommended|skip-link|toolbar|pagination|paywall)(?:$|[\s_-])/iu;
const BLOCK =
  /^(?:p|div|section|article|main|header|figure|figcaption|details|summary|address|fieldset|body|html|center)$/u;

function noisy(el: El): boolean {
  const { attrs } = el;
  return (
    NOISE_TAG.test(el.tag) ||
    "hidden" in attrs ||
    attrs["aria-hidden"] === "true" ||
    /display\s*:\s*none/iu.test(attrs["style"] ?? "") ||
    NOISE_ROLE.test(attrs["role"] ?? "") ||
    (el.tag !== "body" &&
      el.tag !== "html" &&
      el.tag !== "article" &&
      el.tag !== "main" &&
      (attrs["class"] ?? "").length < 200 &&
      NOISE_CLASS.test(`${attrs["class"] ?? ""} ${attrs["id"] ?? ""}`))
  );
}
function prune(el: El): void {
  for (let i = el.children.length - 1; i >= 0; i -= 1) {
    const child = el.children[i];
    if (child === undefined || typeof child === "string") continue;
    if (noisy(child)) el.children.splice(i, 1);
    else prune(child);
  }
}

const length = (el: El): number => textOf(el).replace(/\s+/gu, " ").trim().length;
function linkLength(el: El): number {
  let total = 0;
  walk(el, (child) => {
    if (child.tag === "a") total += length(child);
  });
  return total;
}

function mainContent(body: El): El {
  const all: El[] = [];
  walk(body, (el) => all.push(el));
  const largest = (elements: readonly El[]): El | undefined => {
    let top: El | undefined;
    let most = -1;
    for (const el of elements) {
      const size = length(el);
      if (size > most) [top, most] = [el, size];
    }
    return top;
  };
  const labelled = largest(all.filter((el) => el.tag === "main" || el.attrs["role"] === "main"));
  if (labelled && length(labelled) >= 140) return labelled;
  const articles = all.filter((el) => el.tag === "article");
  if (articles.length === 1 && length(articles[0] as El) >= 140) return articles[0] as El;
  // Score containers by the prose paragraphs they hold; link-heavy ones lose.
  const scores = new Map<El, number>();
  for (const el of all) {
    if (!/^(?:p|pre|blockquote|td)$/u.test(el.tag) || !el.parent) continue;
    const size = length(el);
    if (size < 25) continue;
    const points =
      1 + (textOf(el).match(/[,，]/gu)?.length ?? 0) + Math.min(Math.floor(size / 100), 3);
    scores.set(el.parent, (scores.get(el.parent) ?? 0) + points);
    if (el.parent.parent)
      scores.set(el.parent.parent, (scores.get(el.parent.parent) ?? 0) + points / 2);
  }
  let best: El | undefined;
  let bestScore = 0;
  for (const [el, score] of scores) {
    const size = length(el);
    const adjusted = score * (1 - Math.min(1, linkLength(el) / Math.max(size, 1)));
    if (adjusted > bestScore) {
      best = el;
      bestScore = adjusted;
    }
  }
  return best && length(best) >= 140 ? best : body;
}

interface Context {
  readonly base: URL | undefined;
  readonly pre: boolean;
}
const inline = (value: string): string => value.replace(/\s+/gu, " ");
function href(el: El, context: Context): string {
  const raw = (el.attrs["href"] ?? "").trim();
  if (!raw || raw.startsWith("#") || /^(?:javascript|data|mailto):/iu.test(raw)) return "";
  try {
    return new URL(raw, context.base).href;
  } catch {
    return "";
  }
}
const wrap = (mark: string, body: string): string => {
  const trimmed = body.trim();
  return trimmed
    ? `${body.slice(0, body.length - body.trimStart().length)}${mark}${trimmed}${mark}${body.slice(body.trimEnd().length)}`
    : body;
};
const quote = (body: string): string =>
  body
    .trim()
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");

/** The table a row belongs to: a table inside a cell renders its own rows. */
function tableOf(row: El): El | undefined {
  let up = row.parent;
  while (up && up.tag !== "table") up = up.parent;
  return up;
}

function table(el: El, context: Context): string {
  const rows: string[][] = [];
  walk(el, (row) => {
    if (row.tag !== "tr" || tableOf(row) !== el) return;
    const cells = row.children.filter(
      (c): c is El => typeof c !== "string" && /^t[dh]$/u.test(c.tag),
    );
    if (cells.length > 0)
      rows.push(
        cells.map((cell) =>
          render(cell, context).replace(/\s+/gu, " ").trim().replaceAll("|", "\\|"),
        ),
      );
  });
  const [head, ...rest] = rows;
  if (!head) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const line = (row: readonly string[]) =>
    `| ${Array.from({ length: width }, (_, i) => row[i] ?? "").join(" | ")} |`;
  return `\n\n${[line(head), line(Array<string>(width).fill("---")), ...rest.map(line)].join("\n")}\n\n`;
}

function list(el: El, context: Context): string {
  const ordered = el.tag === "ol";
  let n = Number.parseInt(el.attrs["start"] ?? "1", 10) || 1;
  const items = el.children.flatMap((child): string[] => {
    if (typeof child === "string" || child.tag !== "li") return [];
    const marker = ordered ? `${n++}. ` : "- ";
    const body = render(child, context)
      .trim()
      .replace(/\n\n(?=(?:[-*]|\d+\.) )/gu, "\n")
      .split("\n");
    return [
      [
        `${marker}${body[0] ?? ""}`,
        ...body.slice(1).map((l) => (l ? `${" ".repeat(marker.length)}${l}` : l)),
      ].join("\n"),
    ];
  });
  return items.length > 0 ? `\n\n${items.join("\n")}\n\n` : "";
}

function render(node: El | string, context: Context): string {
  if (typeof node === "string") return context.pre ? decode(node) : inline(decode(node));
  const children = (next: Context = context) => node.children.map((c) => render(c, next)).join("");
  const { tag } = node;
  const heading = /^h([1-6])$/u.exec(tag);
  if (heading) {
    const text = inline(children()).trim();
    return text ? `\n\n${"#".repeat(Number(heading[1]))} ${text}\n\n` : "";
  }
  switch (tag) {
    case "br":
      return "\n";
    case "hr":
      return "\n\n---\n\n";
    case "a": {
      const text = inline(children()).trim();
      const target = href(node, context);
      return target && text ? `[${text}](${target})` : text;
    }
    case "strong":
    case "b":
      return wrap("**", children());
    case "em":
    case "i":
      return wrap("*", children());
    case "code":
      return context.pre ? children() : wrap("`", children());
    case "pre": {
      const code = textOf(node).replace(/^\n/u, "").replace(/\s+$/u, "");
      const language = /(?:language|lang)-([\w+#-]+)/u.exec(
        `${node.attrs["class"] ?? ""} ${node.children.find((c): c is El => typeof c !== "string" && c.tag === "code")?.attrs["class"] ?? ""}`,
      )?.[1];
      return code ? `\n\n\`\`\`${language ?? ""}\n${code}\n\`\`\`\n\n` : "";
    }
    case "blockquote":
      return `\n\n${quote(children())}\n\n`;
    case "ul":
    case "ol":
      return list(node, context);
    case "li":
      return children();
    case "table":
      return table(node, context);
    case "img": {
      const alt = inline(node.attrs["alt"] ?? "").trim();
      return alt ? `[image: ${alt}]` : "";
    }
    case "dt":
      return `\n\n**${inline(children()).trim()}**\n`;
    case "dd":
      return `\n${children().trim()}\n`;
    default:
      return BLOCK.test(tag) ? `\n\n${children()}\n\n` : children();
  }
}

const clean = (markdown: string): string =>
  markdown
    .replaceAll("\r", "")
    .replace(/[ \t]+$/gmu, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();

export function htmlToMarkdown(html: string, baseUrl?: string): Article {
  const root = parse(html);
  let body: El | undefined;
  let title = "";
  let og = "";
  walk(root, (el) => {
    if (el.tag === "title" && !title) title = inline(textOf(el)).trim();
    else if (el.tag === "meta" && el.attrs["property"] === "og:title")
      og = (el.attrs["content"] ?? "").trim();
    else if (el.tag === "body" && !body) body = el;
  });
  const scope = body ?? root;
  prune(scope);
  const content = mainContent(scope);
  let context: Context;
  try {
    context = { base: baseUrl ? new URL(baseUrl) : undefined, pre: false };
  } catch {
    context = { base: undefined, pre: false };
  }
  let markdown = clean(render(content, context));
  const firstHeading = /^# (.+)$/mu.exec(markdown)?.[1];
  const pageTitle = og || title || firstHeading || "";
  if (pageTitle && !markdown.startsWith(`# ${pageTitle}`) && !/^#{1,2} /u.test(markdown))
    markdown = `# ${pageTitle}\n\n${markdown}`;
  return { title: pageTitle, markdown: markdown.trim() };
}

/** The same-page Markdown address a page advertises with `<link rel="alternate" type="text/markdown">`. */
export function markdownAlternate(html: string, base: string): string | undefined {
  let found: string | undefined;
  walk(parse(html), (el) => {
    if (found || el.tag !== "link") return;
    const { rel = "", type = "", href: link = "" } = el.attrs;
    if (!rel.toLowerCase().split(/\s+/u).includes("alternate")) return;
    if (type.trim().toLowerCase() !== "text/markdown" || link === "") return;
    try {
      const target = new URL(decode(link), base);
      if (["http:", "https:"].includes(target.protocol)) found = target.href;
    } catch {
      // An unparsable address is no alternate.
    }
  });
  return found;
}
