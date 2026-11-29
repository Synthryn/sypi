import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";
import { scopedChatHost } from "../_shared/scoped-host.ts";

const PLACEHOLDER = "https://snowflake-cortex.invalid/v1/chat/completions";

/** An account host under Snowflake's own domains; nothing else can receive the credential. */
const HOST =
  /^(?=.{1,253}$)[a-z0-9][a-z0-9-]{0,62}(?:\.[a-z0-9][a-z0-9-]{0,62})*\.snowflakecomputing\.(?:com|cn)$/u;

export const snowflakeCortexTransport = scopedChatHost({
  label: "Snowflake Cortex",
  placeholder: PLACEHOLDER,
  settings: { host: HOST },
  chatUrl: ({ host }) => `https://${host}/api/v2/cortex/v1/chat/completions`,
});

export const snowflakeCortexProvider = defineChatProvider({
  id: "snowflake-cortex",
  label: "Snowflake Cortex",
  endpoint: PLACEHOLDER,
  options: { service: "snowflake-cortex" },
  requires: ["route.host"],
  auth: { envKeys: ["SNOWFLAKE_API_TOKEN"], key: "required" },
  models: [
    builtInModel("claude-sonnet-4-5", { name: "Claude Sonnet 4.5" }),
    builtInModel("llama3.3-70b", { name: "Llama 3.3 70B" }),
  ],
  quirks: [
    "needs the account host (route.host, for example myorg-myaccount.snowflakecomputing.com)",
    "the key is a programmatic access token; the models offered depend on the account's region",
    "no model listing is read; type the Cortex model id",
  ],
});
