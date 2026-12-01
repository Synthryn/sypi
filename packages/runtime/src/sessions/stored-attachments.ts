import { attachedContext } from "./user-context.ts";

/** An attachment as the journal kept it inside a user message. */
export type StoredAttachment =
  | {
      readonly kind: "file";
      readonly path: string;
      readonly from?: number;
      readonly to?: number;
      readonly truncated: boolean;
      readonly text: string;
    }
  | { readonly kind: "har"; readonly path: string; readonly entries: number }
  | {
      readonly kind: "image";
      readonly name: string;
      readonly mimeType: string;
      readonly bytes: number;
    };

const FILE =
  '<attachment path="([^"\\n]*)"(?: lines="(\\d+)-(\\d+)")?( truncated="true")?(?: kind="har" entries="(\\d+)")?>\\n([\\s\\S]*?)\\n</attachment>';
const IMAGE =
  '<attachment-image name="([^"\\n]*)" mime="(image/(?:png|jpeg|gif|webp))">([A-Za-z0-9+/]+={0,2})</attachment-image>';

const unquote = (value: string): string => value.replaceAll("&quot;", '"');

/**
 * The attachments of one stored user message, in order. Only the attached-context block counts, so
 * text a person typed that looks like an attachment is not one. Read-only: nothing is re-resolved.
 */
export function storedAttachments(stored: string): StoredAttachment[] {
  const found: StoredAttachment[] = [];
  for (const match of attachedContext(stored).matchAll(new RegExp(`${FILE}|${IMAGE}`, "gu"))) {
    const [, path, from, to, truncated, entries, text, name, mimeType, data] = match;
    if (path !== undefined && text !== undefined) {
      if (entries !== undefined)
        found.push({ kind: "har", path: unquote(path), entries: +entries });
      else
        found.push({
          kind: "file",
          path: unquote(path),
          ...(from === undefined ? {} : { from: +from, to: +(to ?? from) }),
          truncated: truncated !== undefined,
          // Attached bytes were kept from closing their block by escaping `</`.
          text: text.replaceAll("<\\/", "</"),
        });
    } else if (name !== undefined && mimeType !== undefined && data !== undefined) {
      const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
      found.push({
        kind: "image",
        name: unquote(name),
        mimeType,
        bytes: Math.floor((data.length * 3) / 4) - padding,
      });
    }
  }
  return found;
}
