FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY sync.mjs server.mjs ./

# Baixa a documentação durante o build: a imagem já sai com data/docs.json.
# Para atualizar a doc, rebuild com: docker compose build --no-cache && docker compose up -d
RUN node sync.mjs

ENV MCP_TRANSPORT=http \
    HOST=0.0.0.0 \
    PORT=3000

EXPOSE 3000
USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "server.mjs"]
