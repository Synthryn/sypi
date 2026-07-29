export function handle(input: string): void {
  console.log("handling", input);
  if (input === "") {
    console.log("empty input");
    return;
  }
  console.log("done", input.length);
}
