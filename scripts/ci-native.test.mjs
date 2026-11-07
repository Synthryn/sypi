import assert from "node:assert/strict";
import test from "node:test";
import { verifyElf } from "./ci-native.mjs";

void test("accepts the Linux x86_64 ELF format and rejects Mach-O and other machines", () => {
  const header = Buffer.alloc(64);
  header.write("7f454c46", 0, "hex");
  header[4] = 2;
  header[5] = 1;
  header.writeUInt16LE(3, 16);
  header.writeUInt16LE(62, 18);
  assert.doesNotThrow(() => verifyElf(header));
  header.writeUInt16LE(183, 18);
  assert.throws(() => verifyElf(header), /ELF64/);
  assert.throws(() => verifyElf(Buffer.from("cffaedfe", "hex")), /ELF64/);
});
