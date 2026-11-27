/** The part of the page's DOM this file reads; it runs in the page, so the Node-hosted build declares it here. */
interface PageNode {
  readonly nodeType: number;
  readonly textContent: string | null;
  readonly childNodes: ArrayLike<PageNode>;
}
interface PageElement extends PageNode {
  readonly tagName: string;
  readonly hidden: boolean;
  readonly href: string;
  readonly children: ArrayLike<PageElement>;
  getAttribute(name: string): string | null;
}
declare const document: { readonly title: string; readonly body: PageElement };
declare const location: { readonly href: string };
declare function getComputedStyle(element: PageElement): { readonly display: string };

/** Runs inside the page: the readable text as Markdown plus up to 50 links. Must stay self-contained. */
export function extractPage(limit: number): string {
  const skipped = ["script", "style", "noscript", "template", "svg", "head", "iframe"];
  const links: { text: string; url: string }[] = [];
  const seen = new Set<string>();
  const children = (node: PageNode, depth: number): string =>
    Array.from(node.childNodes, (child) => render(child, depth)).join("");
  const render = (node: PageNode, depth: number): string => {
    if (node.nodeType === 3) return (node.textContent ?? "").replace(/\s+/gu, " ");
    if (node.nodeType !== 1) return "";
    const element = node as PageElement;
    const tag = element.tagName.toLowerCase();
    if (
      skipped.includes(tag) ||
      element.hidden ||
      element.getAttribute("aria-hidden") === "true" ||
      getComputedStyle(element).display === "none"
    )
      return "";
    const inner = () => children(element, depth).trim();
    if (/^h[1-6]$/u.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${inner()}\n\n`;
    switch (tag) {
      case "br":
        return "\n";
      case "p":
      case "section":
      case "article":
      case "main":
      case "header":
      case "footer":
      case "nav":
      case "aside":
      case "table":
      case "figure":
        return `\n\n${children(element, depth)}\n\n`;
      case "div":
      case "tr":
        return `\n${children(element, depth)}\n`;
      case "ul":
      case "ol":
        return `\n${Array.from(element.children, (item, index) => {
          const marker = tag === "ol" ? `${index + 1}.` : "-";
          return `${"  ".repeat(depth)}${marker} ${children(item, depth + 1).trim()}`;
        }).join("\n")}\n`;
      case "li":
        return `\n- ${inner()}`;
      case "td":
      case "th":
        return `${inner()} | `;
      case "strong":
      case "b":
        return `**${inner()}**`;
      case "em":
      case "i":
        return `*${inner()}*`;
      case "code":
        return `\`${element.textContent ?? ""}\``;
      case "pre":
        return `\n\n\`\`\`\n${element.textContent ?? ""}\n\`\`\`\n\n`;
      case "blockquote":
        return `\n\n${inner()
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n")}\n\n`;
      case "img":
        return element.getAttribute("alt") ?? "";
      case "a": {
        const text = inner();
        const url = element.href;
        if (!/^https?:/u.test(url) || text === "") return text;
        if (!seen.has(url) && links.length < 50) {
          seen.add(url);
          links.push({ text: text.slice(0, 100), url: url.slice(0, 512) });
        }
        return `[${text}](${url})`;
      }
      default:
        return children(element, depth);
    }
  };
  const full = render(document.body, 0)
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  return JSON.stringify({
    title: document.title,
    url: location.href,
    text: full.slice(0, limit),
    truncated: full.length > limit,
    links,
  });
}
