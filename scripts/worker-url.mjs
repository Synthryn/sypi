// A module that starts a worker with `new URL("./worker.ts", import.meta.url)` finds the file next
// to itself. Bundled into a chunk, that sibling no longer exists, so this rolldown plugin emits the
// worker as a file of its own and points the URL at wherever the bundle put it.
export function workerUrl({ module, worker, fileName }) {
  const source = `new URL("./${worker.split("/").pop()}", import.meta.url)`;
  return {
    name: "worker-url",
    transform(code, id) {
      if (id !== module) return null;
      if (code.split(source).length !== 2) throw new Error(`${module}: expected one ${source}`);
      const ref = this.emitFile({ type: "chunk", id: worker, fileName });
      return {
        code: code.replace(source, `new URL(import.meta.ROLLUP_FILE_URL_${ref})`),
        map: null,
      };
    },
  };
}
