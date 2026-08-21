import type { LayoutInsets, LayoutLength, LayoutNode } from "./layout.ts";
import { invalid, limit, MAX_RATIONAL_COMPONENT } from "./layout-solver-errors.ts";
import type { Insets, Rational } from "./layout-solver-types.ts";

export function zero(): Rational {
  return { numerator: 0n, denominator: 1n };
}

export function integer(value: number): Rational {
  return { numerator: BigInt(value), denominator: 1n };
}

export function rational(numerator: bigint, denominator: bigint): Rational {
  if (denominator === 0n) invalid("a non-zero rational denominator", "zero denominator");
  let nextNumerator = numerator;
  let nextDenominator = denominator;
  if (nextDenominator < 0n) {
    nextNumerator = -nextNumerator;
    nextDenominator = -nextDenominator;
  }
  const divisor = gcd(abs(nextNumerator), nextDenominator);
  const normalized = {
    numerator: nextNumerator / divisor,
    denominator: nextDenominator / divisor,
  };
  if (
    abs(normalized.numerator) > MAX_RATIONAL_COMPONENT ||
    normalized.denominator > MAX_RATIONAL_COMPONENT
  ) {
    limit("rational component", Number.MAX_SAFE_INTEGER);
  }
  return normalized;
}

export function add(left: Rational, right: Rational): Rational {
  return rational(
    left.numerator * right.denominator + right.numerator * left.denominator,
    left.denominator * right.denominator,
  );
}

export function subtract(left: Rational, right: Rational): Rational {
  return add(left, negate(right));
}

export function multiply(left: Rational, right: Rational): Rational {
  return rational(left.numerator * right.numerator, left.denominator * right.denominator);
}

export function divide(left: Rational, right: Rational): Rational {
  return rational(left.numerator * right.denominator, left.denominator * right.numerator);
}

export function negate(value: Rational): Rational {
  return rational(-value.numerator, value.denominator);
}

function gcd(left: bigint, right: bigint): bigint {
  let a = left;
  let b = right;
  while (b !== 0n) {
    const next = a % b;
    a = b;
    b = next;
  }
  return a === 0n ? 1n : a;
}

function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

export function compare(left: Rational, right: Rational): number {
  const difference = left.numerator * right.denominator - right.numerator * left.denominator;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

export function maximum(left: Rational, right: Rational): Rational {
  return compare(left, right) >= 0 ? left : right;
}

export function minimum(left: Rational, right: Rational): Rational {
  return compare(left, right) <= 0 ? left : right;
}

export function parseDecimal(value: string, label: string): Rational {
  const normalized = value.endsWith("%") ? value.slice(0, -1) : value;
  const match = /^(\d+)(?:\.(\d+))?$/u.exec(normalized);
  if (match === null) invalid(`${label} as a non-negative decimal`, value);
  const whole = match[1];
  const fraction = match[2] ?? "";
  if (fraction.length > 18) limit(`${label} decimal precision`, fraction.length);
  const denominator = 10n ** BigInt(fraction.length);
  const numerator = BigInt(whole + fraction);
  return rational(numerator, denominator);
}

export function insets(value: LayoutInsets | undefined): Insets {
  return {
    top: value?.top ?? 0,
    right: value?.right ?? 0,
    bottom: value?.bottom ?? 0,
    left: value?.left ?? 0,
  };
}

export function intrinsicSize(
  node: LayoutNode,
): Readonly<{ readonly width: Rational; readonly height: Rational }> {
  if (node.intrinsic !== undefined) {
    return { width: integer(node.intrinsic.width), height: integer(node.intrinsic.height) };
  }
  const children = node.children ?? [];
  const boxInsets = addInsets(insets(node.padding), insets(node.border));
  if (children.length === 0) return { width: zero(), height: zero() };
  const axis = node.direction ?? "column";
  const gap = integer(node.gap ?? 0);
  let width = zero();
  let height = zero();
  for (const child of children) {
    const childSize = intrinsicSize(child);
    const childMargin = insets(child.margin);
    const childWidth = add(childSize.width, integer(childMargin.left + childMargin.right));
    const childHeight = add(childSize.height, integer(childMargin.top + childMargin.bottom));
    if (axis === "row") {
      width = add(width, childWidth);
      height = maximum(height, childHeight);
    } else {
      width = maximum(width, childWidth);
      height = add(height, childHeight);
    }
  }
  const gaps = children.length > 1 ? multiply(gap, integer(children.length - 1)) : zero();
  if (axis === "row") width = add(width, gaps);
  else height = add(height, gaps);
  return {
    width: add(width, integer(boxInsets.left + boxInsets.right)),
    height: add(height, integer(boxInsets.top + boxInsets.bottom)),
  };
}

export function addInsets(left: Insets, right: Insets): Insets {
  return {
    top: left.top + right.top,
    right: left.right + right.right,
    bottom: left.bottom + right.bottom,
    left: left.left + right.left,
  };
}

export function resolveLength(
  length: LayoutLength | undefined,
  available: Rational,
  intrinsic: Rational,
): Readonly<{ readonly size: Rational; readonly grow: Rational; readonly shrink: Rational }> {
  if (length === undefined || length.kind === "auto")
    return { size: intrinsic, grow: zero(), shrink: zero() };
  if (length.kind === "fixed") return { size: integer(length.value), grow: zero(), shrink: zero() };
  if (length.kind === "percent") {
    return {
      size: divide(multiply(available, parseDecimal(length.value, "percentage")), integer(100)),
      grow: zero(),
      shrink: zero(),
    };
  }
  return {
    size: intrinsic,
    grow: parseDecimal(length.grow, "flex grow"),
    shrink: parseDecimal(length.shrink ?? "1", "flex shrink"),
  };
}

export function rootDimension(
  length: LayoutLength | undefined,
  viewportSize: number,
  intrinsic: Rational,
  minimumValue: number | undefined,
  maximumValue: number | undefined,
): Rational {
  const resolved =
    length === undefined
      ? integer(viewportSize)
      : resolveLength(length, integer(viewportSize), intrinsic).size;
  return clamp(
    resolved,
    integer(minimumValue ?? 0),
    maximumValue === undefined ? null : integer(maximumValue),
  );
}

export function clamp(
  value: Rational,
  minimumValue: Rational,
  maximumValue: Rational | null,
): Rational {
  const lower = maximum(value, minimumValue);
  return maximumValue === null ? lower : minimum(lower, maximumValue);
}
