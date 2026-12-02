import { expect, it } from "vitest";
import {
  FILES_BETA,
  FILES_ENDPOINT,
  imageDelivery,
  sharingUploadScope,
  uploadScopes,
} from "../../../../../packages/runtime/src/providers/anthropic/image-files.ts";
import { imageBlock, imageKey } from "../../../../../packages/runtime/src/sessions/image-parts.ts";
import { withContext } from "../../../../../packages/runtime/src/sessions/user-context.ts";

const first = { name: "a.png", mimeType: "image/png", data: "iVBORw0KGgo=" };
const second = { name: "b.png", mimeType: "image/png", data: "AAAA" };
const prompt = (...images: (typeof first)[]) => withContext("look", images.map(imageBlock));

function fake(respond: (call: number) => Response) {
  const calls: { url: string; headers: Record<string, string>; form: FormData }[] = [];
  const fetcher = ((url: string, init: RequestInit) => {
    calls.push({
      url,
      headers: init.headers as Record<string, string>,
      form: init.body as FormData,
    });
    return Promise.resolve(respond(calls.length));
  }) as typeof fetch;
  uploadScopes.set(fetcher, `account-${Math.random()}`);
  return { fetcher, calls };
}
const request = (fetcher: typeof fetch | undefined) => ({
  provider: "messages",
  fetcher,
  apiKey: "key-1",
  signal: undefined,
});
const ok = (id: string) => Response.json({ id });

it("uploads each distinct image once per transport, however often it is requested", async () => {
  const { fetcher, calls } = fake((n) => ok(`file_${n}`));
  const texts = [prompt(first, second), prompt(first)];
  const one = await imageDelivery("provider-files", texts, request(fetcher));
  const two = await imageDelivery("provider-files", texts, request(fetcher));
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({
    url: FILES_ENDPOINT,
    headers: { "anthropic-beta": FILES_BETA, "x-api-key": "key-1" },
  });
  expect(calls.map((call) => (call.form.get("file") as File).name)).toEqual(["a.png", "b.png"]);
  expect(one?.files?.get(imageKey(first))).toBe("file_1");
  expect(two?.files?.get(imageKey(second))).toBe("file_2");
});

it("a transport never reuses another transport's file ids", async () => {
  const a = fake(() => ok("file_a"));
  const b = fake(() => ok("file_b"));
  await imageDelivery("provider-files", [prompt(first)], request(a.fetcher));
  const delivery = await imageDelivery("provider-files", [prompt(first)], request(b.fetcher));
  expect(b.calls).toHaveLength(1);
  expect(delivery?.files?.get(imageKey(first))).toBe("file_b");
});

it("a refused, failed or malformed upload leaves that image inline", async () => {
  for (const respond of [
    () => new Response("no", { status: 400 }),
    () => ok("not-a-file-id"),
    () => {
      throw new Error("offline");
    },
  ]) {
    const { fetcher } = fake(respond);
    const delivery = await imageDelivery("provider-files", [prompt(first)], request(fetcher));
    expect(delivery?.files?.has(imageKey(first))).toBe(false);
  }
});

it("inline mode and other providers never upload; withhold sends nothing", async () => {
  const { fetcher, calls } = fake(() => ok("file_x"));
  expect(await imageDelivery("inline", [prompt(first)], request(fetcher))).toBeUndefined();
  expect(
    await imageDelivery("provider-files", [prompt(first)], {
      ...request(fetcher),
      provider: "responses",
    }),
  ).toBeUndefined();
  expect(
    await imageDelivery("provider-files", [prompt(first)], request(undefined)),
  ).toBeUndefined();
  expect(await imageDelivery("withhold", [prompt(first)], request(fetcher))).toEqual({
    withhold: true,
  });
  expect(calls).toHaveLength(0);
});

it("a transport of no registered Anthropic account never uploads, whatever its request format", async () => {
  const { fetcher, calls } = fake(() => ok("file_x"));
  uploadScopes.delete(fetcher);
  const delivery = await imageDelivery("provider-files", [prompt(first)], request(fetcher));
  expect(delivery).toBeUndefined();
  expect(calls).toHaveLength(0);
});

it("a later run's wrapper of the same account reuses the earlier run's uploads", async () => {
  const { fetcher, calls } = fake((n) => ok(`file_${n}`));
  const run = () => sharingUploadScope(fetcher, (...args) => fetcher(...args));
  await imageDelivery("provider-files", [prompt(first)], request(run()));
  const again = await imageDelivery("provider-files", [prompt(first)], request(run()));
  expect(calls).toHaveLength(1);
  expect(again?.files?.get(imageKey(first))).toBe("file_1");
});
