/** What these in-page functions read of the DOM; they run in the page, so the Node-hosted build declares it here. */
interface El {
  readonly tagName: string;
  readonly innerText: string;
  readonly isContentEditable: boolean;
  readonly options?: ArrayLike<{ value: string; text: string; disabled: boolean }>;
  readonly control?: El | null;
  readonly type?: string;
  readonly readOnly?: boolean;
  disabled?: boolean;
  value?: string;
  getAttribute(name: string): string | null;
  getBoundingClientRect(): { x: number; y: number; width: number; height: number };
  scrollIntoView(options: { block: string; inline: string }): void;
  focus(): void;
  select?(): void;
  dispatchEvent(event: unknown): boolean;
}
interface Spec {
  selector?: string;
  text?: string;
}
type Find = (spec: Spec) => { el?: El; count: number; error?: string };
declare const document: {
  readonly body: { readonly innerText: string };
  querySelectorAll(selector: string): ArrayLike<El>;
  getSelection(): { selectAllChildren(node: El): void } | null;
};
declare const window: {
  readonly scrollY: number;
  scrollBy(x: number, y: number): void;
  scrollTo(x: number, y: number): void;
};
declare function getComputedStyle(element: El): {
  readonly display: string;
  readonly visibility: string;
};
declare const Event: new (type: string, init: { bubbles: boolean }) => unknown;

/** Runs in the page: the first visible element for a CSS selector or its visible text. Must stay self-contained. */
export function find(spec: Spec): { el?: El; count: number; error?: string } {
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- runs in the page, so it must be self-contained
  const norm = (value: string) => value.replace(/\s+/gu, " ").trim().toLowerCase();
  const visible = (element: El) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return (
      box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none"
    );
  };
  let found: El[];
  if (spec.selector !== undefined) {
    try {
      found = Array.from(document.querySelectorAll(spec.selector)).filter(visible);
    } catch {
      return { count: 0, error: "Invalid selector" };
    }
  } else {
    const needle = norm(spec.text ?? "");
    const all = Array.from(
      document.querySelectorAll(
        "a,button,input,select,textarea,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[onclick]",
      ),
    ).filter(visible);
    const name = (element: El) =>
      norm(
        element.innerText ||
          element.value ||
          element.getAttribute("aria-label") ||
          element.getAttribute("placeholder") ||
          element.getAttribute("title") ||
          "",
      );
    const exact = all.filter((element) => name(element) === needle);
    found = exact.length > 0 ? exact : all.filter((element) => name(element).includes(needle));
  }
  const first = found[0];
  if (!first) return { count: 0, error: "No visible element matches" };
  // A matched label stands for the control it names.
  return {
    el: first.tagName.toLowerCase() === "label" && first.control ? first.control : first,
    count: found.length,
  };
}

/** Runs in the page: scrolls the target into view and returns where to click. */
export function locateClick(findElement: Find, spec: Spec): string {
  const { el, count, error } = findElement(spec);
  if (!el) return JSON.stringify({ error });
  if (el.disabled) return JSON.stringify({ error: "The element is disabled" });
  el.scrollIntoView({ block: "center", inline: "center" });
  const box = el.getBoundingClientRect();
  return JSON.stringify({
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
    count,
    what: `<${el.tagName.toLowerCase()}> ${(el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("name") || "").slice(0, 60)}`.trimEnd(),
  });
}

/** Runs in the page: focuses a text field and selects its content so the typed text replaces it. */
export function focusField(findElement: Find, spec: Spec): string {
  const { el, count, error } = findElement(spec);
  if (!el) return JSON.stringify({ error });
  const tag = el.tagName.toLowerCase();
  const kind = (el.type ?? "").toLowerCase();
  const typed = ["text", "search", "email", "url", "tel", "password", "number", "date", ""];
  const editable =
    el.isContentEditable || tag === "textarea" || (tag === "input" && typed.includes(kind));
  if (!editable || el.disabled || el.readOnly)
    return JSON.stringify({ error: "The element is not an editable text field" });
  el.scrollIntoView({ block: "center", inline: "center" });
  el.focus();
  if (el.select) el.select();
  else document.getSelection()?.selectAllChildren(el);
  return JSON.stringify({
    count,
    what: `<${tag}${kind ? ` type=${kind}` : ""}> ${(el.getAttribute("aria-label") || el.getAttribute("name") || el.getAttribute("placeholder") || "").slice(0, 60)}`.trimEnd(),
  });
}

/** Runs in the page: picks the option of a <select> by value or visible label. */
export function pickOption(
  findElement: Find,
  spec: Spec & { value?: string; label?: string },
): string {
  const { el, error } = findElement(spec);
  if (!el) return JSON.stringify({ error });
  if (el.tagName.toLowerCase() !== "select" || !el.options)
    return JSON.stringify({ error: "The element is not a <select>" });
  const wanted = (spec.value ?? spec.label ?? "").trim();
  const options = Array.from(el.options);
  const option = options.find(
    (item) =>
      !item.disabled &&
      (spec.value !== undefined ? item.value === wanted : item.text.trim() === wanted),
  );
  if (!option) return JSON.stringify({ error: "No enabled option matches" });
  el.value = option.value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return JSON.stringify({
    what: `<select> ${(el.getAttribute("name") || el.getAttribute("aria-label") || "").slice(0, 60)}`.trimEnd(),
    chosen: option.text.trim().slice(0, 100),
  });
}

/** Runs in the page: scrolls and reports the position. */
export function scrollPage(
  findElement: Find,
  spec: { selector?: string; text?: string; to?: string; pixels?: number },
): string {
  if (spec.selector !== undefined || spec.text !== undefined) {
    const { el, error } = findElement(spec);
    if (!el) return JSON.stringify({ error });
    el.scrollIntoView({ block: "center", inline: "center" });
  } else if (spec.to === "top") window.scrollTo(0, 0);
  else if (spec.to === "bottom") window.scrollTo(0, 1e9);
  else window.scrollBy(0, spec.pixels ?? 0);
  return JSON.stringify({ y: Math.round(window.scrollY) });
}

/** Runs in the page: resolves true once the target or text shows, false at the timeout. */
export function waitFor(findElement: Find, spec: Spec, timeoutMs: number): Promise<boolean> {
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- runs in the page, so it must be self-contained
  const norm = (value: string) => value.replace(/\s+/gu, " ").trim().toLowerCase();
  const started = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      const ready =
        spec.selector !== undefined
          ? findElement(spec).el !== undefined
          : norm(document.body.innerText).includes(norm(spec.text ?? ""));
      if (ready) resolve(true);
      else if (Date.now() - started >= timeoutMs) resolve(false);
      else setTimeout(check, 100);
    };
    check();
  });
}

/** `(fn)(find, args...)` as an expression for Runtime.evaluate. */
export const call = (fn: (...args: never[]) => unknown, ...args: unknown[]): string =>
  `(${fn.toString()})(${find.toString()},${args.map((arg) => JSON.stringify(arg)).join(",")})`;
