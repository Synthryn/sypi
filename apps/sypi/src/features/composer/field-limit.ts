/** The most text SyTUI's field holds, in bytes of UTF-8; it keeps only the beginning of a longer paste. */
export const FIELD_BYTES = 16_384;

export const fitsField = (text: string): boolean => Buffer.byteLength(text) <= FIELD_BYTES;
