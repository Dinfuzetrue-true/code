FROM node:22-alpine
WORKDIR /app
COPY redirect.js .
RUN mkdir /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8080 STATE_FILE=/data/state.json
VOLUME /data
EXPOSE 8080
CMD ["node", "redirect.js"]
