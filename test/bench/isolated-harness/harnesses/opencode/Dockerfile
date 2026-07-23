# opencode. Build context = isolated-harness dir. Global config routes to a
# custom OpenRouter provider (opencode has no built-in one).
FROM jardopi-bench-base:latest

RUN npm install -g opencode-ai
COPY harnesses/opencode/opencode.json /root/.config/opencode/opencode.json

ENV HARNESS_ID=opencode
