# Crush (Charm). Routes to OpenRouter/DeepSeek via a global crush.json provider
# block. PROVISIONAL: npm package name, config schema, and `crush run` headless
# flag unverified on this machine - calibrate on first run.
FROM jardopi-bench-base:latest

RUN npm install -g @charmland/crush
COPY harnesses/crush/crush.json /root/.config/crush/crush.json

ENV HARNESS_ID=crush
