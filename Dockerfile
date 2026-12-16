FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY src/ src/
COPY personal/ personal/
RUN --mount=type=secret,id=ca if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi && npm install -g pnpm@11.7.0 && pnpm install --frozen-lockfile && node personal/build.mjs && rm -rf node_modules /root/.local/share/pnpm /root/.npm
FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/dist dist
RUN --mount=type=bind,target=/project cp -r /project/skills /project/prompts /project/package.json /project/LICENSE /project/services . && chown -R node:node /app
RUN --mount=type=secret,id=ca if [ -f /run/secrets/ca ]; then export PIP_CERT=/run/secrets/ca; fi && apt-get update && apt-get install -y --no-install-recommends python3-venv tesseract-ocr-eng tesseract-ocr-guj tesseract-ocr fonts-noto-core libpango-1.0-0 libpangoft2-1.0-0 ca-certificates && rm -rf /var/lib/apt/lists/* && mkdir /data && chown node:node /data && python3 -m venv .venv && .venv/bin/pip install --no-cache-dir -r services/documents/requirements.txt
ENV RAJ_HOME=/data/raj RAJ_BIND=0.0.0.0 PORT=3090
USER node
CMD ["node","dist/server.mjs"]
