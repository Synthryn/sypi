import type { Check, Hit, PageControl } from "./types.ts";

/** Rules about things that must have a name: pictures, controls, links, frames. */
export const NAME_RULES: Record<string, Check> = {
  "image-alt": (h) => {
    const out: Hit[] = [];
    for (const el of h.find(
      'img, input[type="image"], area[href], [role="img"], svg[role="img"]',
    )) {
      const role = h.role(el);
      if (role === "presentation" || role === "none") continue;
      if (el.localName === "img" && el.getAttribute("alt") !== null) continue;
      if (h.name(el) === "") out.push({ el });
    }
    return out;
  },
  "video-caption": (h) =>
    h
      .find("video")
      .filter(
        (el) =>
          !(el as PageControl).muted &&
          el.querySelector('track[kind="captions"], track[kind="subtitles"]') === null,
      )
      .map((el) => ({ el })),
  "frame-title": (h) =>
    h
      .find("iframe, frame")
      .filter((el) => h.name(el) === "")
      .map((el) => ({ el })),
  label: (h) =>
    h
      .find(
        'input:not([type="hidden"]):not([type="submit"]):not([type="reset"]):not([type="button"]):not([type="image"]), select, textarea',
      )
      .filter((el) => h.name(el) === "")
      .map((el) => ({
        el,
        detail: el.getAttribute("placeholder") ? "A placeholder is not a label" : "No label",
      })),
  "button-name": (h) =>
    h
      .find(
        'button, [role="button"], input[type="button"], input[type="submit"], input[type="reset"]',
      )
      .filter((el) => h.name(el) === "")
      .map((el) => ({ el })),
  "link-name": (h) =>
    h
      .find('a[href], [role="link"]')
      .filter((el) => h.name(el) === "")
      .map((el) => ({ el })),
};
