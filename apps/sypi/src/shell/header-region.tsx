import type { ReactElement, ReactNode } from "react";
import { useStore } from "../state/store.ts";
import { useBarRule } from "../ui/index.ts";
import { litRegion, regionProps } from "./region-focus.ts";

/** The header's region: it lights up while F6 or Tab holds the focus in it. */
export function HeaderRegion({ children }: { readonly children: ReactNode }): ReactElement {
  const lit = useStore(litRegion, (region) => region === "header");
  const { frame, rule } = useBarRule("bottom", false);
  return (
    <div
      {...regionProps("header")}
      className={`flex flex-col shrink-0 ${frame} ${lit ? "bg-raised" : "bg-canvas"}`}
    >
      {children}
      {rule}
    </div>
  );
}
