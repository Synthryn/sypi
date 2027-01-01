/** A refusal that trying again does not cure: it stays until somebody changes something. */
export class LastingFailure extends Error {
  override readonly name = "LastingFailure";
}
