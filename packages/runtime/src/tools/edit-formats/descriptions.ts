import type { EditFormat } from "./index.ts";

const COMMON =
  "Edit an authorized text file after user approval. Pass the file's `expectedRevision` from your last read and the change in `replacement`. ";

const BY_FORMAT: Readonly<Record<Exclude<EditFormat, "whole">, string>> = {
  patch:
    "`replacement` is a unified diff of hunks: each starts with `@@ -start,count +start,count @@`, then lines prefixed ' ' (context), '-' (remove) or '+' (add). Give 2-3 context lines so each hunk matches exactly one place; a hunk that does not match is refused.",
  hashline:
    "A whole-file read shows each line as `NUMBER#HASH|text` (byte-range reads do not). `replacement` is a list of edits using those anchors, each a header line then `+text` lines: `replace 12#abc` or `replace 12#abc..15#def` (replaces the line or range with the + lines), `delete 12#abc[..15#def]`, `after 12#abc`, `before 12#abc`, `append`, `prepend`. Never include the `NUMBER#HASH|` prefix in + lines. An edit whose anchor no longer matches the file is refused; read again.",
  replace:
    "`replacement` is one or more blocks `<<<<<<< SEARCH`, the exact existing text, `=======`, the new text, `>>>>>>> REPLACE`. Each search text must occur exactly once in the file; include enough surrounding lines to make it unique.",
};

/** What the model is told the edit tool takes; the default description already covers a whole-file `replacement`. */
export const editToolDescription = (format: EditFormat): string | undefined =>
  format === "whole" ? undefined : COMMON + BY_FORMAT[format];
