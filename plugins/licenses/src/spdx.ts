/** SPDX identifiers the plugin recognizes; anything else stays an unknown license until a person allows it. */
const IDS =
  `0BSD AAL AFL-3.0 AGPL-1.0-only AGPL-3.0-only AGPL-3.0-or-later APSL-2.0 Apache-1.1 Apache-2.0 Artistic-1.0 Artistic-2.0
BSD-1-Clause BSD-2-Clause BSD-2-Clause-Patent BSD-3-Clause BSD-3-Clause-Clear BSD-4-Clause BSL-1.0 BlueOak-1.0.0 CC-BY-3.0 CC-BY-4.0
CC-BY-NC-4.0 CC-BY-ND-4.0 CC-BY-SA-3.0 CC-BY-SA-4.0 CC0-1.0 CDDL-1.0 CDDL-1.1 CPL-1.0 ECL-2.0 EPL-1.0 EPL-2.0 EUPL-1.1 EUPL-1.2
FSFAP FTL GFDL-1.3-only GFDL-1.3-or-later GPL-1.0-only GPL-2.0-only GPL-2.0-or-later GPL-3.0-only GPL-3.0-or-later HPND
ICU IJG Info-ZIP ISC LGPL-2.0-only LGPL-2.0-or-later LGPL-2.1-only LGPL-2.1-or-later LGPL-3.0-only LGPL-3.0-or-later LPPL-1.3c
MIT MIT-0 MPL-1.0 MPL-1.1 MPL-2.0 MS-PL MS-RL MulanPSL-2.0 NCSA OFL-1.1 OSL-3.0 OpenSSL PostgreSQL PSF-2.0 Python-2.0
Ruby SSPL-1.0 Unicode-3.0 Unicode-DFS-2016 Unlicense UPL-1.0 Vim W3C WTFPL X11 Zlib ZPL-2.1`.split(
    /\s+/u,
  );
const CANON = new Map(IDS.map((id) => [id.toLowerCase(), id]));

/** Names people and package metadata use for a license, in lower case. */
const ALIASES: Readonly<Record<string, string>> = {
  "mit license": "MIT",
  "the mit license": "MIT",
  "mit/x11": "MIT",
  expat: "MIT",
  "apache 2.0": "Apache-2.0",
  "apache-2": "Apache-2.0",
  "apache 2": "Apache-2.0",
  "apache license 2.0": "Apache-2.0",
  "apache license, version 2.0": "Apache-2.0",
  "apache license version 2.0": "Apache-2.0",
  "apache software license": "Apache-2.0",
  "apache license": "Apache-2.0",
  "isc license": "ISC",
  "isc license (iscl)": "ISC",
  "bsd 2-clause": "BSD-2-Clause",
  "bsd-2": "BSD-2-Clause",
  "simplified bsd": "BSD-2-Clause",
  "freebsd license": "BSD-2-Clause",
  "bsd 3-clause": "BSD-3-Clause",
  "bsd-3": "BSD-3-Clause",
  "new bsd": "BSD-3-Clause",
  "modified bsd": "BSD-3-Clause",
  "bsd 3-clause license": "BSD-3-Clause",
  "bsd-3-clause license": "BSD-3-Clause",
  "mozilla public license 2.0 (mpl 2.0)": "MPL-2.0",
  "mozilla public license 2.0": "MPL-2.0",
  "mpl 2.0": "MPL-2.0",
  "gnu general public license v3 (gplv3)": "GPL-3.0-only",
  "gnu general public license v3 or later (gplv3+)": "GPL-3.0-or-later",
  "gnu general public license v2 (gplv2)": "GPL-2.0-only",
  "gnu general public license v2 or later (gplv2+)": "GPL-2.0-or-later",
  "gnu general public license (gpl)": "GPL-3.0-only",
  "gnu lesser general public license v3 (lgplv3)": "LGPL-3.0-only",
  "gnu lesser general public license v3 or later (lgplv3+)": "LGPL-3.0-or-later",
  "gnu lesser general public license v2 or later (lgplv2+)": "LGPL-2.1-or-later",
  "gnu library or lesser general public license (lgpl)": "LGPL-3.0-only",
  "gnu affero general public license v3": "AGPL-3.0-only",
  "gnu affero general public license v3 or later (agplv3+)": "AGPL-3.0-or-later",
  "python software foundation license": "PSF-2.0",
  "the unlicense (unlicense)": "Unlicense",
  "cc0 1.0 universal (cc0 1.0) public domain dedication": "CC0-1.0",
  "eclipse public license 2.0 (epl-2.0)": "EPL-2.0",
  "eclipse public license 1.0 (epl-1.0)": "EPL-1.0",
  "zlib/libpng license": "Zlib",
  "boost software license 1.0 (bsl-1.0)": "BSL-1.0",
};

/** A parsed SPDX expression: ids joined by AND or OR; `WITH` exceptions stay on their id. */
export type Expr =
  | { readonly op: "id"; readonly id: string; readonly known: boolean }
  | { readonly op: "and" | "or"; readonly items: readonly Expr[] };

export interface Normalized {
  /** The expression in canonical SPDX form, or the original text when nothing was recognized. */
  readonly expression: string;
  readonly tree: Expr | undefined;
  /** Every license id the expression names. */
  readonly ids: readonly string[];
}

/** The canonical id of a name, or undefined: case, deprecated GPL spellings and `+` are handled. */
export function canonicalId(name: string): string | undefined {
  const trimmed = name.trim();
  const direct = CANON.get(trimmed.toLowerCase());
  if (direct) return direct;
  const alias = ALIASES[trimmed.toLowerCase()];
  if (alias) return alias;
  const gnu = /^(a?gpl|lgpl|gfdl)-(\d(?:\.\d)?)(\+|-only|-or-later)?$/iu.exec(trimmed);
  if (gnu?.[1] && gnu[2]) {
    const suffix = gnu[3] === "+" || gnu[3]?.toLowerCase() === "-or-later" ? "-or-later" : "-only";
    const version = gnu[2].includes(".") ? gnu[2] : `${gnu[2]}.0`;
    return CANON.get(`${gnu[1].toLowerCase()}-${version}${suffix}`);
  }
  const bsd = /^bsd-?(\d)(-clause)?$/iu.exec(trimmed);
  if (bsd?.[1]) return CANON.get(`bsd-${bsd[1]}-clause`);
  return undefined;
}

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

function tokens(text: string): string[] {
  return text
    .replaceAll("(", " ( ")
    .replaceAll(")", " ) ")
    .split(/\s+/u)
    .filter((token) => token !== "");
}

/** Recursive descent over `a OR b AND (c WITH x)`; undefined when the text is not an expression. */
function parse(list: readonly string[]): Expr | undefined {
  let at = 0;
  const term = (): Expr | undefined => {
    const token = list[at];
    if (token === undefined) return undefined;
    if (token === "(") {
      at++;
      const inner = or();
      if (!inner || list[at] !== ")") return undefined;
      at++;
      return inner;
    }
    if (token === ")" || /^(and|or|with)$/iu.test(token)) return undefined;
    at++;
    let id = canonicalId(token) ?? token;
    if (/^with$/iu.test(list[at] ?? "")) {
      const exception = list[at + 1];
      if (exception === undefined || exception === "(" || exception === ")") return undefined;
      id = `${id} WITH ${exception}`;
      at += 2;
    }
    return { op: "id", id, known: CANON.has(id.split(" ")[0]?.toLowerCase() ?? "") };
  };
  const chain = (op: "and" | "or", next: () => Expr | undefined): Expr | undefined => {
    const first = next();
    if (!first) return undefined;
    const items = [first];
    while ((list[at] ?? "").toLowerCase() === op) {
      at++;
      const more = next();
      if (!more) return undefined;
      items.push(more);
    }
    return items.length === 1 ? first : { op, items };
  };
  const and = () => chain("and", term);
  const or = (): Expr | undefined => chain("or", and);
  const tree = or();
  return tree && at === list.length ? tree : undefined;
}

export function render(tree: Expr, nested = false): string {
  if (tree.op === "id") return tree.id;
  const text = tree.items
    .map((item) => render(item, true))
    .join(tree.op === "and" ? " AND " : " OR ");
  return nested ? `(${text})` : text;
}

export function idsOf(tree: Expr): string[] {
  return tree.op === "id" ? [tree.id] : tree.items.flatMap(idsOf);
}

/** Turns a license field (an SPDX expression, a name, `MIT/Apache-2.0`) into SPDX. */
export function normalize(raw: string): Normalized {
  const text = raw.trim().replaceAll(/\s+/gu, " ");
  if (text === "") return { expression: "", tree: undefined, ids: [] };
  const whole = canonicalId(text);
  if (whole) {
    const tree: Expr = { op: "id", id: whole, known: true };
    return { expression: whole, tree, ids: [whole] };
  }
  const slash = !text.includes(" ") && text.includes("/") ? text.split("/").join(" OR ") : text;
  const tree = parse(tokens(slash));
  const hasOperator = tree?.op !== "id";
  // A lone unrecognized word is not an expression: keep the text so a person can allow it by name.
  if (tree && (hasOperator || tree.known))
    return { expression: render(tree), tree, ids: idsOf(tree) };
  const id = clip(text, 80);
  return { expression: id, tree: { op: "id", id, known: false }, ids: [id] };
}

/** Whether every id in the expression is a recognized SPDX id. */
export const isKnown = (tree: Expr | undefined): boolean =>
  tree !== undefined && (tree.op === "id" ? tree.known : tree.items.every(isKnown));

/** The license a text is, by its characteristic sentences; "" when it is none of those. */
export function detect(text: string): string {
  const t = text.toLowerCase().replaceAll(/\s+/gu, " ");
  const has = (...parts: string[]) => parts.every((part) => t.includes(part));
  const later = t.includes("any later version") || t.includes("or later");
  if (has("gnu affero general public license"))
    return later ? "AGPL-3.0-or-later" : "AGPL-3.0-only";
  if (has("gnu lesser general public license"))
    return `LGPL-${t.includes("version 2.1") ? "2.1" : "3.0"}-${later ? "or-later" : "only"}`;
  if (has("gnu general public license"))
    return `GPL-${t.includes("version 2") && !t.includes("version 3") ? "2.0" : "3.0"}-${later ? "or-later" : "only"}`;
  if (has("apache license") && has("version 2.0")) return "Apache-2.0";
  if (has("mozilla public license") && has("2.0")) return "MPL-2.0";
  if (has("eclipse public license")) return t.includes("version 2.0") ? "EPL-2.0" : "EPL-1.0";
  if (has("common development and distribution license")) return "CDDL-1.0";
  if (has("european union public licence")) return "EUPL-1.2";
  if (has("boost software license")) return "BSL-1.0";
  if (has("free and unencumbered software released into the public domain")) return "Unlicense";
  if (has("cc0 1.0 universal") || has("creative commons zero")) return "CC0-1.0";
  if (has("attribution-sharealike 4.0")) return "CC-BY-SA-4.0";
  if (has("creative commons attribution 4.0")) return "CC-BY-4.0";
  if (has("blue oak model license")) return "BlueOak-1.0.0";
  if (has("python software foundation license")) return "PSF-2.0";
  if (has("do what the fuck you want")) return "WTFPL";
  if (has("this software is provided 'as-is'", "altered source versions")) return "Zlib";
  if (has("redistribution and use in source and binary forms")) {
    if (has("all advertising materials")) return "BSD-4-Clause";
    return has("neither the name", "endorse") || has("the names of its contributors")
      ? "BSD-3-Clause"
      : "BSD-2-Clause";
  }
  if (has("permission to use, copy, modify, and/or distribute this software for any purpose"))
    return t.includes("provided that the above copyright notice") ? "ISC" : "0BSD";
  if (has("permission is hereby granted, free of charge, to any person obtaining a copy"))
    return t.includes("the above copyright notice and this permission notice") ? "MIT" : "MIT-0";
  if (has("mit license")) return "MIT";
  return "";
}

/** Up to three copyright lines of a license text, for the notices file. */
export function copyrightLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^(copyright\b|\(c\)|©)/iu.test(line))
    .slice(0, 3)
    .map((line) => clip(line, 160));
}
