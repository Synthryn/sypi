# Bare Pi host, zero jardopi extensions - the baseline the `jardopi` image is
# measured against. Same install as jardopi minus the `pi install` of the
# extension bundle, so the delta between the two rows is jardopi's own weight.
FROM jardopi-bench-base:latest

RUN npm install -g @earendil-works/pi-coding-agent@0.80.10

# Point the built-in openrouter provider at the capture proxy (see models.json).
# Config only - no extension - so this stays a genuinely bare host.
COPY harnesses/pi/models.json /root/.pi/agent/models.json

ENV HARNESS_ID=pi
