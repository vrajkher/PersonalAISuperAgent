FROM node:24-bookworm-slim
WORKDIR /app
RUN --mount=type=bind,target=/project --mount=type=secret,id=ca set -eu; \
    if [ -f /run/secrets/ca ]; then export PIP_CERT=/run/secrets/ca NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    cp -r /project/. .; \
    npm install -g pnpm@11.7.0; \
    pnpm install --frozen-lockfile; \
    node personal/build.mjs; \
    rm -rf node_modules /root/.local/share/pnpm /root/.npm; \
    scripts/install-harness; \
    rm -rf /root/.npm; \
    apt-get update; \
    apt-get install -y --no-install-recommends python3-venv gnupg tesseract-ocr-eng tesseract-ocr-guj tesseract-ocr fonts-noto-core libpango-1.0-0 libpangoft2-1.0-0 ca-certificates chromium; \
    rm -rf /var/lib/apt/lists/*; \
    python3 -m venv .venv; \
    .venv/bin/pip install --no-cache-dir -r services/documents/requirements.txt -r services/browser/requirements.txt; \
    chmod -R a+rX /app; mkdir /data; chown node:node /data; runuser -u node -- node personal/image-smoke.mjs
ENV RAJ_DSH_BIN=/app/.harness/node_modules/.bin/dsh RAJ_HOME=/data/raj RAJ_BIND=0.0.0.0 PORT=3090
USER node
CMD ["node","dist/server.mjs"]
