/** One stream's capture: the first half of the cap and a rolling last half, so a flood keeps its start and its end. */
export class StreamCapture {
  readonly #head: Buffer[] = [];
  readonly #tail: Buffer[] = [];
  #headBytes = 0;
  #tailBytes = 0;
  #dropped = 0;
  readonly #headCap: number;
  readonly #tailCap: number;

  constructor(cap: number) {
    this.#headCap = Math.ceil(cap / 2);
    this.#tailCap = cap - this.#headCap;
  }

  get truncated(): boolean {
    return this.#dropped > 0;
  }

  push(chunk: Buffer): void {
    const head = chunk.subarray(0, Math.max(0, this.#headCap - this.#headBytes));
    if (head.length > 0) {
      this.#head.push(Buffer.from(head));
      this.#headBytes += head.length;
    }
    const rest = chunk.subarray(head.length);
    if (rest.length === 0) return;
    this.#tail.push(Buffer.from(rest));
    this.#tailBytes += rest.length;
    while (this.#tailBytes > this.#tailCap) {
      const first = this.#tail[0] as Buffer;
      const drop = Math.min(first.length, this.#tailBytes - this.#tailCap);
      this.#dropped += drop;
      this.#tailBytes -= drop;
      if (drop === first.length) this.#tail.shift();
      else this.#tail[0] = first.subarray(drop);
    }
  }

  bytes(): Buffer {
    const marker =
      this.#dropped > 0 && this.#tailCap > 0
        ? [Buffer.from(`\n[output truncated: ${this.#dropped} bytes omitted]\n`)]
        : [];
    return Buffer.concat([...this.#head, ...marker, ...this.#tail]);
  }
}
