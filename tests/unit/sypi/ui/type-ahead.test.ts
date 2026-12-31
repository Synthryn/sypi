import { afterEach, describe, expect, it } from "vitest";
import { typeAhead, type TypeAheadKey } from "../../../../apps/sypi/src/ui/type-ahead.ts";

afterEach(() => typeAhead.release());

const press = (key: string, text?: string, modifiers: string[] = []): TypeAheadKey => ({
  key,
  shortcutKey: key,
  text: text ?? null,
  modifiers,
  preventDefault: () => undefined,
  stopPropagation: () => undefined,
});

describe("type-ahead before the sheet mounts", () => {
  it("keeps the text typed before an arrow, and takes the arrow too", () => {
    typeAhead.arm();
    expect(typeAhead.take(press("a", "a"))).toBe(true);
    expect(typeAhead.take(press("ArrowDown"))).toBe(true);
    expect(typeAhead.take(press("b", "b"))).toBe(true);
    let query = "";
    typeAhead.hold({
      edit: (apply) => void (query = apply(query)),
      submit: () => undefined,
      cancel: () => undefined,
    });
    expect(query).toBe("ab");
  });

  it("lets a chord pass once the sheet is mounted", () => {
    typeAhead.arm();
    typeAhead.hold({ edit: () => undefined, submit: () => undefined, cancel: () => undefined });
    expect(typeAhead.take(press("ArrowDown"))).toBe(false);
    expect(typeAhead.take(press("a", "a"))).toBe(false);
  });
});
