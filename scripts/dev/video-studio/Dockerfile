ARG BASE_IMAGE=chord-e2e-runner:98712856311c
FROM ${BASE_IMAGE}

USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ffmpeg git fonts-jetbrains-mono fonts-inter \
 && rm -rf /var/lib/apt/lists/*

ARG VHS_VERSION=0.12.1
ARG TTYD_VERSION=1.7.7
RUN curl -fsSLo /usr/local/bin/ttyd "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.x86_64" \
 && chmod +x /usr/local/bin/ttyd \
 && curl -fsSLo /tmp/vhs.tar.gz "https://github.com/charmbracelet/vhs/releases/download/v${VHS_VERSION}/vhs_${VHS_VERSION}_Linux_x86_64.tar.gz" \
 && tar -xzf /tmp/vhs.tar.gz -C /tmp \
 && find /tmp -maxdepth 2 -name vhs -type f -exec mv {} /usr/local/bin/vhs \; \
 && chmod +x /usr/local/bin/vhs \
 && rm -rf /tmp/vhs*

ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
ENV NODE_PATH=/opt/studio/node_modules
RUN mkdir -p /opt/studio /opt/ms-playwright \
 && npm install --prefix /opt/studio playwright-core@1.64.1 \
 && /opt/studio/node_modules/.bin/playwright-core install chromium \
 && CHROME_BIN="$(find /opt/ms-playwright -name chrome -type f ! -path '*headless_shell*' | head -n1)" \
 && test -n "$CHROME_BIN" \
 && ln -sf "$CHROME_BIN" /usr/local/bin/chromium \
 && ln -sf "$CHROME_BIN" /usr/local/bin/google-chrome \
 && chmod -R a+rX /opt/studio /opt/ms-playwright

USER chord
WORKDIR /work
