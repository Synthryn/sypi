setInterval(() => {
  globalThis.ticks = (globalThis.ticks ?? 0) + 1;
}, 10);
process.stdout.write("loop started\n");
