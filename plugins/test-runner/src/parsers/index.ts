import type { Framework } from "../config.ts";
import type { Parsed } from "../model.ts";
import { parseCargo } from "./cargo.ts";
import { parseGo } from "./go.ts";
import { parseJest } from "./jest.ts";
import { parsePytest } from "./pytest.ts";
import { parseTap } from "./tap.ts";
import type { ParseInput } from "./types.ts";

export type { ParseInput };

const PARSERS: Record<Framework, (input: ParseInput) => Parsed> = {
  vitest: parseJest,
  jest: parseJest,
  node: parseTap,
  pytest: parsePytest,
  cargo: parseCargo,
  go: parseGo,
};

export const parse = (framework: Framework, input: ParseInput): Parsed => PARSERS[framework](input);
