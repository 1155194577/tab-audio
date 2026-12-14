FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip python3-venv git ca-certificates curl procps \
  && rm -rf /var/lib/apt/lists/*
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false PIP_BREAK_SYSTEM_PACKAGES=1 \
  PATH=/home/node/.local/bin:$PATH CI=1 NO_COLOR=1
COPY --chown=node:node starter /opt/starter
USER node
RUN cd /opt/starter && npm install --no-progress
WORKDIR /home/node/project
CMD ["sleep", "infinity"]
