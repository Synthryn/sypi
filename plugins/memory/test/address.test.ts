import { expect, it } from "vitest";
import { STORE_RECORDS } from "../host/shared.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { fakeHost, scope, seed, type FakeHost } from "./fake-host.ts";

const read = async (host: FakeHost, path: string, at = scope(), query = "") =>
  (
    (await host.consumer.invoke("address", "occurrence-a", at, { path, query }, () => true)) as {
      text: string;
    }
  ).text;

it("declares a read-only address tool, so the host reads it through the package's consent", () => {
  expect(manifest.tools.find((tool) => tool.contributionId === "address")?.consent).toEqual({
    family: "plugin",
    capability: "tool.invoke",
    readOnly: true,
  });
});

it("lists the profile's memories and reads one with its source", async () => {
  const host = fakeHost();
  await seed(host);
  await host.save("db-port", "The database listens on port 5432", "ops notes");
  const list = await read(host, "");
  expect(list).toContain("4 memories");
  expect(list).toContain("style-tabs: The user prefers tabs for indentation");
  expect(await read(host, "db-port")).toBe(
    "db-port\nSource: ops notes\n\nThe database listens on port 5432",
  );
});

it("reads nothing that is not there and nothing of another profile", async () => {
  const host = fakeHost();
  await seed(host);
  await expect(read(host, "missing")).rejects.toThrow(/No memory missing/u);
  await expect(read(host, "", { ...scope(), profileId: "other" })).rejects.toThrow(
    /Foreign memory scope/u,
  );
});

it("changes nothing in the store", async () => {
  const host = fakeHost();
  await seed(host);
  const before = JSON.stringify([...host.state]);
  await read(host, "");
  await read(host, "db-port");
  expect(JSON.stringify([...host.state])).toBe(before);
});

it("pages a memory list larger than one host string and rebuilds it from the continuations", async () => {
  const host = fakeHost();
  await host.save("memory-0", "fact", "notes");
  // A full store put in place at once: 128 saves would each re-validate every record.
  const { value } = host.state.get("memories") as { value: { records: { id: string }[] } };
  value.records = Array.from({ length: STORE_RECORDS }, (_, i) => ({
    ...value.records[0],
    id: `memory-${i}`,
    text: `fact ${i} é ${"x".repeat(110)}`,
  })).toSorted((a, b) => (a.id < b.id ? -1 : 1));
  let rebuilt = "";
  let query = "";
  let pages = 0;
  for (; ; pages++) {
    const text = await read(host, "", scope(), query);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(16_384);
    const cut = /\n\[reply cut: bytes \d+-\d+ of \d+; continue with \?offset=(\d+)/u.exec(text);
    rebuilt += cut ? text.slice(0, cut.index) : text;
    if (!cut) break;
    query = `offset=${cut[1]}`;
  }
  expect(pages).toBeGreaterThan(0);
  expect(rebuilt).toContain(`${STORE_RECORDS} memories`);
  expect(rebuilt.split("\n").filter((line) => line.startsWith("memory-"))).toHaveLength(
    STORE_RECORDS,
  );
  await expect(read(host, "", scope(), "offset=9999999")).rejects.toThrow(/past the end/u);
});
