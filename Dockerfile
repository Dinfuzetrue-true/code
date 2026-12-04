FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY redirect.js motivation.js ./
COPY public ./public
COPY signs ./signs
RUN mkdir /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8080 STATE_FILE=/data/state.json BASE_PATH=/motivation
VOLUME /data
EXPOSE 8080
CMD ["node", "redirect.js"]
