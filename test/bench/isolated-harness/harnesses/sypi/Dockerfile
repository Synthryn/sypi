# jardopi (Pi + all extensions), installed the way a real user gets it:
# `pi install git:github.com/jardo5/jardopi`. This tests the DISTRIBUTED
# product on master, not the local working tree, and needs no repo-root build
# context. The full extension bundle loads, so the TUI-open number reflects
# jardopi's real launch weight vs the bare `pi` row.
#
# If the repo is private, pass a GitHub token as a BuildKit secret (kept OUT of
# image layers): run-all.sh forwards $GH_TOKEN when set. Public repo needs none.
FROM jardopi-bench-base:latest

RUN npm install -g @earendil-works/pi-coding-agent@0.80.10

RUN --mount=type=secret,id=gh_token \
    sh -c 'T=$(cat /run/secrets/gh_token 2>/dev/null || true); \
      if [ -n "$T" ]; then git config --global url."https://$T@github.com/".insteadOf "https://github.com/"; fi; \
      pi install git:github.com/jardo5/jardopi --no-approve; \
      rc=$?; \
      git config --global --remove-section url."https://$T@github.com/" 2>/dev/null || true; \
      exit $rc'

# Same capture-proxy routing as the bare `pi` row, so the two are measured by
# one instrument and the delta between them is jardopi's own weight, not a
# difference in who counted the tokens.
COPY harnesses/jardopi/models.json /root/.pi/agent/models.json

ENV HARNESS_ID=jardopi
