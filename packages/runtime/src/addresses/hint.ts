/** Appended to the `read` tool's description in every dialect: how the model learns addresses exist. */
export const ADDRESS_HINT =
  " A path starting with @ is a meta address (search takes them too; read @help for the kinds); @./name is a file called like one.";

/** The run's instructions followed by the kinds of address it can use (absent when the run has none). */
export const withAddresses = (instructions: string, addresses: string | undefined): string =>
  addresses === undefined || addresses === ""
    ? instructions
    : instructions === ""
      ? addresses
      : `${instructions}\n\n${addresses}`;
