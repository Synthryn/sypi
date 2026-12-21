import type { CustomKind } from "./parse.ts";

/** What a `"preset"` entry of the providers file fills in; the entry's own fields win. */
export interface CustomPreset {
  readonly label: string;
  readonly kind: CustomKind;
  readonly url: string;
  /** The variable the key is read from; none for a self-hosted gateway that may run keyless. */
  readonly env?: string;
  /** A starting model id, used when the entry lists none. */
  readonly model: string;
}

/**
 * Small hosted gateways that speak a wire SyPi already has. Plain data: each one needs only the
 * route, the key variable and a starting model, so none earns a catalogue row of its own.
 */
export const CUSTOM_PRESETS: Readonly<Record<string, CustomPreset>> = {
  abliteration: {
    label: "Abliteration",
    kind: "responses-compatible",
    url: "https://api.abliteration.ai/v1/responses",
    env: "ABLITERATION_API_KEY",
    model: "abliterated-model",
  },
  arkanecloud: {
    label: "ArkaneCloud",
    kind: "openai-compatible",
    url: "https://console.arkanecloud.com/api/v2/chat/completions",
    env: "ARKANECLOUD_API_KEY",
    model: "deepseek-ai/DeepSeek-V4-Flash",
  },
  bifrost: {
    label: "Bifrost (self-hosted)",
    kind: "openai-compatible",
    url: "http://127.0.0.1:8080/v1/chat/completions",
    model: "anthropic/claude-opus-5-5",
  },
  "charm-hyper": {
    label: "Charm Hyper",
    kind: "openai-compatible",
    url: "https://hyper.charm.land/v1/chat/completions",
    env: "CHARM_HYPER_API_KEY",
    model: "glm-5.3",
  },
  // Claude ids use a Messages route and the rest of the roster a chat route; the preset starts on
  // the Responses route, and an entry can point `url` and `kind` elsewhere for other models.
  commandcode: {
    label: "Command Code",
    kind: "responses-compatible",
    url: "https://api.commandcode.ai/provider/v1/responses",
    env: "COMMAND_CODE_API_KEY",
    model: "gpt-5.5",
  },
  coralbricks: {
    label: "CoralBricks",
    kind: "openai-compatible",
    url: "https://inference.coralbricks.ai/v1/chat/completions",
    env: "CORAL_API_KEY",
    model: "glm-5.3-fast",
  },
  firepass: {
    label: "Fire Pass",
    kind: "openai-compatible",
    url: "https://api.fireworks.ai/inference/v1/chat/completions",
    env: "FIREPASS_API_KEY",
    model: "glm-5.2-fast",
  },
  helmcode: {
    label: "Helmcode",
    kind: "openai-compatible",
    url: "https://api.helmcode.com/v1/chat/completions",
    env: "HELMCODE_API_KEY",
    model: "deepseek-v4-flash",
  },
  otari: {
    label: "Otari",
    kind: "openai-compatible",
    url: "https://api.otari.ai/api/v1/chat/completions",
    env: "OTARI_API_KEY",
    model: "deepseek/deepseek-v4.1-flash",
  },
  // Sonar models: search-grounded chat, no tool calls.
  perplexity: {
    label: "Perplexity",
    kind: "openai-compatible",
    url: "https://api.perplexity.ai/chat/completions",
    env: "PERPLEXITY_API_KEY",
    model: "sonar-pro",
  },
  refuseless: {
    label: "Refuseless",
    kind: "openai-compatible",
    url: "https://api.refuseless.com/v1/chat/completions",
    env: "REFUSELESS_API_KEY",
    model: "glm-5.3-abliterated",
  },
  "singularityapi-dev": {
    label: "SingularityAPI",
    kind: "openai-compatible",
    url: "https://api.singularityapi.dev/v1/chat/completions",
    env: "SINGULARITYAPI_DEV_API_KEY",
    model: "deepseek-v4-flash",
  },
  "singularityapi-tech": {
    label: "SingularityAPI (reserved lanes)",
    kind: "openai-compatible",
    url: "https://api.singularityapi.tech/v1/chat/completions",
    env: "SINGULARITYAPI_TECH_API_KEY",
    model: "deepseek-ai/DeepSeek-V4.1-Flash",
  },
  "yolo-auto": {
    label: "Yolo-Auto",
    kind: "openai-compatible",
    url: "https://yolo-auto.com/v1/chat/completions",
    env: "YOLO_AUTO_API_KEY",
    model: "qwen3.8-27b",
  },
};
