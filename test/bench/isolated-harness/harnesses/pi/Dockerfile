# Bare Pi host, zero sypi extensions - the baseline the `sypi` image is
# measured against. Same install as sypi minus the `pi install` of the
# extension bundle, so the delta between the two rows is sypi's own weight.
FROM sypi-bench-base:latest

RUN npm install -g @earendil-works/pi-coding-agent@0.82.1

# Point the built-in openrouter provider at the capture proxy (see models.json).
# Config only - no extension - so this stays a genuinely bare host.
COPY harnesses/pi/models.json /root/.pi/agent/models.json

ENV HARNESS_ID=pi
