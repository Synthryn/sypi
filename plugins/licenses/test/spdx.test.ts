import { expect, it } from "vitest";
import { copyrightLines, detect, isKnown, normalize } from "../src/spdx.ts";
import { BSD3, GPL3, MIT } from "./fixture.ts";

const expression = (raw: string) => normalize(raw).expression;

it.each([
  ["MIT", "MIT"],
  ["mit", "MIT"],
  ["MIT License", "MIT"],
  ["Apache Software License", "Apache-2.0"],
  ["GPL-3.0", "GPL-3.0-only"],
  ["GPL-2.0+", "GPL-2.0-or-later"],
  ["Apache 2.0", "Apache-2.0"],
  ["AGPL-3.0", "AGPL-3.0-only"],
  ["BSD-3", "BSD-3-Clause"],
  ["(MIT OR Apache-2.0)", "MIT OR Apache-2.0"],
  ["MIT/Apache-2.0", "MIT OR Apache-2.0"],
  ["mit or apache-2.0", "MIT OR Apache-2.0"],
  ["MIT AND (ISC OR BSD-2-Clause)", "MIT AND (ISC OR BSD-2-Clause)"],
  ["GPL-2.0-only WITH Classpath-exception-2.0", "GPL-2.0-only WITH Classpath-exception-2.0"],
])("%s is %s", (raw, expected) => {
  expect(expression(raw)).toBe(expected);
});

it("keeps what it does not recognize, as text a person can allow by name", () => {
  const custom = normalize("Custom Corp License");
  expect(custom.expression).toBe("Custom Corp License");
  expect(isKnown(custom.tree)).toBe(false);
  const mixed = normalize("MIT OR Foo-1.0");
  expect(mixed.ids).toEqual(["MIT", "Foo-1.0"]);
  expect(isKnown(mixed.tree)).toBe(false);
  expect(normalize("").expression).toBe("");
  expect(isKnown(normalize("MIT OR ISC").tree)).toBe(true);
});

it("an unbalanced expression is not split into pieces", () => {
  const broken = normalize("(MIT OR ");
  expect(broken.ids).toEqual(["(MIT OR"]);
  expect(isKnown(broken.tree)).toBe(false);
});

it("recognizes a license from its text", () => {
  expect(detect(MIT)).toBe("MIT");
  expect(detect(BSD3)).toBe("BSD-3-Clause");
  expect(detect(GPL3)).toBe("GPL-3.0-only");
  expect(detect("Licensed under the Apache License, Version 2.0 (the License)")).toBe("Apache-2.0");
  expect(detect("This is free and unencumbered software released into the public domain.")).toBe(
    "Unlicense",
  );
  expect(detect("All rights reserved. Do not copy.")).toBe("");
});

it("takes the copyright lines of a license text", () => {
  expect(copyrightLines(MIT)).toEqual(["Copyright (c) 2020 Alice Example"]);
  expect(copyrightLines("nothing here")).toEqual([]);
});
