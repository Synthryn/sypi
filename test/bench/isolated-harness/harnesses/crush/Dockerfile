# Crush (Charm). Routes to OpenRouter/DeepSeek via a global crush.json provider
# block. VERIFIED live: crush 0.86.0 reads /root/.config/crush/crush.json from a
# foreign cwd with no XDG_CONFIG_HOME, sends stream_options.include_usage, and the
# capture proxy tees exact tokens/cost/cache. The custom provider is named "proxy"
# (not "openrouter") so the env-key-triggered built-in openrouter provider can't
# shadow it and route direct.
FROM jardopi-bench-base:latest

RUN npm install -g @charmland/crush
COPY harnesses/crush/crush.json /root/.config/crush/crush.json

ENV HARNESS_ID=crush
