# One container per business. Mount its folder at /data (config.json, auth/, state/) and pass WA_NUMBER etc.:
#   docker run -d --restart=always --user "$(id -u bot):$(id -g bot)" -v /srv/booking-bot/clients/nspa:/data \
#     --env-file /srv/booking-bot/clients/nspa/env booking-bot
# --user: the folder belongs to the bot user and is private (700), so the container must run as that user.
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY config.example.json ./
ENV CONFIG=/data/config.json AUTH_DIR=/data/auth STATE_DIR=/data/state
USER node
CMD ["node", "src/main.js"]
