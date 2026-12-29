import { describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import { render } from "@synthryn/sytui/testing";
import { useWholePaste } from "../../../../../apps/sypi/src/features/composer/whole-paste.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../../apps/sypi/src/state/client-store.ts";
import { composerEntries } from "../../../../../apps/sypi/src/features/context-menu/items-composer.ts";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { configWith } from "../testing.tsx";

function Box({ client, handle }: { readonly client: ClientStore; readonly handle: object }) {
  const field = useRef(handle as DirectHandle);
  useWholePaste({ client, sessionId: "s", place: () => undefined, field });
  return null;
}

async function selectAll(handle: object) {
  const client = createClientStore();
  client.switchSession("s");
  const actions = createActionRegistry();
  await render(<Box client={client} handle={handle} />);
  const entry = composerEntries(client, actions).find((e) => e.id === "composer.selectAll");
  return { client, entry };
}

describe("select all in the message box's menu", () => {
  it("is offered over a draft where the field can select, and selects through it", async () => {
    const select = vi.fn<() => void>();
    const { client, entry } = await selectAll({ select });
    const services = { config: configWith({}), copy: () => undefined };
    const target = { kind: "composer", payload: undefined as never };
    expect(entry?.when?.(target, services)).toBe(false);
    client.setDraft(client.get().activeSessionId ?? "", "some words");
    expect(entry?.when?.(target, services)).toBe(true);
    await entry?.run(target, services);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("is not offered where the field cannot select its text", async () => {
    const { client, entry } = await selectAll({});
    client.setDraft(client.get().activeSessionId ?? "", "some words");
    expect(
      entry?.when?.(
        { kind: "composer", payload: undefined as never },
        { config: configWith({}), copy: () => undefined },
      ),
    ).toBe(false);
  });
});
