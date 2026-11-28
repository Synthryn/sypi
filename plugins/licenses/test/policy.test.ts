import { expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { evaluate, judge, matches } from "../src/policy.ts";
import { normalize } from "../src/spdx.ts";
import type { Package } from "../src/types.ts";

const verdict = (raw: string, config: Record<string, unknown> = {}) =>
  judge(normalize(raw).tree, configuration(config));

it("a permissive license is fine, copyleft and unknown ones warn by default", () => {
  expect(verdict("MIT").status).toBe("ok");
  expect(verdict("GPL-3.0-only")).toMatchObject({
    status: "copyleft",
    why: "GPL-3.0-only is copyleft",
  });
  expect(verdict("LGPL-2.1-or-later").status).toBe("copyleft");
  expect(verdict("MPL-2.0").status).toBe("copyleft");
  expect(verdict("Custom Corp License").status).toBe("unknown");
  expect(verdict("").status).toBe("unknown");
});

it("deny beats allow; a non-empty allow list denies everything else", () => {
  expect(verdict("MIT", { deny: ["MIT"], allow: ["MIT"] }).status).toBe("denied");
  expect(verdict("ISC", { allow: ["MIT", "Apache-*"] })).toMatchObject({
    status: "denied",
    why: "ISC is not on the allow list",
  });
  expect(verdict("Apache-2.0", { allow: ["MIT", "Apache-*"] }).status).toBe("ok");
  expect(verdict("GPL-3.0-only", { allow: ["GPL-*"] }).status).toBe("ok");
  expect(verdict("GPL-2.0-only", { deny: ["GPL-*", "AGPL-*"] }).status).toBe("denied");
});

it("the copyleft and unknown actions turn a warning into a denial or silence", () => {
  expect(verdict("GPL-3.0-only", { copyleftAction: "deny" }).status).toBe("denied");
  expect(verdict("GPL-3.0-only", { copyleftAction: "allow" }).status).toBe("ok");
  expect(verdict("Mystery", { unknownAction: "deny" }).status).toBe("denied");
  expect(verdict("Mystery", { unknownAction: "allow" }).status).toBe("ok");
  expect(verdict("", { unknownAction: "deny" }).status).toBe("denied");
  expect(verdict("MPL-2.0", { copyleftLicenses: ["GPL-*"] }).status).toBe("ok");
});

it("an unknown license can be allowed by the name it was written with", () => {
  expect(verdict("Custom Corp License", { allow: ["Custom Corp License"] }).status).toBe("ok");
});

it("OR takes the best choice and AND the worst", () => {
  expect(verdict("MIT OR GPL-3.0-only").status).toBe("ok");
  expect(verdict("MIT AND GPL-3.0-only").status).toBe("copyleft");
  expect(verdict("GPL-3.0-only OR Mystery").status).toBe("copyleft");
  expect(verdict("MIT AND (ISC OR GPL-3.0-only)").status).toBe("ok");
  expect(verdict("MIT OR GPL-3.0-only", { deny: ["MIT"], copyleftAction: "deny" }).status).toBe(
    "denied",
  );
  expect(verdict("GPL-2.0-only WITH Classpath-exception-2.0").status).toBe("copyleft");
});

it("matches is a case-insensitive glob over the whole text", () => {
  expect(matches("GPL-*", "gpl-3.0-only")).toBe(true);
  expect(matches("MIT", "MIT-0")).toBe(false);
  expect(matches("@types/*", "@types/node")).toBe(true);
  expect(matches("a.b", "aXb")).toBe(false);
});

const pkg = (name: string, version: string): Package => ({
  name,
  version,
  ecosystem: "npm",
  raw: "GPL-3.0",
  license: "GPL-3.0-only",
  tree: normalize("GPL-3.0").tree,
  via: "metadata",
  direct: true,
  dir: "",
  file: "",
});

it("exceptions exempt a package by name, name@version or glob", () => {
  const list = [pkg("a", "1.0.0"), pkg("b", "1.0.0"), pkg("@scope/c", "2.0.0"), pkg("d", "1.0.0")];
  const config = configuration({ exceptions: ["a", "b@2.0.0", "@scope/*"] });
  expect(evaluate(list, config).map((item) => item.status)).toEqual([
    "ok",
    "copyleft",
    "ok",
    "copyleft",
  ]);
});
