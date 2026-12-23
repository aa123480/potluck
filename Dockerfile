FROM node:22-alpine
WORKDIR /app
COPY package.json server.mjs ./
COPY public ./public
RUN mkdir /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=4321 POTLUCK_DATA=/data
VOLUME /data
CMD ["node", "server.mjs"]
