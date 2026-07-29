export function report(input: string): void {
  logger.debug("handling", input);
  if (input === "") {
    logger.debug("empty input");
    return;
  }
  logger.debug("done", input.length);
}
