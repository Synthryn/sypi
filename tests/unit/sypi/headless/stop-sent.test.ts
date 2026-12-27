import { describe, expect, it } from "vitest";
import { runHeadless } from "../../../../apps/sypi/src/headless/index.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { io, start } from "./harness.ts";

describe("stopping a headless run whose prompt is still on its way", () => {
  it("stops the run the prompt starts", async () => {
    const runtime = await start();
    let stop: (() => Promise<unknown>) | undefined;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let sending = false;
    let askedEarly!: () => void;
    const early = new Promise<void>((resolve) => (askedEarly = resolve));
    const open: typeof runtime.open = async (...args) => {
      const session = await runtime.open(...args);
      const { control } = session;
      const send = control.send.bind(control);
      const ask = control.stop.bind(control);
      return Object.assign(session, {
        control: Object.assign(control, {
          send: async (...message: Parameters<typeof send>) => {
            sending = true;
            await held;
            return send(...message);
          },
          stop: async () => {
            const result = await ask();
            if (!result.ok) askedEarly();
            return result;
          },
        }),
      });
    };
    const code = runHeadless(
      ["--print", "hang forever"],
      { ...io(), opened: (value) => void (stop = value) },
      {},
      open,
    );
    await eventually(() => expect(sending).toBe(true));
    const stopped = stop?.();
    await early; // the runtime has said that nothing is running
    release();
    await stopped;
    expect(await code).toBe(1);
    await runtime.settled();
  }, 15_000);

  it("does not wait when nothing was sent", async () => {
    const runtime = await start();
    let stops = 0;
    let stop: (() => Promise<unknown>) | undefined;
    const open: typeof runtime.open = async (...args) => {
      const session = await runtime.open(...args);
      const ask = session.control.stop.bind(session.control);
      Object.assign(session.control, {
        stop: () => {
          stops += 1;
          return ask();
        },
      });
      return session;
    };
    const code = runHeadless(
      ["--mode", "ndjson"],
      { ...io(""), opened: (value) => void (stop = value) },
      {},
      open,
    );
    await eventually(() => expect(stop).toBeDefined());
    await stop?.();
    expect(stops).toBe(1);
    await code;
  }, 15_000);
});
