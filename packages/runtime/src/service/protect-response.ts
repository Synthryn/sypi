/** Keep token bytes out of adapter projections, even across split stream chunks. */
export function protectResponse(response: Response, secrets: string[]): Response {
  const patterns = secrets
    .flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)])
    .map((value) => Buffer.from(value));
  const retained = Math.max(...patterns.map((value) => value.length)) - 1;
  const headers = new Headers(response.headers);
  for (const [name, value] of headers)
    if (secrets.some((secret) => value.includes(secret))) headers.delete(name);
  let pending = Buffer.alloc(0);
  const guard = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      pending = Buffer.concat([pending, chunk]);
      if (patterns.some((pattern) => pending.includes(pattern)))
        throw new Error("Provider reflected credential bytes");
      const count = pending.length - retained;
      if (count > 0) {
        controller.enqueue(pending.subarray(0, count));
        pending = pending.subarray(count);
      }
    },
    flush(controller) {
      if (pending.length) controller.enqueue(pending);
    },
  });
  return new Response(response.body?.pipeThrough(guard) ?? null, {
    status: response.status,
    headers,
  });
}
