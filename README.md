# arcane-docs-mcp

Servidor MCP para consultar a documentação do ArcaneMP (https://docs.arcane.mp).

O site (Astro/Starlight) não expõe JSON nem `llms.txt`. Por isso o `sync.mjs` lê o sitemap,
baixa as ~489 páginas, converte o conteúdo para Markdown e salva em `data/docs.json`.
O servidor consulta esse arquivo offline.

## Ferramentas

| Ferramenta    | O que faz |
|---------------|-----------|
| `search_docs` | Busca em texto completo (título, cabeçalhos, conteúdo). Filtro opcional `section`: `server`, `client` ou `guides`. |
| `get_page`    | Markdown de uma página, por caminho, URL ou título (`BasePlayer`). Suporta `offset`/`max_chars` para páginas longas. |
| `list_pages`  | Lista páginas por seção ou prefixo (ex.: `/reference/server/classes/`). |

## Deploy na VPS (Docker)

```bash
git clone <seu-repo> arcane-docs-mcp && cd arcane-docs-mcp
cp .env.example .env
echo "MCP_AUTH_TOKEN=$(openssl rand -hex 32)" > .env
docker compose up -d --build
curl http://localhost:3000/health
```

A documentação é baixada durante o build da imagem. Para atualizar:

```bash
docker compose build --no-cache && docker compose up -d
```

Endpoints:

- `POST /mcp`: MCP Streamable HTTP (stateless). Exige `Authorization: Bearer <MCP_AUTH_TOKEN>` se o token estiver definido.
- `GET /health`: status e data do último sync.

Recomendado: colocar atrás de um proxy reverso com HTTPS (Caddy/Nginx/Traefik) e não expor a porta 3000 diretamente.

Conectar o Claude Code ao servidor remoto:

```bash
claude mcp add --transport http arcane-docs https://SEU-DOMINIO/mcp \
  --header "Authorization: Bearer SEU_TOKEN"
```

## Uso local (stdio)

```bash
npm install
npm run sync
claude mcp add arcane-docs --scope user -- node /caminho/arcane-docs-mcp/server.mjs
```

Variáveis do modo HTTP: `MCP_TRANSPORT=http` (ou `--http`), `PORT` (3000), `HOST` (0.0.0.0), `MCP_AUTH_TOKEN`.
