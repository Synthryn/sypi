import { expect, it } from "vitest";
import {
  bytes,
  lenient,
  parseOpenai,
  parseShow,
  parseTags,
  readBody,
  tokens,
} from "../src/parse.ts";

it("reads the fields of an answer the host cut in the middle of a value", () => {
  const whole = JSON.stringify({ a: 1, list: [{ x: "}" }, { x: 'b"]' }, { x: "c" }], b: "tail" });
  const cut = whole.slice(0, whole.indexOf('{"x":"c"') + 3);
  const { fields, cut: where } = lenient(cut);
  expect(fields).toEqual({ a: 1, list: [{ x: "}" }, { x: 'b"]' }] });
  expect(where).toBe("list");
});

it("a listing cut at the size cap keeps the models that arrived whole", () => {
  const models = Array.from({ length: 5 }, (_, at) => ({ name: `m${at}:latest`, size: at + 1 }));
  const body = JSON.stringify({ models }).slice(0, 85);
  const read = readBody(body);
  expect(read.cut).toBe(true);
  expect(parseTags(read.fields).map((model) => model.name)).toEqual(["m0:latest", "m1:latest"]);
});

it("an uncut answer parses as it is", () => {
  expect(readBody('{"models":[]}')).toEqual({ fields: { models: [] }, cut: false });
});

it("context length comes from whichever architecture key the details carry", () => {
  const details = parseShow(
    JSON.stringify({ model_info: { "gemma3.context_length": 8192 }, capabilities: ["vision"] }),
  );
  expect(details).toMatchObject({ context: 8192, capabilities: ["vision"], cut: false });
});

it("reads an OpenAI-compatible listing with and without a meta block", () => {
  const [plain, rich] = parseOpenai({
    data: [
      { id: "a" },
      {
        id: "b",
        owned_by: "llamacpp",
        meta: { n_ctx_train: 4096, size: 5, n_params: 7_000_000_000 },
      },
    ],
  });
  expect(plain).toMatchObject({ name: "a", context: null, size: null });
  expect(rich).toMatchObject({
    name: "b",
    context: 4096,
    size: 5,
    params: "7.0B",
    server: "openai",
  });
});

it("sizes read in decimal or binary units and token counts in K", () => {
  expect(bytes(4_683_087_332, "decimal")).toBe("4.7 GB");
  expect(bytes(4_683_087_332, "binary")).toBe("4.4 GiB");
  expect(bytes(512, "decimal")).toBe("512 B");
  expect(tokens(131072)).toBe("128K");
  expect(tokens(4096)).toBe("4K");
  expect(tokens(32000)).toBe("32000");
});
