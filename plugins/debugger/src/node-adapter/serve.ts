import { Decoder, encode } from "../wire.ts";
import { NodeAdapter, type Request } from "./adapter.ts";

/** Serves the adapter on a byte stream pair until the input ends; the program dies with it. */
export function serve(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  done: () => void,
): () => void {
  const adapter = new NodeAdapter((message) => output.write(encode(message)));
  const decoder = new Decoder();
  const end = () => {
    adapter.dispose();
    done();
  };
  input.on("data", (chunk) => {
    for (const message of decoder.push(Buffer.from(chunk as Uint8Array)))
      void adapter.handle(message as Request);
  });
  input.on("end", end);
  input.on("error", end);
  return end;
}
