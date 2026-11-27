function add(a, b) {
  const sum = a + b;
  return sum;
}
const user = { name: "ada", tags: ["x", "y"], nested: { depth: 1 } };
let total = 0;
for (let i = 0; i < 3; i++) {
  total = add(total, i);
}
process.stdout.write(`total ${total} ${process.argv[2] ?? ""} ${user.name}\n`);
process.exitCode = 3;
