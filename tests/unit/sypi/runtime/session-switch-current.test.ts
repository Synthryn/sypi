import { expect, it, vi } from "vitest";
import { sessionSwitching } from "../../../../apps/sypi/src/runtime/session-switch.ts";

it("resuming the session already shown is recorded as an open but is not adopted or reloaded", async () => {
  const openSession = vi.fn<(id: string, o: object) => Promise<object>>(async () => ({}));
  const adopt = vi.fn<() => Promise<void>>(async () => undefined);
  const { resume } = sessionSwitching({
    peer: { openSession } as never,
    client: {} as never,
    active: () => ({
      identity: { sessionId: "s1" } as never,
      profileId: "p",
      busy: false,
      hasTranscript: true,
    }),
    adopt,
  });
  expect(await resume({ id: "s1", title: "t" })).toEqual({ ok: true, sessionId: "s1" });
  expect(openSession).toHaveBeenCalledExactlyOnceWith("s1", { whileIdle: true });
  expect(adopt).not.toHaveBeenCalled();
});
