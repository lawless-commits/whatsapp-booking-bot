# One container per business. Mount its folder at /data (config.json, auth/, state/) and pass WA_NUMBER etc.:
#   docker run -d --restart=always -v /srv/booking-bot/clients/nspa:/data --env-file /srv/booking-bot/clients/nspa/env booking-bot
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY config.example.json ./
ENV CONFIG=/data/config.json AUTH_DIR=/data/auth STATE_DIR=/data/state
USER node
CMD ["node", "src/main.js"]
