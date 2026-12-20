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

# Usa a mesma porta do servidor ($PORT), mesmo que o painel de deploy injete outra.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

CMD ["node", "server.mjs"]
