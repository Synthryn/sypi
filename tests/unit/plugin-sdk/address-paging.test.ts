import { expect, it } from "vitest";
import {
  ADDRESS_REPLY_MAX_BYTES,
  pageAddressText,
} from "../../../packages/plugin-sdk/src/addresses.ts";

const NOTICE = /\n\[reply cut: bytes (\d+)-(\d+) of (\d+); continue with \?offset=(\d+)/u;

function readAll(text: string): string[] {
  const pages: string[] = [];
  let query = "";
  for (let guard = 0; guard < 500; guard++) {
    const page = pageAddressText(text, query);
    const notice = NOTICE.exec(page);
    pages.push(notice ? page.slice(0, notice.index) : page);
    if (!notice) return pages;
    query = `x=1&offset=${notice[4]}`;
  }
  throw new Error("never ends");
}

it("returns text that fits unchanged", () => {
  expect(pageAddressText("héllo", "")).toBe("héllo");
});

it("reassembles a large multi-byte text exactly across pages, never splitting a character", () => {
  const text = "é€😀a".repeat(20_000);
  const pages = readAll(text);
  expect(pages.length).toBeGreaterThan(5);
  expect(pages.join("")).toBe(text);
  for (const page of pages)
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(ADDRESS_REPLY_MAX_BYTES);
});

it("keeps JSON-escaped pages within a frame", () => {
  const text = '"\n\u0001'.repeat(30_000);
  const pages = readAll(text);
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.join("")).toBe(text);
  for (const page of pages) expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(60_000);
});

it("refuses an offset past the end or inside a character, accepts the end", () => {
  expect(() => pageAddressText("abc", "offset=4")).toThrow(/past the end/u);
  expect(() => pageAddressText("é", "offset=1")).toThrow(/inside a character/u);
  expect(() => pageAddressText("abc", "offset=-1")).toThrow(/whole number/u);
  expect(pageAddressText("abc", "offset=3")).toBe("");
});

it("cuts a reply that cannot continue without naming an offset", () => {
  const page = pageAddressText("a".repeat(40_000), "offset=5", false);
  expect(page).toContain("[reply cut at about");
  expect(page).not.toContain("?offset=");
});
