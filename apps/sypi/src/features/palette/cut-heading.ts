import { useState, type RefObject } from "react";
import type { DirectHandle, DirectLayoutEvent } from "@synthryn/sytui";

/**
 * The group whose name is the list's last line: a bare name there would read as an empty group.
 * `probe` goes on each group's first entry, which the name sits right above, `pad` rows of air
 * apart.
 */
export function useCutGroup(
  list: RefObject<DirectHandle | null>,
  pad: number,
): {
  readonly cut: string | undefined;
  readonly probe: (group: string) => (event: DirectLayoutEvent) => void;
} {
  const [cut, setCut] = useState<string>();
  const probe =
    (group: string) =>
    ({ rect }: DirectLayoutEvent): void => {
      const box = list.current?.getRect();
      if (box === null || box === undefined) return;
      const end = box.row + box.height;
      const alone = rect.row >= end && rect.row - 1 - pad < end;
      setCut((now) => (alone ? group : now === group ? undefined : now));
    };
  return { cut, probe };
}
