export function report(input: string): void {
  console.log("handling", input);
  if (input === "") {
    console.log("empty input");
    return;
  }
  console.log("done", input.length);
}
