import {
  asArray,
  asObject,
  canonicalJson,
  numberValue,
  optional,
  required,
  stringValue,
  type JsonObject,
  type JsonValue,
} from "./json.js";
import { DIRECTIONS, LAYOUT_KINDS, asEnvelope, errorMessage } from "./solver-utils.js";
import type { VectorResult } from "./solver-types.js";

export function solveLayoutCorpus(fixture: JsonValue): readonly VectorResult[] {
  const root = asEnvelope(fixture, "layout fixture", "layout-vectors");
  return asArray(required(root, "vectors", "layout fixture"), "layout vectors").map(
    (entry, index) => {
      const vector = asObject(entry, `layout vector ${index}`);
      const id = stringValue(required(vector, "id", `layout vector ${index}`), "layout vector id");
      try {
        const output = solveLayoutVector(vector);
        const expected = asArray(
          required(vector, "expected", `layout vector ${id}`),
          `layout expected ${id}`,
        );
        const matches = canonicalJson(output) === canonicalJson(expected);
        const status: VectorResult["status"] = matches ? "agreed" : "mismatch";
        return {
          id,
          status,
          reason: matches ? null : "quantized layout differs from expected vector",
          output,
        };
      } catch (cause: unknown) {
        return {
          id,
          status: "mismatch",
          reason: errorMessage(cause),
          output: { status: "refused" },
        };
      }
    },
  );
}

interface Rational {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

interface LayoutItem {
  readonly id: string;
  readonly basis: JsonObject;
  readonly min: number;
  readonly max: number | null;
}

function solveLayoutVector(vector: JsonObject): JsonValue {
  const direction = stringValue(required(vector, "direction", "layout vector"), "layout direction");
  if (!DIRECTIONS.has(direction)) throw new Error("SYTUI_LAYOUT_DIRECTION_INVALID");
  const available = numberValue(required(vector, "available", "layout vector"), "layout available");
  if (available < 0) throw new Error("SYTUI_LAYOUT_AVAILABLE_INVALID");
  const items = asArray(required(vector, "items", "layout vector"), "layout items").map(
    (entry, index) => {
      const item = asObject(entry, `layout item ${index}`);
      const id = stringValue(required(item, "id", `layout item ${index}`), "layout item id");
      const basis = asObject(required(item, "basis", `layout item ${id}`), `layout basis ${id}`);
      const kind = stringValue(required(basis, "kind", `layout basis ${id}`), "layout basis kind");
      if (!LAYOUT_KINDS.has(kind)) throw new Error("SYTUI_LAYOUT_BASIS_INVALID");
      const minValue = optional(item, "min");
      const maxValue = optional(item, "max");
      const min = minValue === undefined ? 0 : numberValue(minValue, `layout min ${id}`);
      const max =
        maxValue === undefined || maxValue === null
          ? null
          : numberValue(maxValue, `layout max ${id}`);
      if (max !== null && max < min) throw new Error("SYTUI_LAYOUT_BOUNDS_INVALID");
      return { id, basis, min, max } satisfies LayoutItem;
    },
  );
  if (items.length === 0) throw new Error("SYTUI_LAYOUT_EMPTY");
  const bases = items.map((item) => basisRational(item.basis, available));
  const fractions = items.map((item) => item.basis.kind === "fraction");
  const fractionWeights = items.map((item) =>
    item.basis.kind === "fraction" ? positiveInteger(item.basis, "weight") : 0n,
  );
  const fixedTotal = sum(bases.filter((_value, index) => !fractions[index]));
  const fractionWeightTotal = fractionWeights.reduce((total, weight) => total + weight, 0n);
  const allocated = bases.map((basis, index) => {
    if (!fractions[index]) return basis;
    if (fractionWeightTotal === 0n) throw new Error("SYTUI_LAYOUT_FRACTION_WEIGHT_INVALID");
    const residual = rational(BigInt(available), 1n);
    const availableForFractions = subtract(residual, fixedTotal);
    return multiply(availableForFractions, rational(fractionWeights[index], fractionWeightTotal));
  });
  let constrained = allocated.map((value, index) =>
    clamp(value, items[index]?.min ?? 0, items[index]?.max ?? null),
  );
  const constrainedTotal = sum(constrained);
  if (compare(constrainedTotal, rational(BigInt(available), 1n)) !== 0) {
    const adjustment = subtract(rational(BigInt(available), 1n), constrainedTotal);
    const flexible = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.max === null || item.max > item.min);
    if (flexible.length === 0) throw new Error("SYTUI_LAYOUT_CONSTRAINTS_UNSATISFIED");
    const share = divide(adjustment, rational(BigInt(flexible.length), 1n));
    constrained = constrained.map((value, index) => {
      if (!flexible.some((candidate) => candidate.index === index)) return value;
      return clamp(add(value, share), items[index]?.min ?? 0, items[index]?.max ?? null);
    });
  }
  const edges: Rational[] = [rational(0n, 1n)];
  for (const width of constrained)
    edges.push(add(edges[edges.length - 1] ?? rational(0n, 1n), width));
  const quantizedEdges = edges.map(quantizeHalfEven);
  return items.map((item, index) => ({
    id: item.id,
    start: quantizedEdges[index] ?? 0,
    end: quantizedEdges[index + 1] ?? 0,
  }));
}

function basisRational(basis: JsonObject, available: number): Rational {
  const kind = stringValue(required(basis, "kind", "layout basis"), "layout basis kind");
  if (kind === "cells")
    return rational(BigInt(numberValue(required(basis, "value", "cell basis"), "cell basis")), 1n);
  if (kind === "percent") {
    const basisPoints = numberValue(
      required(basis, "basisPoints", "percent basis"),
      "percent basis",
    );
    return rational(BigInt(available) * BigInt(basisPoints), 10_000n);
  }
  if (kind === "fraction" || kind === "auto") return rational(0n, 1n);
  throw new Error("SYTUI_LAYOUT_BASIS_INVALID");
}

function positiveInteger(object: JsonObject, key: string): bigint {
  const value = BigInt(numberValue(required(object, key, "layout fraction"), `layout ${key}`));
  if (value <= 0n) throw new Error("SYTUI_LAYOUT_FRACTION_WEIGHT_INVALID");
  return value;
}

function rational(numerator: bigint, denominator: bigint): Rational {
  if (denominator <= 0n) throw new Error("SYTUI_LAYOUT_DENOMINATOR_INVALID");
  const divisor = gcd(numerator < 0n ? -numerator : numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

function gcd(left: bigint, right: bigint): bigint {
  let a = left;
  let b = right;
  while (b !== 0n) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a === 0n ? 1n : a;
}

function add(left: Rational, right: Rational): Rational {
  return rational(
    left.numerator * right.denominator + right.numerator * left.denominator,
    left.denominator * right.denominator,
  );
}

function subtract(left: Rational, right: Rational): Rational {
  return rational(
    left.numerator * right.denominator - right.numerator * left.denominator,
    left.denominator * right.denominator,
  );
}

function multiply(left: Rational, right: Rational): Rational {
  return rational(left.numerator * right.numerator, left.denominator * right.denominator);
}

function divide(left: Rational, right: Rational): Rational {
  if (right.numerator === 0n) throw new Error("SYTUI_LAYOUT_DIVISION_BY_ZERO");
  return rational(left.numerator * right.denominator, left.denominator * right.numerator);
}

function sum(values: readonly Rational[]): Rational {
  return values.reduce((total, value) => add(total, value), rational(0n, 1n));
}

function compare(left: Rational, right: Rational): number {
  const difference = left.numerator * right.denominator - right.numerator * left.denominator;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

function clamp(value: Rational, min: number, max: number | null): Rational {
  const minimum = rational(BigInt(min), 1n);
  if (compare(value, minimum) < 0) return minimum;
  if (max !== null) {
    const maximum = rational(BigInt(max), 1n);
    if (compare(value, maximum) > 0) return maximum;
  }
  return value;
}

function quantizeHalfEven(value: Rational): number {
  const quotient = value.numerator / value.denominator;
  const remainder = value.numerator % value.denominator;
  if (remainder < 0n) throw new Error("SYTUI_LAYOUT_NEGATIVE_EDGE");
  const doubled = remainder * 2n;
  const rounded =
    doubled < value.denominator
      ? quotient
      : doubled > value.denominator
        ? quotient + 1n
        : quotient % 2n === 0n
          ? quotient
          : quotient + 1n;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("SYTUI_LAYOUT_COORDINATE_OVERFLOW");
  return Number(rounded);
}
