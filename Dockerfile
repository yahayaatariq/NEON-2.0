# NeonSquad 2.0 backend — zero npm dependencies, Node 24 built-in SQLite.
FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=4173 \
    HOST=0.0.0.0 \
    NEONSQUAD_DB=/data/neonsquad.db \
    NEONSQUAD_SECURE_COOKIES=1

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY docs ./docs

# Persistent database lives on a mounted volume at /data (see DEPLOY.md).
RUN mkdir -p /data && chown -R node:node /app /data
VOLUME ["/data"]
USER node

EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4173)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.mjs"]
