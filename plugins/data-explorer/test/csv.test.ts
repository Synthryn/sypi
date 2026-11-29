import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { records } from "../src/csv.ts";
import { elements, lines } from "../src/jsonstream.ts";
import { cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const all = async <T>(source: AsyncGenerator<T>) => {
  const out: T[] = [];
  for await (const item of source) out.push(item);
  return out;
};

it("reads quoted fields with separators, doubled quotes and line breaks", async () => {
  const root = project({
    "a.csv": 'a,b\r\n"x, y","say ""hi"""\r\n"two\nlines",z\r\n\r\nlast,row',
  });
  expect(await all(records(join(root, "a.csv"), "auto"))).toEqual([
    ["a", "b"],
    ["x, y", 'say "hi"'],
    ["two\nlines", "z"],
    ["last", "row"],
  ]);
});

it("detects tab, semicolon and pipe separators and drops a byte order mark", async () => {
  const root = project({
    "t.tsv": "\ufeffa\tb\n1\t2\n",
    "s.csv": "a;b\n1;2\n",
    "p.csv": "a|b\n1|2\n",
  });
  for (const file of ["t.tsv", "s.csv", "p.csv"])
    expect(await all(records(join(root, file), "auto"))).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
});

it("keeps a record whole across read chunks", async () => {
  const rows = Array.from(
    { length: 6000 },
    (_, i) => `${i},"note, with ""quote"" ${i}\nsecond line"`,
  );
  const root = project({ "big.csv": `n,note\n${rows.join("\n")}\n` });
  const got = await all(records(join(root, "big.csv"), "comma"));
  expect(got).toHaveLength(6001);
  expect(got[5999]).toEqual(["5998", 'note, with "quote" 5998\nsecond line']);
  expect(got.at(-1)?.[0]).toBe("5999");
});

it("refuses a record that never closes its quote", async () => {
  const root = project({ "bad.csv": "a,b\n" });
  writeFileSync(join(root, "bad.csv"), `a,b\n"${"x".repeat(5 * 1024 * 1024)}`);
  await expect(all(records(join(root, "bad.csv"), "comma"))).rejects.toThrow(/unclosed/u);
});

it("streams the elements of a top-level JSON array, across chunks", async () => {
  const items = Array.from({ length: 5000 }, (_, i) => ({ i, s: `a]b,"${i}"{`, n: { deep: [i] } }));
  const root = project({ "a.json": ` \n${JSON.stringify(items, null, 1)}\n` });
  const got = await all(elements(join(root, "a.json")));
  expect(got).toHaveLength(5000);
  expect(got[4321]).toEqual(items[4321]);
});

it("refuses JSON that is not an array and names a bad JSON Lines line", async () => {
  const root = project({ "o.json": '{"a":1}', "l.jsonl": '{"a":1}\n{oops}\n', "u.json": "[1,2" });
  await expect(all(elements(join(root, "o.json")))).rejects.toThrow(/not a JSON array/u);
  await expect(all(elements(join(root, "u.json")))).rejects.toThrow(/not closed/u);
  await expect(all(lines(join(root, "l.jsonl")))).rejects.toThrow(/Line 2/u);
});
