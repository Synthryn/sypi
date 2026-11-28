/** Splits CSV text (RFC 4180, as psql --csv writes it) into rows of cells. A cell equal to `nullMark` becomes null. */
export function parseCsv(text: string, nullMark: string): (string | null)[][] {
  const rows: (string | null)[][] = [];
  let row: (string | null)[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  const endCell = () => {
    row.push(!wasQuoted && cell === nullMark ? null : cell);
    cell = "";
    wasQuoted = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === "") {
      quoted = true;
      wasQuoted = true;
    } else if (c === ",") endCell();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endCell();
      rows.push(row);
      row = [];
    } else cell += c;
  }
  // A last line without a newline is a row too; an empty tail is not.
  if (cell !== "" || wasQuoted || row.length > 0) {
    endCell();
    rows.push(row);
  }
  return rows;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", "0": "\0", "\\": "\\", r: "\r" };

/** Splits `mysql --batch` output (tab separated, `\n` `\t` `\\` escaped, NULL written as NULL) into rows. */
export function parseTsv(text: string): (string | null)[][] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) =>
    line
      .split("\t")
      .map((cell) =>
        cell === "NULL"
          ? null
          : cell.replaceAll(/\\([nt0\\r])/gu, (_, key: string) => ESCAPES[key] ?? key),
      ),
  );
}
