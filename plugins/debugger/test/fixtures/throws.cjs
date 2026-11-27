function boom() {
  throw new Error("bad input");
}
try {
  boom();
} catch {
  process.stdout.write("caught\n");
}
boom();
