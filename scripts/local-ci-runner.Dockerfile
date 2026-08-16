# Runner image for `npm run ci:local` (see "Local CI" in CONTRIBUTING.md).
#
# GitHub's ubuntu-latest runner executes jobs as an unprivileged user that
# holds passwordless sudo. The act base image only offers root, which
# bypasses permission bits (mode-000 files readable, read-only files
# writable) and lets tests that provoke permission errors pass or fail
# wrongly. Its built-in `ubuntu` user (uid 1000) is unprivileged but lacks
# the sudo rule the workflow's apt step needs, so grant it here; .actrc
# starts the job container with `--user 1000:1000`.
FROM ghcr.io/catthehacker/ubuntu:act-latest@sha256:c6b8a5de2325d50a67c5bdf15160948317bde0641b96fe1f4e256f0e700cbfbf
RUN echo 'ubuntu ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/ubuntu \
  && chmod 0440 /etc/sudoers.d/ubuntu
