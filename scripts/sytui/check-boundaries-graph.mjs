#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { join } from "node:path";

const boundaryGraph = JSON.parse(
  readFileSync(join(import.meta.dirname, "check-boundaries-graph.json"), "utf8"),
);
const qualityRuntimeGraph = JSON.parse(
  readFileSync(join(import.meta.dirname, "check-quality-graph.json"), "utf8"),
).runtime;

export const PACKAGE_GRAPH = Object.freeze(
  Object.fromEntries(
    Object.entries(boundaryGraph).map(([packageName, dependencies]) => [
      packageName,
      Object.freeze([...new Set([...dependencies, ...(qualityRuntimeGraph[packageName] ?? [])])]),
    ]),
  ),
);
