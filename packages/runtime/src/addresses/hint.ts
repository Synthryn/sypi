/** Appended to the `read` tool's description in every dialect: how the model learns addresses exist. */
export const ADDRESS_HINT =
  " Any path may end in line selectors (:5, :5-9, :10+20, :50-, :-30 last 30, lists :1-12,40,-15) and :raw (verbatim, :raw:5-9 or :5-9:raw); JSON files take ?q=.a[0]&offset=&limit=; SQLite files list tables (db:table?limit=&offset=&where=&order=, db?q=SELECT ...); zip/tar/tar.gz list entries and read one (a.zip:inner/path). A path starting with @ is a meta address (search takes them too; read @help for the kinds); @./name is a file called like one.";

/** The run's instructions followed by the kinds of address it can use (absent when the run has none). */
export const withAddresses = (instructions: string, addresses: string | undefined): string =>
  addresses === undefined || addresses === ""
    ? instructions
    : instructions === ""
      ? addresses
      : `${instructions}\n\n${addresses}`;
