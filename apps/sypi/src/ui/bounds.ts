import { createContext } from "react";

/** The columns a floating part (a tooltip) may use: a sheet's own edges inside it, the window outside. */
export interface Bounds {
  readonly left: number;
  readonly right: number;
}

export const BoundsContext = createContext<Bounds | undefined>(undefined);

/** Which side of its button a tooltip `wide` cells grows to so that it stays inside `bounds`: from the start edge unless that overruns the right one. */
export function tipSide(
  rect: { readonly column: number; readonly width: number },
  wide: number,
  bounds: Bounds,
): "top start" | "top end" {
  if (rect.column + wide <= bounds.right) return "top start";
  return rect.column + rect.width - wide >= bounds.left ? "top end" : "top start";
}
