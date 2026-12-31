import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { Button, iconInk, type ButtonVariant } from "../../../../apps/sypi/src/ui/button.tsx";
import { ROW_FOCUS } from "../../../../apps/sypi/src/ui/surfaces.tsx";
import { mountKit } from "./testing.tsx";

/** The colours `word` is drawn in: its text's and its ground's, as the terminal is told them. */
function drawn(ansi: string, word: string): { ink: string; fill: string } {
  const found = { ink: "", fill: "" };
  for (const part of ansi.slice(0, ansi.indexOf(word)).split("\u001b[").slice(1)) {
    const codes = /^([\d;]*)m/u.exec(part)?.[1];
    if (codes === undefined) continue;
    if (codes === "" || codes === "0") found.ink = found.fill = "";
    found.ink = /(?:^|;)(38;[25];[\d;]*?)(?=;48;|$)/u.exec(codes)?.[1] ?? found.ink;
    found.fill = /(?:^|;)(48;[25];[\d;]*?)(?=;38;|$)/u.exec(codes)?.[1] ?? found.fill;
  }
  return found;
}

/** Draws `button` and, below it, a word in `reference`'s classes; `act` moves the pointer or the focus. */
async function colours(
  button: ReactElement,
  reference: string,
  act: (user: Awaited<ReturnType<typeof mountKit>>["view"]) => Promise<void> = async () => {},
) {
  const { view } = await mountKit(
    <div className="flex flex-col items-start">
      {button}
      <button className={reference} data-focus-visible="" tabIndex={-1}>
        Like
      </button>
    </div>,
  );
  try {
    await act(view);
    return { button: drawn(view.ansi(), "Word"), like: drawn(view.ansi(), "Like") };
  } finally {
    await view.unmount();
  }
}

const word = (variant: ButtonVariant): ReactElement => (
  <Button label="Word" variant={variant} size="compact" onPress={() => undefined} />
);

describe("a button's colours", () => {
  it.each(["cancel", "close"] as const)("%s turns red under the pointer", async (variant) => {
    const seen = await colours(word(variant), "bg-danger text-on-accent", (view) =>
      view.user.hover(view.getByRole("button", { name: "Word" })),
    );
    expect(seen.like.fill).not.toBe("");
    expect(seen.button).toEqual(seen.like);
  });

  it.each(["primary", "secondary", "destructive", "quiet", "cancel", "close"] as const)(
    "%s shows keyboard focus in the app's colours, not the library's",
    async (variant) => {
      const seen = await colours(word(variant), ROW_FOCUS, (view) =>
        Promise.resolve(view.user.keyboard("{Tab}")),
      );
      expect(seen.like.fill).not.toBe("");
      expect(seen.button).toEqual(seen.like);
    },
  );

  it.each(["primary", "secondary", "destructive", "cancel"] as const)(
    "a %s button's icon rests in the colour of its words",
    async (variant) => {
      const seen = await colours(word(variant), iconInk(variant, false, false));
      expect(seen.button.ink).toBe(seen.like.ink);
    },
  );

  it.each(["cancel", "close"] as const)(
    "an icon on a hovered %s reads on the red fill",
    (variant) => {
      expect(iconInk(variant, false, true)).toBe("text-on-accent");
    },
  );
});
