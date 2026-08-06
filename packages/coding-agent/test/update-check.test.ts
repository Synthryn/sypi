import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  UPDATE_CHECK_INTERVAL_MS,
  checkForUpdate,
  isUpdateAvailable,
  type UpdateCheckOptions,
} from "../src/core/update-check.ts";

const NOW = 1_000_000_000_000;
const CACHE_PATH = join("/state", "update-check.json");

type RegistryFetch = NonNullable<UpdateCheckOptions["fetch"]>;
type ReadFileFn = NonNullable<UpdateCheckOptions["readFile"]>;
type WriteFileFn = NonNullable<UpdateCheckOptions["writeFile"]>;
type MkdirFn = NonNullable<UpdateCheckOptions["mkdir"]>;

interface InjectedOptions {
  fetch: RegistryFetch;
  readFile: ReadFileFn;
  writeFile: WriteFileFn;
  mkdir: MkdirFn;
}

function makeOptions(
  overrides: Partial<UpdateCheckOptions> = {},
): UpdateCheckOptions & InjectedOptions {
  const fetch = vi.fn<RegistryFetch>(async () => ({
    ok: true,
    json: async () => ({ version: "0.5.0" }),
  }));
  const readFile = vi.fn<ReadFileFn>(() => "");
  const writeFile = vi.fn<WriteFileFn>();
  const mkdir = vi.fn<MkdirFn>();
  return {
    currentVersion: "0.4.0",
    cachePath: CACHE_PATH,
    now: () => NOW,
    fetch,
    readFile,
    writeFile,
    mkdir,
    ...overrides,
  };
}

describe("checkForUpdate cache reads", () => {
  it("serves a fresh cache without touching the network", async () => {
    const options = makeOptions({
      readFile: vi.fn<ReadFileFn>(() =>
        JSON.stringify({ checkedAt: NOW - 60 * 60 * 1000, version: "0.5.0" }),
      ),
    });
    const result = await checkForUpdate(options);

    expect(result).toEqual({ latestVersion: "0.5.0", available: true });
    expect(options.fetch).not.toHaveBeenCalled();
    expect(options.writeFile).not.toHaveBeenCalled();
  });

  it("reports an equal cached version as not available", async () => {
    const options = makeOptions({
      readFile: vi.fn<ReadFileFn>(() =>
        JSON.stringify({ checkedAt: NOW - 60 * 60 * 1000, version: "0.4.0" }),
      ),
    });
    const result = await checkForUpdate(options);

    expect(result).toEqual({ latestVersion: "0.4.0", available: false });
    expect(options.fetch).not.toHaveBeenCalled();
  });

  it("ignores a stale cache and rewrites it from the registry", async () => {
    const options = makeOptions({
      readFile: vi.fn<ReadFileFn>(() =>
        JSON.stringify({
          checkedAt: NOW - UPDATE_CHECK_INTERVAL_MS - 60 * 60 * 1000,
          version: "0.5.0",
        }),
      ),
    });
    const result = await checkForUpdate(options);

    expect(options.fetch).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ latestVersion: "0.5.0", available: true });
    expect(options.writeFile).toHaveBeenCalledWith(
      CACHE_PATH,
      JSON.stringify({ checkedAt: NOW, version: "0.5.0" }),
    );
  });

  it("falls through to the registry when the cache file is malformed", async () => {
    const options = makeOptions({
      readFile: vi.fn<ReadFileFn>(() => {
        throw new Error("corrupt cache");
      }),
    });
    const result = await checkForUpdate(options);

    expect(options.fetch).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ latestVersion: "0.5.0", available: true });
  });

  it("falls through to the registry when the cache file is missing", async () => {
    const missing = new Error("no such file") as NodeJS.ErrnoException;
    missing.code = "ENOENT";
    const options = makeOptions({
      readFile: vi.fn<ReadFileFn>(() => {
        throw missing;
      }),
    });
    const result = await checkForUpdate(options);

    expect(options.fetch).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ latestVersion: "0.5.0", available: true });
  });

  it("treats an unparsable cache payload as no cache", async () => {
    const options = makeOptions({
      readFile: vi.fn<ReadFileFn>(() =>
        JSON.stringify({ checkedAt: "yesterday", version: "0.5.0" }),
      ),
    });
    const result = await checkForUpdate(options);

    expect(options.fetch).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ latestVersion: "0.5.0", available: true });
  });
});

describe("checkForUpdate offline and toggle", () => {
  it("returns undefined when offline without reading the cache", async () => {
    const options = makeOptions({ offline: true });
    const result = await checkForUpdate(options);

    expect(result).toBeUndefined();
    expect(options.fetch).not.toHaveBeenCalled();
    expect(options.readFile).not.toHaveBeenCalled();
    expect(options.writeFile).not.toHaveBeenCalled();
    expect(options.mkdir).not.toHaveBeenCalled();
  });

  it("returns undefined when the settings toggle is off without any IO", async () => {
    const options = makeOptions({ enabled: false });
    const result = await checkForUpdate(options);

    expect(result).toBeUndefined();
    expect(options.fetch).not.toHaveBeenCalled();
    expect(options.readFile).not.toHaveBeenCalled();
    expect(options.writeFile).not.toHaveBeenCalled();
    expect(options.mkdir).not.toHaveBeenCalled();
  });
});

describe("checkForUpdate registry failures", () => {
  it("returns undefined when the fetch throws", async () => {
    const options = makeOptions({
      fetch: vi.fn<RegistryFetch>(async () => {
        throw new Error("network down");
      }),
    });
    const result = await checkForUpdate(options);

    expect(result).toBeUndefined();
    expect(options.writeFile).not.toHaveBeenCalled();
  });

  it("returns undefined on a non-ok response", async () => {
    const options = makeOptions({
      fetch: vi.fn<RegistryFetch>(async () => ({ ok: false, json: async () => ({}) })),
    });
    const result = await checkForUpdate(options);

    expect(result).toBeUndefined();
    expect(options.writeFile).not.toHaveBeenCalled();
  });

  it("returns undefined when the registry version is not a string", async () => {
    const options = makeOptions({
      fetch: vi.fn<RegistryFetch>(async () => ({ ok: true, json: async () => ({ version: 42 }) })),
    });
    const result = await checkForUpdate(options);

    expect(result).toBeUndefined();
    expect(options.writeFile).not.toHaveBeenCalled();
  });

  it("returns undefined when the registry payload has no version", async () => {
    const options = makeOptions({
      fetch: vi.fn<RegistryFetch>(async () => ({ ok: true, json: async () => ({ distTags: {} }) })),
    });
    const result = await checkForUpdate(options);

    expect(result).toBeUndefined();
    expect(options.writeFile).not.toHaveBeenCalled();
  });

  it("returns undefined for an invalid version string without writing the cache", async () => {
    const options = makeOptions({
      fetch: vi.fn<RegistryFetch>(async () => ({
        ok: true,
        json: async () => ({ version: "not-a-version" }),
      })),
    });
    const result = await checkForUpdate(options);

    expect(result).toBeUndefined();
    expect(options.writeFile).not.toHaveBeenCalled();
    expect(options.mkdir).not.toHaveBeenCalled();
  });
});

describe("checkForUpdate cache writes", () => {
  it("writes the cache with the exact shape and the fresh checkedAt", async () => {
    const options = makeOptions();
    const result = await checkForUpdate(options);

    expect(result).toEqual({ latestVersion: "0.5.0", available: true });
    expect(options.writeFile).toHaveBeenCalledTimes(1);
    const [path, contents] = vi.mocked(options.writeFile).mock.calls[0];
    expect(path).toBe(CACHE_PATH);
    expect(JSON.parse(contents)).toEqual({ checkedAt: NOW, version: "0.5.0" });
  });

  it("creates the cache parent directory before the first write", async () => {
    const options = makeOptions();
    await checkForUpdate(options);

    expect(options.mkdir).toHaveBeenCalledTimes(1);
    expect(options.mkdir).toHaveBeenCalledWith(dirname(CACHE_PATH));
  });

  it("swallows a failed cache write and still reports the version", async () => {
    const options = makeOptions({
      mkdir: vi.fn<MkdirFn>(() => {
        throw new Error("read-only state dir");
      }),
    });
    const result = await checkForUpdate(options);

    expect(result).toEqual({ latestVersion: "0.5.0", available: true });
  });
});

describe("isUpdateAvailable", () => {
  const cases: ReadonlyArray<readonly [string, string, boolean]> = [
    ["0.4.0", "0.4.1", true],
    ["0.4.0", "0.4.0", false],
    ["0.4.0", "0.3.9", false],
    ["1.0.0", "0.9.9", false],
    ["v0.4.0", "v0.5.0", true],
    ["0.4.0", "garbage", false],
  ];

  it.each(cases)("compares %j against %j", (current, latest, expected) => {
    expect(isUpdateAvailable(current, latest)).toBe(expected);
  });
});
