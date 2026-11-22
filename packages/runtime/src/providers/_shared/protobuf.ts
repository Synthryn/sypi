/**
 * The protobuf wire subset the Connect-speaking hosts need: varint, length-delimited and the two
 * fixed widths. Messages are written field by field and read as a flat list of fields; schemas
 * live with the provider that owns them, so a field number is only ever named next to its meaning.
 */
const TEXT = new TextEncoder();
const UTF8 = new TextDecoder("utf-8", { fatal: false });
const MAX_NESTING_BYTES = 64 * 1024 * 1024;

export class ProtoWriter {
  private readonly chunks: Uint8Array[] = [];
  private size = 0;

  private push(bytes: Uint8Array): this {
    this.size += bytes.length;
    if (this.size > MAX_NESTING_BYTES) throw new RangeError("protobuf message too large");
    this.chunks.push(bytes);
    return this;
  }

  private tag(field: number, wire: 0 | 1 | 2 | 5): this {
    return this.push(varintBytes(BigInt(field * 8 + wire)));
  }

  /** Unsigned or non-negative integer (also bool and enum). Zero is written: callers decide. */
  varint(field: number, value: number | bigint | boolean): this {
    this.tag(field, 0);
    return this.push(varintBytes(BigInt(typeof value === "boolean" ? Number(value) : value)));
  }

  bytes(field: number, value: Uint8Array): this {
    this.tag(field, 2);
    this.push(varintBytes(BigInt(value.length)));
    return this.push(value);
  }

  string(field: number, value: string): this {
    return this.bytes(field, TEXT.encode(value));
  }

  message(field: number, value: ProtoWriter): this {
    return this.bytes(field, value.finish());
  }

  double(field: number, value: number): this {
    this.tag(field, 1);
    const out = new Uint8Array(8);
    new DataView(out.buffer).setFloat64(0, value, true);
    return this.push(out);
  }

  float(field: number, value: number): this {
    this.tag(field, 5);
    const out = new Uint8Array(4);
    new DataView(out.buffer).setFloat32(0, value, true);
    return this.push(out);
  }

  finish(): Uint8Array {
    const out = new Uint8Array(this.size);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

export function varintBytes(value: bigint): Uint8Array {
  if (value < 0n) value = BigInt.asUintN(64, value);
  const out: number[] = [];
  while (value > 0x7fn) {
    out.push(Number(value & 0x7fn) | 0x80);
    value >>= 7n;
  }
  out.push(Number(value));
  return Uint8Array.from(out);
}

export interface ProtoField {
  readonly field: number;
  readonly wire: 0 | 1 | 2 | 5;
  /** Varint and fixed values; 0n for length-delimited fields. */
  readonly value: bigint;
  /** Payload of a length-delimited field; empty otherwise. */
  readonly bytes: Uint8Array;
}

const NO_BYTES = new Uint8Array(0);

/** Reads every field of one message; an unknown wire type or a truncated field is an error. */
export function readFields(buffer: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let offset = 0;
  const varint = (): bigint => {
    let result = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = buffer[offset++];
      if (byte === undefined) throw new RangeError("truncated protobuf varint");
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
    }
    throw new RangeError("protobuf varint too long");
  };
  while (offset < buffer.length) {
    const key = varint();
    const field = Number(key >> 3n);
    const wire = Number(key & 7n);
    if (field === 0) throw new RangeError("invalid protobuf field number");
    if (wire === 0) fields.push({ field, wire, value: varint(), bytes: NO_BYTES });
    else if (wire === 1 || wire === 5) {
      const width = wire === 1 ? 8 : 4;
      if (offset + width > buffer.length) throw new RangeError("truncated protobuf fixed field");
      let value = 0n;
      for (let index = width - 1; index >= 0; index--)
        value = (value << 8n) | BigInt(buffer[offset + index] ?? 0);
      offset += width;
      fields.push({ field, wire, value, bytes: NO_BYTES });
    } else if (wire === 2) {
      const length = Number(varint());
      if (length < 0 || offset + length > buffer.length)
        throw new RangeError("truncated protobuf field");
      fields.push({ field, wire, value: 0n, bytes: buffer.subarray(offset, offset + length) });
      offset += length;
    } else throw new RangeError("unsupported protobuf wire type");
  }
  return fields;
}

export const text = (field: ProtoField): string => UTF8.decode(field.bytes);
export const first = (fields: readonly ProtoField[], number: number): ProtoField | undefined =>
  fields.find((field) => field.field === number);
export const all = (fields: readonly ProtoField[], number: number): ProtoField[] =>
  fields.filter((field) => field.field === number);
export const textOf = (fields: readonly ProtoField[], number: number): string => {
  const field = first(fields, number);
  return field === undefined ? "" : text(field);
};
export const numberOf = (fields: readonly ProtoField[], number: number): number => {
  const field = first(fields, number);
  return field === undefined ? 0 : Number(field.value);
};
export function doubleOf(fields: readonly ProtoField[], number: number): number {
  const field = first(fields, number);
  if (field === undefined || field.wire !== 1) return 0;
  const out = new DataView(new ArrayBuffer(8));
  out.setBigUint64(0, field.value, true);
  return out.getFloat64(0, true);
}
