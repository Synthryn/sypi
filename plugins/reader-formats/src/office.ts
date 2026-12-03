import { listArchive, NoEntry, readMember } from "./archive.ts";
import { Unsupported } from "./paths.ts";

/** One readable unit of a document: a page break section, a slide or a sheet. */
export interface Unit {
  readonly label: string;
  readonly text: string;
}

export type OfficeKind = "docx" | "xlsx" | "pptx";
export interface Document {
  readonly kind: OfficeKind;
  /** How many units the document has; `read` returns the ones asked for. */
  readonly count: number;
  readonly unit: "page" | "slide" | "sheet";
  read(index: number): Promise<Unit>;
}

/** The largest XML part read whole; a bigger one is cut (and its text with it). */
const PART_BYTES = 12 * 1024 * 1024;

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const codePoint = (value: number): string =>
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 0x10ffff &&
  !(value >= 0xd800 && value <= 0xdfff)
    ? String.fromCodePoint(value)
    : "";
export const decodeXml = (text: string): string =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/giu, (whole, hex, dec, name) =>
    hex ? codePoint(parseInt(hex, 16)) : dec ? codePoint(Number(dec)) : (ENTITIES[name] ?? whole),
  );

interface Tag {
  readonly name: string;
  readonly close: boolean;
  readonly selfClose: boolean;
  readonly attrs: string;
}
/** Walks the tags and text of an XML part in order; comments, CDATA wrappers and declarations are skipped. */
function* tokens(xml: string): Generator<Tag | string> {
  const pattern =
    /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([\w:.-]+)([^>]*?)(\/?)>|([^<]+)/gu;
  for (const m of xml.matchAll(pattern)) {
    if (m[1] !== undefined) yield m[1].replace(/[&<]/gu, (c) => (c === "&" ? "&amp;" : "&lt;"));
    else if (m[6] !== undefined) yield m[6];
    else if (m[3] !== undefined)
      yield { name: m[3], close: m[2] === "/", selfClose: m[5] === "/", attrs: m[4] ?? "" };
  }
}
const attr = (attrs: string, name: string): string | undefined => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "u").exec(attrs);
  const value = m?.[1] ?? m?.[2];
  return value === undefined ? undefined : decodeXml(value);
};

async function part(file: string, size: number, path: string): Promise<string> {
  const member = await readMember(file, size, path, PART_BYTES);
  return new TextDecoder("utf-8").decode(member.head);
}
async function optionalPart(file: string, size: number, path: string): Promise<string | undefined> {
  try {
    return await part(file, size, path);
  } catch (error) {
    if (error instanceof NoEntry) return undefined;
    throw error;
  }
}

/** Joins the cells of each table row with " | "; paragraphs in one cell are joined with a space. */
class Writer {
  readonly lines: string[] = [];
  private paragraph = "";
  private readonly rows: string[][][] = [];
  private cells(): string[][] | undefined {
    return this.rows.at(-1);
  }
  text(value: string): void {
    this.paragraph += value;
  }
  endParagraph(prefix = ""): void {
    const text = this.paragraph.replace(/[ \t]+$/u, "");
    this.paragraph = "";
    const cell = this.cells()?.at(-1);
    if (cell) {
      if (text !== "") cell.push(text);
    } else if (text !== "" || this.lines.at(-1) !== "")
      this.lines.push(text === "" ? "" : prefix + text);
  }
  startRow(): void {
    this.rows.push([]);
  }
  startCell(): void {
    this.cells()?.push([]);
  }
  endRow(): void {
    const row = this.rows.pop();
    if (!row) return;
    const line = row.map((cell) => cell.join(" ")).join(" | ");
    const outer = this.cells()?.at(-1);
    if (outer) outer.push(line);
    else if (line.replace(/[\s|]/gu, "") !== "") this.lines.push(line);
  }
}

/** Plain text of a `word/document.xml`, split into pages at page breaks the file records. */
export function wordPages(xml: string): string[] {
  const pages: Writer[] = [new Writer()];
  const current = () => pages[pages.length - 1] as Writer;
  const pageBreak = () => {
    current().endParagraph();
    if (current().lines.some((line) => line !== "")) pages.push(new Writer());
  };
  let inText = false;
  let fallback = 0;
  let heading = "";
  let bullet = false;
  for (const token of tokens(xml)) {
    if (typeof token === "string") {
      if (inText && fallback === 0) current().text(decodeXml(token));
      continue;
    }
    const { name, close, selfClose, attrs } = token;
    if (name === "mc:Fallback") fallback += close ? -1 : selfClose ? 0 : 1;
    if (fallback > 0) continue;
    if (close) {
      if (name === "w:t") inText = false;
      else if (name === "w:p") {
        current().endParagraph(heading || (bullet ? "- " : ""));
        heading = "";
        bullet = false;
      } else if (name === "w:tc") current().endParagraph();
      else if (name === "w:tr") current().endRow();
      continue;
    }
    if (name === "w:t") inText = !selfClose;
    else if (name === "w:tab") current().text("\t");
    else if (name === "w:br" || name === "w:cr") {
      if (attr(attrs, "w:type") === "page") pageBreak();
      else current().text("\n");
    } else if (name === "w:lastRenderedPageBreak") pageBreak();
    else if (name === "w:pStyle") {
      const level = /^Heading([1-6])$/u.exec(attr(attrs, "w:val") ?? "")?.[1];
      if (level) heading = `${"#".repeat(Number(level))} `;
      else if (attr(attrs, "w:val") === "Title") heading = "# ";
    } else if (name === "w:numPr") bullet = true;
    else if (name === "w:tr") current().startRow();
    else if (name === "w:tc") current().startCell();
  }
  current().endParagraph();
  return pages
    .map((page) =>
      page.lines
        .join("\n")
        .replace(/\n{3,}/gu, "\n\n")
        .trim(),
    )
    .filter((text, _index, all) => text !== "" || all.length === 1);
}

/** Plain text of a `ppt/slides/slideN.xml`: one line per paragraph, table rows joined with " | ". */
export function slideText(xml: string): string {
  const out = new Writer();
  let inText = false;
  let fallback = 0;
  for (const token of tokens(xml)) {
    if (typeof token === "string") {
      if (inText && fallback === 0) out.text(decodeXml(token));
      continue;
    }
    const { name, close, selfClose } = token;
    if (name === "mc:Fallback") fallback += close ? -1 : selfClose ? 0 : 1;
    if (fallback > 0) continue;
    if (close) {
      if (name === "a:t") inText = false;
      else if (name === "a:p") out.endParagraph();
      else if (name === "a:tc") out.endParagraph();
      else if (name === "a:tr") out.endRow();
    } else if (name === "a:t") inText = !selfClose;
    else if (name === "a:br") out.text("\n");
    else if (name === "a:tab") out.text("\t");
    else if (name === "a:tr") out.startRow();
    else if (name === "a:tc") out.startCell();
  }
  out.endParagraph();
  return out.lines
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/** Shared strings of a workbook, in index order; phonetic runs are not part of the text. */
export function sharedStrings(xml: string): string[] {
  const strings: string[] = [];
  let current: string | undefined;
  let inText = false;
  let phonetic = 0;
  for (const token of tokens(xml)) {
    if (typeof token === "string") {
      if (inText && current !== undefined && phonetic === 0) current += decodeXml(token);
      continue;
    }
    const { name, close, selfClose } = token;
    if (name === "rPh") phonetic += close ? -1 : selfClose ? 0 : 1;
    else if (name === "si") {
      if (close) {
        strings.push(current ?? "");
        current = undefined;
      } else if (selfClose) strings.push("");
      else current = "";
    } else if (name === "t") inText = !close && !selfClose;
  }
  return strings;
}

const columnIndex = (ref: string): number => {
  let index = 0;
  for (const char of /^[A-Za-z]+/u.exec(ref)?.[0] ?? "")
    index = index * 26 + (char.toUpperCase().charCodeAt(0) - 64);
  return index - 1;
};

/** Rows of a worksheet as tab-separated lines, stopping once `budget` characters are collected. */
export function sheetText(xml: string, strings: readonly string[], budget: number): string {
  const lines: string[] = [];
  let total = 0;
  const rowPattern = /<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/gu;
  for (const row of xml.matchAll(rowPattern)) {
    const cells: string[] = [];
    for (const cell of (row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gu)) {
      const attrs = cell[1] ?? "";
      const body = cell[2] ?? "";
      const type = attr(attrs, "t");
      const raw = /<v>([\s\S]*?)<\/v>/u.exec(body)?.[1];
      let value = "";
      if (type === "inlineStr")
        value = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gu)]
          .map((m) => decodeXml(m[1] ?? ""))
          .join("");
      else if (raw !== undefined) {
        const text = decodeXml(raw);
        value =
          type === "s"
            ? (strings[Number(text)] ?? "")
            : type === "b"
              ? text === "1"
                ? "TRUE"
                : "FALSE"
              : text;
      }
      if (value === "") continue;
      const at = columnIndex(attr(attrs, "r") ?? "");
      const column = at >= 0 ? at : cells.length;
      while (cells.length < column) cells.push("");
      cells[column] = value.replace(/[\t\r\n]+/gu, " ");
    }
    if (cells.length === 0) continue;
    const line = cells.join("\t");
    lines.push(line);
    total += line.length + 1;
    if (total > budget) break;
  }
  return lines.join("\n");
}

/** Resolves `Target` of relationship `id` in a `.rels` part, relative to `base`. */
function target(rels: string, id: string, base: string): string | undefined {
  for (const m of rels.matchAll(/<Relationship\b([^>]*?)\/?>/gu)) {
    const attrs = m[1] ?? "";
    if (attr(attrs, "Id") !== id) continue;
    const to = attr(attrs, "Target");
    if (to === undefined) return undefined;
    if (to.startsWith("/")) return to.slice(1);
    const parts = base.split("/").filter(Boolean);
    for (const piece of to.split("/")) {
      if (piece === "..") parts.pop();
      else if (piece !== ".") parts.push(piece);
    }
    return parts.join("/");
  }
  return undefined;
}

const natural = (a: string, b: string): number =>
  Number(/(\d+)\.xml$/u.exec(a)?.[1]) - Number(/(\d+)\.xml$/u.exec(b)?.[1]);

/** Opens a docx, xlsx or pptx for reading by unit; nothing is extracted to disk. */
export async function openDocument(file: string, size: number, budget: number): Promise<Document> {
  const listing = await listArchive(file, size, {});
  const paths = new Set(listing.entries.map((entry) => entry.path));
  const parts = (pattern: RegExp) => [...paths].filter((p) => pattern.test(p)).toSorted(natural);
  if (paths.has("word/document.xml")) {
    const pages = wordPages(await part(file, size, "word/document.xml"));
    return {
      kind: "docx",
      unit: "page",
      count: pages.length,
      read: async (i) => ({ label: `page ${i + 1}`, text: pages[i] ?? "" }),
    };
  }
  if (paths.has("xl/workbook.xml")) {
    const book = await part(file, size, "xl/workbook.xml");
    const rels = (await optionalPart(file, size, "xl/_rels/workbook.xml.rels")) ?? "";
    const sheets: { name: string; path: string }[] = [];
    for (const m of book.matchAll(/<sheet\b([^>]*?)\/?>/gu)) {
      const id = attr(m[1] ?? "", "r:id");
      const path = id === undefined ? undefined : target(rels, id, "xl/");
      if (path)
        sheets.push({ name: attr(m[1] ?? "", "name") ?? `sheet${sheets.length + 1}`, path });
    }
    let strings: string[] | undefined;
    return {
      kind: "xlsx",
      unit: "sheet",
      count: sheets.length,
      read: async (i) => {
        const sheet = sheets[i];
        if (!sheet) return { label: `sheet ${i + 1}`, text: "" };
        strings ??= sharedStrings((await optionalPart(file, size, "xl/sharedStrings.xml")) ?? "");
        const xml = await optionalPart(file, size, sheet.path);
        return {
          label: `sheet "${sheet.name}"`,
          text: xml === undefined ? "" : sheetText(xml, strings, budget),
        };
      },
    };
  }
  if (paths.has("ppt/presentation.xml")) {
    const deck = await part(file, size, "ppt/presentation.xml");
    const rels = (await optionalPart(file, size, "ppt/_rels/presentation.xml.rels")) ?? "";
    let slides = [...deck.matchAll(/<p:sldId\b([^>]*?)\/?>/gu)]
      .map((m) => {
        const id = attr(m[1] ?? "", "r:id");
        return id === undefined ? undefined : target(rels, id, "ppt/");
      })
      .filter((p): p is string => p !== undefined && paths.has(p));
    if (slides.length === 0) slides = parts(/^ppt\/slides\/slide\d+\.xml$/u);
    return {
      kind: "pptx",
      unit: "slide",
      count: slides.length,
      read: async (i) => {
        const slide = slides[i];
        return {
          label: `slide ${i + 1}`,
          text: slide ? slideText(await part(file, size, slide)) : "",
        };
      },
    };
  }
  throw new Unsupported("Not a Word, Excel or PowerPoint document (docx, xlsx or pptx)");
}
