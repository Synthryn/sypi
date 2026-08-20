import { createElement, type Attributes, type ReactElement, type ReactNode } from "react";
import type { ReactPrimitiveType } from "./renderer.ts";

export type ReactPrimitiveProps = Readonly<Record<string, unknown>>;

export function reactPrimitive(
  type: ReactPrimitiveType,
  props: ReactPrimitiveProps,
  ...children: readonly ReactNode[]
): ReactElement {
  return createElement(type, props as Attributes & ReactPrimitiveProps, ...children);
}
