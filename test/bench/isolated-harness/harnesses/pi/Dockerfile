# Bare Pi host, zero jardopi extensions - the baseline the `jardopi` image is
# measured against. Same install as jardopi minus the `pi install` of the
# extension bundle, so the delta between the two rows is jardopi's own weight.
FROM jardopi-bench-base:latest

RUN npm install -g @earendil-works/pi-coding-agent@0.80.10

ENV HARNESS_ID=pi
