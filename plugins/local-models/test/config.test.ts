import { expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { destinationFor } from "../src/host.ts";
import { settings } from "./helpers.ts";

it("a package without settings has defaults, Ollama on its usual port and no destinations", () => {
  expect(configuration(null)).toMatchObject({
    destinations: [],
    ollamaUrl: "http://localhost:11434/",
    openaiUrl: "",
    tableRows: 20,
  });
});

it("refuses unknown keys, bad values and servers that are not on this machine", () => {
  expect(() => configuration({ nope: 1 })).toThrow("unknown nope");
  expect(() => configuration({ tableRows: 65 })).toThrow(
    "tableRows must be a whole number from 1 to 64",
  );
  expect(() => configuration({ statusMemory: "yes" })).toThrow("true or false");
  expect(() => configuration({ sortBy: "age" })).toThrow("sortBy must be one of");
  expect(() => configuration({ ollamaUrl: "http://example.org:11434" })).toThrow("on this machine");
  expect(() => configuration({ openaiUrl: "ftp://localhost/v1" })).toThrow("on this machine");
  expect(() => configuration({ destinations: [{ method: "GET" }] })).toThrow("destinationId");
});

it("server addresses keep a trailing slash so request paths join onto them", () => {
  expect(configuration({ openaiUrl: "http://localhost:1234/v1" }).openaiUrl).toBe(
    "http://localhost:1234/v1/",
  );
  expect(configuration({ ollamaUrl: "" }).ollamaUrl).toBe("");
});

it("a request goes through the destination of its own method that covers the address", () => {
  const config = configuration(settings("http://127.0.0.1:11434/"));
  expect(destinationFor(config, "DELETE", "http://127.0.0.1:11434/api/delete").destinationId).toBe(
    "lm-delete",
  );
  expect(() => destinationFor(config, "PUT", "http://127.0.0.1:11434/x")).toThrow(
    "Connect an HTTP API",
  );
  expect(() => destinationFor(config, "GET", "http://127.0.0.1:9999/x")).toThrow(
    "No GET destination covers",
  );
});
