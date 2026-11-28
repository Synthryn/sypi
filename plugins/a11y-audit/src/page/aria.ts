import type { Check, Hit, PageDocument } from "./types.ts";

declare const document: PageDocument;

/** ARIA misuse: unknown roles and attributes, missing required attributes, dangling references, hidden focus. */
export const ARIA_RULES: Record<string, Check> = {
  "aria-valid-role": (h) => {
    const roles = new Set(
      "alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img insertion link list listbox listitem log main marquee math meter menu menubar menuitem menuitemcheckbox menuitemradio navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status strong subscript superscript switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem".split(
        " ",
      ),
    );
    const out: Hit[] = [];
    for (const el of h.all) {
      const given = (el.getAttribute("role") ?? "").trim().toLowerCase();
      if (given === "") continue;
      const first = given.split(/\s+/u)[0] ?? "";
      if (!roles.has(first) && !first.startsWith("doc-"))
        out.push({ el, detail: `role="${first.slice(0, 40)}"` });
    }
    return out;
  },
  "aria-valid-attr": (h) => {
    const known = new Set(
      "activedescendant atomic autocomplete braillelabel brailleroledescription busy checked colcount colindex colindextext colspan controls current describedby description details disabled dropeffect errormessage expanded flowto grabbed haspopup hidden invalid keyshortcuts label labelledby level live modal multiline multiselectable orientation owns placeholder posinset pressed readonly relevant required roledescription rowcount rowindex rowindextext rowspan selected setsize sort valuemax valuemin valuenow valuetext".split(
        " ",
      ),
    );
    const out: Hit[] = [];
    for (const el of h.all) {
      const bad = el
        .getAttributeNames()
        .filter((name) => name.startsWith("aria-") && !known.has(name.slice(5)));
      if (bad.length > 0) out.push({ el, detail: bad.slice(0, 3).join(", ").slice(0, 120) });
    }
    return out;
  },
  "aria-required-attr": (h) => {
    const REQUIRED: Record<string, string> = {
      checkbox: "aria-checked",
      switch: "aria-checked",
      radio: "aria-checked",
      menuitemcheckbox: "aria-checked",
      menuitemradio: "aria-checked",
      slider: "aria-valuenow",
      scrollbar: "aria-valuenow",
      combobox: "aria-expanded",
    };
    const out: Hit[] = [];
    for (const el of h.find("[role]")) {
      const needed = REQUIRED[h.role(el)];
      // A native control carries its own state.
      if (needed === undefined || /^(input|select)$/u.test(el.localName)) continue;
      if (!el.hasAttribute(needed)) out.push({ el, detail: `role ${h.role(el)} needs ${needed}` });
    }
    return out;
  },
  "aria-reference": (h) => {
    const out: Hit[] = [];
    const names = [
      "aria-labelledby",
      "aria-describedby",
      "aria-controls",
      "aria-owns",
      "aria-activedescendant",
      "aria-details",
      "aria-errormessage",
      "aria-flowto",
    ];
    for (const el of h.all) {
      for (const name of names) {
        const value = el.getAttribute(name);
        if (value === null || value.trim() === "") continue;
        // A collapsed widget may point at a popup that is not in the page yet.
        if (name === "aria-controls" && el.getAttribute("aria-expanded") === "false") continue;
        const missing = value
          .trim()
          .split(/\s+/u)
          .filter((id) => document.getElementById(id) === null);
        if (missing.length > 0)
          out.push({ el, detail: `${name} names ${missing[0]?.slice(0, 60)}, not in the page` });
      }
    }
    return out;
  },
  "aria-hidden-focus": (h) => {
    const out: Hit[] = [];
    const hidden = Array.from(document.querySelectorAll('[aria-hidden="true"]')).filter(
      (el) => !el.parentElement?.closest('[aria-hidden="true"]'),
    );
    for (const el of hidden) {
      if (!h.rendered(el)) continue;
      const focusable = [el, ...Array.from(el.querySelectorAll("*"))].find((node) =>
        h.tabbable(node),
      );
      if (focusable) out.push({ el, detail: `${focusable.localName} inside can still be focused` });
    }
    return out;
  },
  "tabindex-positive": (h) =>
    h
      .find("[tabindex]")
      .filter((el) => Number.parseInt(el.getAttribute("tabindex") ?? "0", 10) > 0)
      .map((el) => ({ el, detail: `tabindex="${el.getAttribute("tabindex")}"` })),
  "focusable-name": (h) => {
    const out: Hit[] = [];
    const native = "a[href], area[href], button, input, select, textarea, summary, iframe";
    for (const el of h.find("[tabindex]")) {
      if (!h.tabbable(el) || el.matches(native)) continue;
      const role = h.role(el);
      if (role === "button" || role === "link") continue;
      const named =
        role === "" || role === "generic"
          ? h.text(el) !== "" || h.name(el) !== ""
          : h.name(el) !== "";
      if (!named) out.push({ el });
    }
    return out;
  },
  "click-handler-semantics": (h) =>
    h
      .find("[onclick]")
      .filter(
        (el) =>
          !el.matches("a[href], area[href], button, input, select, textarea, summary, label") &&
          h.role(el) === "" &&
          !el.hasAttribute("tabindex"),
      )
      .map((el) => ({ el })),
};
