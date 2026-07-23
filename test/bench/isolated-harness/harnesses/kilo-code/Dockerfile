# Kilo Code standalone CLI (`kilo`). It has a headless `kilo run --auto` mode
# and claims 500+ models. PROVISIONAL: the npm package name and how it routes
# to OpenRouter (env vs config) are unverified on this machine - calibrate on
# first run; if the package name is wrong the build fails and run-all skips it.
FROM jardopi-bench-base:latest

RUN npm install -g @kilocode/cli
COPY harnesses/kilo-code/kilo.json /root/.config/kilo/kilo.json

ENV HARNESS_ID=kilo-code
