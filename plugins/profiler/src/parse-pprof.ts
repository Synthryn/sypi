import { gunzipSync } from "node:zlib";
import { ProfileError, Tree, type Profile, type Unit } from "./model.ts";

/** A protobuf message's fields: number to the values seen (integers, or byte ranges for nested data). */
type Fields = Map<number, (number | Uint8Array)[]>;

function varint(bytes: Uint8Array, at: { i: number }): number {
  let value = 0;
  for (let shift = 0; shift < 70; shift += 7) {
    const byte = bytes[at.i++];
    if (byte === undefined) throw new ProfileError("The pprof file is cut short.");
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return value;
  }
  throw new ProfileError("The pprof file is not valid.");
}

function read(bytes: Uint8Array): Fields {
  const fields: Fields = new Map();
  const at = { i: 0 };
  while (at.i < bytes.length) {
    const key = varint(bytes, at);
    const number = Math.floor(key / 8);
    const kind = key % 8;
    let value: number | Uint8Array;
    if (kind === 0) value = varint(bytes, at);
    else if (kind === 2) {
      const length = varint(bytes, at);
      if (at.i + length > bytes.length) throw new ProfileError("The pprof file is cut short.");
      value = bytes.subarray(at.i, at.i + length);
      at.i += length;
    } else if (kind === 1) {
      value = 0;
      at.i += 8;
    } else if (kind === 5) {
      value = 0;
      at.i += 4;
    } else throw new ProfileError("The pprof file is not valid.");
    const list = fields.get(number) ?? [];
    list.push(value);
    fields.set(number, list);
  }
  return fields;
}

const ints = (fields: Fields, number: number): number[] =>
  (fields.get(number) ?? []).flatMap((value) => {
    if (typeof value === "number") return [value];
    const out: number[] = [];
    const at = { i: 0 };
    while (at.i < value.length) out.push(varint(value, at));
    return out;
  });
const messages = (fields: Fields, number: number): Fields[] =>
  (fields.get(number) ?? []).flatMap((value) => (typeof value === "number" ? [] : [read(value)]));
const first = (fields: Fields, number: number): number => ints(fields, number)[0] ?? 0;

const SCALE: Readonly<Record<string, { unit: Unit; per: number }>> = {
  nanoseconds: { unit: "us", per: 1000 },
  microseconds: { unit: "us", per: 1 },
  milliseconds: { unit: "us", per: 0.001 },
  bytes: { unit: "bytes", per: 1 },
};

/**
 * A pprof profile (Go's `-cpuprofile`, `-memprofile`, `pprof.WriteHeapProfile`), gzip or plain. The
 * profile's default value is read: CPU time, or the bytes still in use for a heap profile.
 */
export function pprof(input: Uint8Array): Profile {
  const profile = read(input[0] === 0x1f && input[1] === 0x8b ? gunzipSync(input) : input);
  const text = (profile.get(6) ?? []).map((value) =>
    typeof value === "number" ? "" : new TextDecoder().decode(value),
  );
  const types = messages(profile, 1);
  const wanted = first(profile, 14);
  const named = wanted > 0 ? types.findIndex((type) => first(type, 1) === wanted) : -1;
  const slot = named >= 0 ? named : types.length - 1;
  if (slot < 0) throw new ProfileError("The pprof file has no sample types.");
  const scale = SCALE[text[first(types[slot] ?? new Map(), 2)] ?? ""] ?? {
    unit: "samples" as const,
    per: 1,
  };

  const functions = new Map<number, { name: string; where: string }>();
  for (const fn of messages(profile, 5)) {
    const file = text[first(fn, 4)] ?? "";
    functions.set(first(fn, 1), {
      name: text[first(fn, 2)] || "(unknown)",
      where: file === "" ? "" : first(fn, 5) > 0 ? `${file}:${first(fn, 5)}` : file,
    });
  }
  // A location can hold inlined calls: its lines go innermost first.
  const locations = new Map<number, { name: string; where: string }[]>();
  for (const location of messages(profile, 4)) {
    const lines = messages(location, 4).map(
      (line) => functions.get(first(line, 1)) ?? { name: "(unknown)", where: "" },
    );
    locations.set(
      first(location, 1),
      lines.length > 0 ? lines : [{ name: "(unknown)", where: "" }],
    );
  }

  const tree = new Tree();
  for (const sample of messages(profile, 2)) {
    const value = ints(sample, 2)[slot] ?? 0;
    const leafFirst = ints(sample, 1).flatMap((id) => locations.get(id) ?? []);
    tree.add(leafFirst.toReversed(), Math.round(value / scale.per));
  }
  return tree.finish(scale.unit);
}
