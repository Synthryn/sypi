import { crc32, deflateRawSync, deflateSync } from "node:zlib";

/** A small PDF: page 1 plain Helvetica text lines, page 2 compressed with a ToUnicode font, inside an object stream. */
export function samplePdf(): Buffer {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  const page1 =
    "BT /F1 12 Tf 72 700 Td (Hello \\(PDF\\) world) Tj 0 -14 Td [(Second) -300 (line)] TJ ET";
  const page2 = deflateSync(
    Buffer.from("BT /F2 12 Tf 72 700 Td <0102030304> Tj ET", "latin1"),
  ).toString("latin1");
  const cmap =
    "begincmap 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <01> <0043> <02> <0061> endbfchar 1 beginbfrange <03> <04> <0062> endbfrange endcmap";
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /Resources << /Font << /F1 7 0 R >> >> >>");
  add("<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>");
  add("<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Resources << /Font << /F2 8 0 R >> >> >>");
  add(`<< /Length ${page1.length} >>\nstream\n${page1}\nendstream`);
  add(`<< /Length ${page2.length} /Filter /FlateDecode >>\nstream\n${page2}\nendstream`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Custom /ToUnicode 9 0 R >>");
  add(`<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`);
  add("<< /Title (Quarterly \\(draft\\)) /Author <FEFF004100640061> /Producer (fixture) >>");
  let body = "%PDF-1.4\n";
  objects.forEach((object, index) => {
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  body += "trailer\n<< /Root 1 0 R /Info 10 0 R /Size 11 >>\n%%EOF\n";
  return Buffer.from(body, "latin1");
}

/** A PDF whose page tree lives in an object stream, as modern producers write it. */
export function objectStreamPdf(): Buffer {
  const inner = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 << /Subtype /Type1 >> >> >> >>",
  ];
  let offset = 0;
  const header = inner
    .map((o, i) => {
      const entry = `${i + 1} ${offset} `;
      offset += o.length + 1;
      return entry;
    })
    .join("");
  const stream = deflateSync(Buffer.from(`${header}${inner.join("\n")}`, "latin1")).toString(
    "latin1",
  );
  const text = "BT /F1 12 Tf 10 10 Td (From object stream) Tj ET";
  return Buffer.from(
    `%PDF-1.5\n5 0 obj\n<< /Type /ObjStm /N 3 /First ${header.length} /Filter /FlateDecode /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n4 0 obj\n<< /Length ${text.length} >>\nstream\n${text}\nendstream\nendobj\n%%EOF\n`,
    "latin1",
  );
}

export interface ZipFile {
  readonly name: string;
  readonly data: Buffer;
  readonly deflate?: boolean;
}

export function makeZip(files: readonly ZipFile[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const packed = file.deflate ? deflateRawSync(file.data) : file.data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(file.deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc32(file.data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x800, 8);
    entry.writeUInt16LE(file.deflate ? 8 : 0, 10);
    entry.writeUInt32LE(crc32(file.data), 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(file.data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    central.push(entry, name);
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** The same archive as `makeZip` written the zip64 way: wide sizes and offsets in extra fields, a zip64 end record and its locator. */
export function makeZip64(files: readonly ZipFile[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const packed = file.deflate ? deflateRawSync(file.data) : file.data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(45, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(file.deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc32(file.data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const wide = Buffer.alloc(28);
    wide.writeUInt16LE(1, 0);
    wide.writeUInt16LE(24, 2);
    wide.writeBigUInt64LE(BigInt(file.data.length), 4);
    wide.writeBigUInt64LE(BigInt(packed.length), 12);
    wide.writeBigUInt64LE(BigInt(offset), 20);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(45, 4);
    entry.writeUInt16LE(45, 6);
    entry.writeUInt16LE(0x800, 8);
    entry.writeUInt16LE(file.deflate ? 8 : 0, 10);
    entry.writeUInt32LE(crc32(file.data), 16);
    entry.writeUInt32LE(0xffffffff, 20);
    entry.writeUInt32LE(0xffffffff, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt16LE(wide.length, 30);
    entry.writeUInt32LE(0xffffffff, 42);
    locals.push(local, name, packed);
    central.push(entry, name, wide);
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const wideEnd = Buffer.alloc(56);
  wideEnd.writeUInt32LE(0x06064b50, 0);
  wideEnd.writeBigUInt64LE(44n, 4);
  wideEnd.writeUInt16LE(45, 12);
  wideEnd.writeUInt16LE(45, 14);
  wideEnd.writeBigUInt64LE(BigInt(files.length), 24);
  wideEnd.writeBigUInt64LE(BigInt(files.length), 32);
  wideEnd.writeBigUInt64LE(BigInt(directory.length), 40);
  wideEnd.writeBigUInt64LE(BigInt(offset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(offset + directory.length), 8);
  locator.writeUInt32LE(1, 16);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0xffff, 8);
  end.writeUInt16LE(0xffff, 10);
  end.writeUInt32LE(0xffffffff, 12);
  end.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([...locals, directory, wideEnd, locator, end]);
}

/** A tar header block for `name` (checksum included) claiming `size` bytes of body, as an attacker may write it. */
export function tarHeader(name: string, size: number | string, type = "0"): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write("0000644\0", 100);
  header.write(typeof size === "number" ? `${size.toString(8).padStart(11, "0")}\0` : size, 124);
  header.write(type, 156);
  header.write("ustar\0", 257);
  header.write("        ", 148);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return header;
}
