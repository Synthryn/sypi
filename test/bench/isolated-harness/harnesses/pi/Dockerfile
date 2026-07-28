# Bare Pi host, zero sypi extensions - the baseline the `sypi` image is
# measured against. Same install as sypi minus the `pi install` of the
# extension bundle, so the delta between the two rows is sypi's own weight.
FROM sypi-bench-base:latest

# Pinned in harnesses.json and passed by run-all.sh. A default here would let
# a stale version build silently when the arg is not forwarded.
ARG UPSTREAM_HOST_VERSION
RUN test -n "$UPSTREAM_HOST_VERSION" \
    && npm install -g @earendil-works/pi-coding-agent@"$UPSTREAM_HOST_VERSION"

# Point the built-in openrouter provider at the capture proxy (see models.json).
# Config only - no extension - so this stays a genuinely bare host.
COPY harnesses/pi/models.json /root/.pi/agent/models.json

ENV HARNESS_ID=pi
