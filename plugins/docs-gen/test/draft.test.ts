import { afterEach, expect, it } from "vitest";
import { draftApi } from "../src/api.ts";
import { configuration } from "../src/config.ts";
import { unified } from "../src/diff.ts";
import { cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

const after = (root: string, path: string, config: unknown = null) => {
  const { drafts } = draftApi(root, path, configuration(config));
  return drafts[0]?.after ?? "";
};

it("drafts TSDoc, with param tags and returns, from the signature", () => {
  const root = folder({
    "a.ts":
      "export async function loadUserById(id: string, retries = 3): Promise<User> {\n  return fetchUser(id);\n}\nexport interface UserStore {}\nexport const MAX_USERS = 5;\n",
  });
  expect(after(root, "a.ts")).toBe(
    [
      "/**",
      " * Loads user by id.",
      " *",
      " * @param id - The id.",
      " * @param retries - The retries.",
      " * @returns The result.",
      " */",
      "export async function loadUserById(id: string, retries = 3): Promise<User> {",
      "  return fetchUser(id);",
      "}",
      "/** User store interface. */",
      "export interface UserStore {}",
      "/** Max users. */",
      "export const MAX_USERS = 5;",
      "",
    ].join("\n"),
  );
});

it("the style setting picks JSDoc, with types in braces", () => {
  const root = folder({
    "a.ts": "export function size(items: string[], deep?: boolean): number {\n  return 1;\n}\n",
  });
  expect(after(root, "a.ts", { styles: { typescript: "jsdoc" } })).toContain(
    [
      " * @param {string[]} items The items.",
      " * @param {boolean} deep The deep.",
      " * @returns {number} The result.",
    ].join("\n"),
  );
});

it("drafts Google and NumPy docstrings below the signature", () => {
  const root = folder({
    "m.py":
      "def parse_config(path: str, strict=False) -> dict:\n    return {}\n\n\nclass Loader:\n    pass\n",
  });
  expect(after(root, "m.py")).toBe(
    [
      "def parse_config(path: str, strict=False) -> dict:",
      '    """Parses config.',
      "",
      "    Args:",
      "        path (str): The path.",
      "        strict: The strict.",
      "",
      "    Returns:",
      "        dict: The result.",
      '    """',
      "    return {}",
      "",
      "",
      "class Loader:",
      '    """Loader class."""',
      "    pass",
      "",
    ].join("\n"),
  );
  expect(after(root, "m.py", { styles: { python: "numpy" } })).toContain(
    [
      '    """Parses config.',
      "",
      "    Parameters",
      "    ----------",
      "    path : str",
      "        The path.",
      "    strict",
      "        The strict.",
      "",
      "    Returns",
      "    -------",
      "    dict",
      "        The result.",
      '    """',
    ].join("\n"),
  );
});

it("drafts godoc starting with the name, and rustdoc with sections", () => {
  const go = folder({
    "a.go": "package a\n\nfunc GetUser(id int) User { return User{} }\n\ntype Cache struct{}\n",
  });
  expect(after(go, "a.go")).toBe(
    "package a\n\n// GetUser gets user.\nfunc GetUser(id int) User { return User{} }\n\n// Cache struct.\ntype Cache struct{}\n",
  );
  const rs = folder({
    "a.rs":
      "pub fn read_all(path: &str, limit: usize) -> Result<String, Error> {\n    todo()\n}\n\nimpl X {\n    #[inline]\n    pub fn len(&self) -> usize { 0 }\n}\n",
  });
  expect(after(rs, "a.rs")).toBe(
    [
      "/// Reads all.",
      "///",
      "/// # Arguments",
      "///",
      "/// * `path` - The path.",
      "/// * `limit` - The limit.",
      "///",
      "/// # Returns",
      "///",
      "/// The result.",
      "///",
      "/// # Errors",
      "///",
      "/// Returns an error when the operation fails.",
      "pub fn read_all(path: &str, limit: usize) -> Result<String, Error> {",
      "    todo()",
      "}",
      "",
      "impl X {",
      "    /// Len.",
      "    ///",
      "    /// # Returns",
      "    ///",
      "    /// The result.",
      "    #[inline]",
      "    pub fn len(&self) -> usize { 0 }",
      "}",
      "",
    ].join("\n"),
  );
});

it("keeps CRLF line endings and leaves documented symbols alone", () => {
  const root = folder({
    "a.ts": "/** Kept. */\r\nexport function a() {}\r\nexport function b() {}\r\n",
  });
  expect(after(root, "a.ts")).toBe(
    "/** Kept. */\r\nexport function a() {}\r\n/** B. */\r\nexport function b() {}\r\n",
  );
});

it("a draft is a diff of only inserted lines, and a folder run stops at maxFiles", () => {
  const root = folder({
    "src/a.ts": "export const a = 1;\n",
    "src/b.ts": "export const b = 1;\n",
    "src/c.ts": "export const c = 1;\n",
    "src/done.ts": "/** ok */\nexport const d = 1;\n",
    "src/a.test.ts": "export const t = 1;\n",
    "node_modules/x/index.ts": "export const x = 1;\n",
  });
  const { drafts, collected } = draftApi(root, "src", configuration({ maxFiles: 2 }));
  expect(drafts.map((draft) => draft.label)).toEqual(["src/a.ts", "src/b.ts"]);
  expect(collected).toMatchObject({ total: 3, truncated: true });
  expect(unified(drafts[0]?.before ?? "", drafts[0]?.after ?? "", 1, 1000)).toBe(
    "@@ -1,1 +1,2 @@\n+/** A. */\n export const a = 1;",
  );
  expect(drafts[0]?.digest).toMatch(/^[0-9a-f]{64}$/u);
});

it("a draft over the one-write limit is marked unwritable", () => {
  const body =
    Array.from({ length: 700 }, (_, at) => `export const value${at} = ${at};`).join("\n") + "\n";
  const { drafts } = draftApi(
    folder({ "big.ts": body }),
    "big.ts",
    configuration({ sampleBytes: 1_000_000, maxSymbols: 1000 }),
  );
  expect(drafts[0]?.problem).toContain("over 24 KiB");
});

it("refuses a path outside the workspace and a file of another kind", () => {
  const root = folder({ "a.md": "# x\n" });
  expect(() => draftApi(root, "../elsewhere", configuration(null))).toThrow(
    /outside|Nothing at|inside/u,
  );
  expect(() => draftApi(root, "a.md", configuration(null))).toThrow(/not a source file/u);
});
