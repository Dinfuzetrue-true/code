FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js ./
COPY public ./public
USER node
ENV HOST=0.0.0.0 PORT=8080 BASE_PATH=/motivation
EXPOSE 8080
CMD ["node", "server.js"]
