import type {
  Helpers,
  PageControl,
  PageDocument,
  PageElement,
  PageNode,
  PageOptions,
} from "./types.ts";

declare const document: PageDocument;

// Everything in the page folder runs inside the page: no imports, no outer names. The functions are
// sent as source text (see script.ts), so each one is a declaration listed there.

export function clean(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/gu, " ").trim();
}
export function attr(el: PageElement, attribute: string): string | null {
  return el.getAttribute(attribute);
}
export function rendered(el: PageElement): boolean {
  return el.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true });
}
export function exposed(el: PageElement): boolean {
  return rendered(el) && el.closest('[aria-hidden="true"], [inert]') === null;
}

export function inputRole(input: PageControl): string {
  switch (input.type) {
    case "hidden":
      return "";
    case "button":
    case "image":
    case "reset":
    case "submit":
      return "button";
    case "checkbox":
      return "checkbox";
    case "radio":
      return "radio";
    case "number":
      return "spinbutton";
    case "range":
      return "slider";
    case "search":
      return "searchbox";
    default:
      return input.hasAttribute("list") ? "combobox" : "textbox";
  }
}

export function implicitRole(el: PageElement): string {
  const tag = el.localName;
  if (/^h[1-6]$/u.test(tag)) return "heading";
  if (/^(header|footer)$/u.test(tag) && el.closest("article, aside, main, nav, section")) return "";
  const names: Record<string, string> = {
    article: "article",
    aside: "complementary",
    button: "button",
    dialog: "dialog",
    fieldset: "group",
    figure: "figure",
    footer: "contentinfo",
    form: "form",
    header: "banner",
    hr: "separator",
    li: "listitem",
    main: "main",
    nav: "navigation",
    ol: "list",
    option: "option",
    progress: "progressbar",
    section: "region",
    summary: "button",
    table: "table",
    td: "cell",
    textarea: "textbox",
    th: "columnheader",
    tr: "row",
    ul: "list",
  };
  return names[tag] ?? "";
}

export function role(el: PageElement): string {
  const explicit = clean(attr(el, "role")).toLowerCase().split(" ")[0] ?? "";
  if (explicit !== "") return explicit;
  const tag = el.localName;
  if (tag === "a" || tag === "area") return el.hasAttribute("href") ? "link" : "";
  if (tag === "img") return attr(el, "alt") === "" ? "presentation" : "img";
  if (tag === "input") return inputRole(el as PageControl);
  if (tag === "select") {
    const select = el as PageControl;
    return select.multiple || select.size > 1 ? "listbox" : "combobox";
  }
  return implicitRole(el);
}

export function buttonText(el: PageControl): string {
  return clean(el.value) || (el.type === "submit" ? "Submit" : el.type === "reset" ? "Reset" : "");
}
export function svgTitle(el: PageElement): string {
  return clean(el.querySelector(":scope > title")?.textContent);
}

/** Text a node contributes to a name: its text, or its own label, alt or value. */
export function content(node: PageNode, depth: number): string {
  if (node.nodeType === 3) return node.nodeValue ?? "";
  if (node.nodeType !== 1 || depth > 12) return "";
  const el = node as PageElement;
  if (depth > 0 && !rendered(el)) return "";
  const label = clean(attr(el, "aria-label"));
  if (depth > 0 && label !== "") return ` ${label} `;
  if (el.localName === "img") return ` ${clean(attr(el, "alt"))} `;
  if (el.localName === "svg") return ` ${svgTitle(el)} `;
  if (el.localName === "input")
    return /^(button|submit|reset)$/u.test((el as PageControl).type)
      ? ` ${buttonText(el as PageControl)} `
      : "";
  return Array.from(el.childNodes, (child) => content(child, depth + 1)).join(" ");
}

export function referenced(el: PageElement, attribute: string): PageElement[] {
  return clean(attr(el, attribute))
    .split(" ")
    .map((id) => document.getElementById(id))
    .filter((node): node is PageElement => node !== null);
}

/** The accessible name, simplified from the naming rules; empty when there is none. */
export function accessibleName(el: PageElement): string {
  const labelled = clean(
    referenced(el, "aria-labelledby")
      .map((node) => content(node, 0))
      .join(" "),
  );
  if (labelled !== "") return labelled;
  const label = clean(attr(el, "aria-label"));
  if (label !== "") return label;
  const tag = el.localName;
  if (tag === "img" || tag === "area") {
    const alt = clean(attr(el, "alt"));
    if (alt !== "") return alt;
  } else if (tag === "svg") {
    const title = svgTitle(el);
    if (title !== "") return title;
  } else if (tag === "input") {
    const input = el as PageControl;
    if (input.type === "image" && clean(input.alt) !== "") return clean(input.alt);
    if (/^(button|submit|reset)$/u.test(input.type) && buttonText(input) !== "")
      return buttonText(input);
  }
  if ("labels" in el) {
    const labels = Array.from((el as PageControl).labels ?? []);
    const text = clean(labels.map((item) => content(item, 0)).join(" "));
    if (text !== "") return text;
  }
  const part =
    tag === "fieldset"
      ? el.querySelector(":scope > legend")
      : tag === "table"
        ? el.querySelector(":scope > caption")
        : tag === "figure"
          ? el.querySelector(":scope > figcaption")
          : null;
  if (part !== null && clean(part.textContent) !== "") return clean(part.textContent);
  const fromContent =
    " button link heading tab menuitem menuitemcheckbox menuitemradio option checkbox radio switch cell columnheader rowheader row treeitem tooltip ";
  if (fromContent.includes(` ${role(el)} `) || tag === "label") {
    const text = clean(content(el, 0));
    if (text !== "") return text;
  }
  return clean(attr(el, "title"));
}

export function tabbable(el: PageElement): boolean {
  const focusable =
    'a[href], area[href], button, input:not([type="hidden"]), select, textarea, summary, iframe, [tabindex], [contenteditable=""], [contenteditable="true"], audio[controls], video[controls]';
  return (
    el.matches(focusable) &&
    !el.matches(":disabled") &&
    (el as PageElement).tabIndex >= 0 &&
    rendered(el) &&
    el.closest("[inert]") === null
  );
}

export function makeHelpers(options: PageOptions): Helpers {
  return {
    options,
    all: Array.from(document.querySelectorAll("*")).slice(0, 20000),
    find: (selector) => Array.from(document.querySelectorAll(selector)).filter(exposed),
    rendered,
    exposed,
    role,
    name: accessibleName,
    tabbable,
    text: (el) => clean(el.textContent),
  };
}
