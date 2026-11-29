import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";
import { scopedChatHost } from "../_shared/scoped-host.ts";

const PLACEHOLDER = "https://bedrock-mantle.invalid/v1/chat/completions";

/** An AWS region name such as us-east-1 or ap-southeast-2. */
const REGION = /^[a-z]{2}(?:-[a-z]+)+-[0-9]$/u;

export const bedrockMantleTransport = scopedChatHost({
  label: "Bedrock Mantle",
  placeholder: PLACEHOLDER,
  settings: { region: REGION },
  chatUrl: ({ region }) => `https://bedrock-mantle.${region}.api.aws/v1/chat/completions`,
  modelsUrl: ({ region }) => `https://bedrock-mantle.${region}.api.aws/v1/models`,
});

/** Bedrock's OpenAI-compatible endpoint, keyed by a Bedrock API key; the Converse route stays separate. */
export const bedrockMantleProvider = defineChatProvider({
  id: "bedrock-mantle",
  label: "Amazon Bedrock Mantle",
  endpoint: PLACEHOLDER,
  options: { service: "bedrock-mantle" },
  requires: ["route.region"],
  auth: { envKeys: ["AWS_BEARER_TOKEN_BEDROCK"], key: "required" },
  models: [
    builtInModel("openai.gpt-oss-120b", { name: "GPT-OSS 120B" }),
    builtInModel("openai.gpt-oss-20b", { name: "GPT-OSS 20B" }),
  ],
  quirks: [
    "needs the AWS region (route.region, for example us-east-1); requests go to bedrock-mantle.<region>.api.aws",
    "the key is a Bedrock API key; IAM roles and SigV4 stay with the Bedrock Converse provider",
  ],
});
