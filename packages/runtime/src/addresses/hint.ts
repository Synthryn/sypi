/** Appended to the `read` tool's description in every dialect: how the model learns addresses exist. */
export const ADDRESS_HINT =
  " Any path may end in line selectors (:5, :5-9, :10+20, :50-, :-30 last 30, lists :1-12,40,-15) and :raw (verbatim, :raw:5-9 or :5-9:raw); JSON files take a jq-style ?q=.a[0] or ?q=.items[] | select(.n > 1) | .id, paged with &offset=&limit=. A path starting with @ is a meta address (search takes them too; read @help for the kinds); @./name is a file called like one. A command output cut to its start and end names an @out/<call> that pages the whole of it (:N-M).";

/** The kinds of address a run can use (absent when it has none) placed before the run's instructions. */
export const withAddresses = (instructions: string, addresses: string | undefined): string =>
  addresses === undefined || addresses === ""
    ? instructions
    : instructions === ""
      ? addresses
      : `${addresses}\n\n${instructions}`;
