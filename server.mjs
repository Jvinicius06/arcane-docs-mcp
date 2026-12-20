// Servidor MCP para consultar a documentação do ArcaneMP a partir de data/docs.json.
// Transportes: stdio (padrão) ou Streamable HTTP (MCP_TRANSPORT=http / --http).
// Importante: no modo stdio, stdout é o canal do protocolo — logs só em stderr.
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import MiniSearch from "minisearch";
import { z } from "zod";

const DATA_FILE = new URL("./data/docs.json", import.meta.url);
const SECTIONS = ["server", "client", "guides", "other"];

let data;
try {
  data = JSON.parse(await readFile(DATA_FILE, "utf8"));
} catch (err) {
  console.error(`[arcane-docs] Não foi possível ler data/docs.json (${err.message}). Rode "npm run sync".`);
  data = { pages: [], syncedAt: null };
}
const pages = data.pages;
const byPath = new Map(pages.map((p) => [p.path, p]));

const search = new MiniSearch({
  idField: "path",
  fields: ["title", "headings", "description", "markdown"],
  storeFields: ["path"],
  extractField: (doc, field) => (field === "headings" ? doc.headings.join(" ") : doc[field]),
  // Divide também camelCase/PascalCase (ex.: "BasePlayer" -> base, player)
  tokenize: (text) => {
    const raw = text.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
    const out = [];
    for (const t of raw) {
      out.push(t);
      const parts = t.split(/(?<=[a-z0-9])(?=[A-Z])|_/).filter(Boolean);
      if (parts.length > 1) out.push(...parts);
    }
    return out;
  },
  searchOptions: { boost: { title: 6, headings: 3, description: 1.5 }, prefix: true, fuzzy: 0.15 },
});
search.addAll(pages);
console.error(`[arcane-docs] ${pages.length} páginas carregadas (sync: ${data.syncedAt ?? "nunca"})`);

function normalizePath(input) {
  let p = input.trim();
  try {
    if (/^https?:\/\//.test(p)) p = new URL(p).pathname;
  } catch {}
  p = p.split("#")[0];
  if (!p.startsWith("/")) p = "/" + p;
  if (!p.endsWith("/")) p += "/";
  return p.toLowerCase();
}

function snippet(md, terms, len = 280) {
  const lower = md.toLowerCase();
  let idx = -1;
  for (const t of terms) {
    idx = lower.indexOf(t.toLowerCase());
    if (idx >= 0) break;
  }
  const start = Math.max(0, idx < 0 ? 0 : idx - 80);
  const s = md.slice(start, start + len).replace(/\s+/g, " ").trim();
  return (start > 0 ? "…" : "") + s + (start + len < md.length ? "…" : "");
}

const text = (t) => ({ content: [{ type: "text", text: t }] });
const noData = () =>
  text('Nenhum dado local. Rode "npm run sync" na pasta do arcane-docs-mcp e reinicie o servidor.');

function createServer() {
  const server = new McpServer({ name: "arcane-docs", version: "1.1.0" });

  server.registerTool(
    "search_docs",
    {
      title: "Buscar na documentação ArcaneMP",
      description:
        "Busca em texto completo na documentação do ArcaneMP (docs.arcane.mp): guias e API de scripting server/client " +
        "(classes, interfaces, globals, funções, type aliases). Retorna títulos, caminhos e trechos; use get_page para ler a página.",
      inputSchema: {
        query: z.string().min(1).describe("Termos de busca, ex.: 'setHealth', 'BasePlayer', 'spawn npc'"),
        section: z.enum(SECTIONS).optional().describe("Filtra por seção: server, client, guides"),
        limit: z.number().int().min(1).max(50).optional().describe("Máximo de resultados (padrão 10)"),
      },
    },
    async ({ query, section, limit = 10 }) => {
      if (!pages.length) return noData();
      const q = query.trim().toLowerCase();
      const results = search
        .search(query, section ? { filter: (r) => byPath.get(r.path)?.section === section } : undefined)
        .map((r) => ({ ...r, exact: byPath.get(r.path).title.toLowerCase() === q }))
        .sort((a, b) => b.exact - a.exact || b.score - a.score)
        .slice(0, limit);
      if (!results.length) return text(`Nenhum resultado para "${query}".`);
      const out = results.map((r, i) => {
        const p = byPath.get(r.path);
        return `${i + 1}. ${p.title} [${p.section}] — ${p.path}\n   ${snippet(p.markdown, r.terms)}`;
      });
      return text(out.join("\n\n"));
    }
  );

  server.registerTool(
    "get_page",
    {
      title: "Ler página da documentação",
      description:
        "Retorna o conteúdo em Markdown de uma página da documentação do ArcaneMP. Aceita o caminho " +
        "(ex.: /reference/server/classes/baseplayer/), a URL completa ou o título exato (ex.: 'BasePlayer').",
      inputSchema: {
        page: z.string().min(1).describe("Caminho, URL ou título da página"),
        section: z.enum(SECTIONS).optional().describe("Desempata títulos repetidos entre server/client"),
        offset: z.number().int().min(0).optional().describe("Caractere inicial, para páginas longas"),
        max_chars: z.number().int().min(500).max(200000).optional().describe("Máximo de caracteres (padrão 40000)"),
      },
    },
    async ({ page, section, offset = 0, max_chars = 40000 }) => {
      if (!pages.length) return noData();
      let p = byPath.get(normalizePath(page));
      if (!p) {
        const matches = pages.filter(
          (x) => x.title.toLowerCase() === page.trim().toLowerCase() && (!section || x.section === section)
        );
        if (matches.length === 1) p = matches[0];
        else if (matches.length > 1)
          return text(
            `Título ambíguo "${page}". Especifique section ou use um caminho:\n` +
              matches.map((m) => `- ${m.path} [${m.section}]`).join("\n")
          );
      }
      if (!p) return text(`Página "${page}" não encontrada. Use search_docs ou list_pages.`);
      const body = p.markdown.slice(offset, offset + max_chars);
      const end = offset + body.length;
      const more = end < p.markdown.length ? `\n\n[… truncado: ${end}/${p.markdown.length} caracteres. Chame de novo com offset=${end}]` : "";
      return text(`# ${p.title}\nFonte: ${p.url}\nSeção: ${p.section}\n\n${body}${more}`);
    }
  );

  server.registerTool(
    "list_pages",
    {
      title: "Listar páginas da documentação",
      description:
        "Lista páginas da documentação do ArcaneMP por seção e/ou prefixo de caminho " +
        "(ex.: prefix '/reference/server/classes/' lista todas as classes do servidor).",
      inputSchema: {
        section: z.enum(SECTIONS).optional(),
        prefix: z.string().optional().describe("Prefixo de caminho, ex.: /guides/players/"),
      },
    },
    async ({ section, prefix }) => {
      if (!pages.length) return noData();
      const pre = prefix ? normalizePath(prefix) : null;
      const list = pages.filter((p) => (!section || p.section === section) && (!pre || p.path.startsWith(pre)));
      if (!list.length) return text("Nenhuma página encontrada com esses filtros.");
      return text(`${list.length} páginas:\n` + list.map((p) => `- ${p.title} — ${p.path}`).join("\n"));
    }
  );
  return server;
}

// ---------------------------------------------------------------------------
// Transporte: stdio (padrão, uso local) ou HTTP (MCP_TRANSPORT=http ou --http)
// ---------------------------------------------------------------------------
const useHttp = process.argv.includes("--http") || process.env.MCP_TRANSPORT === "http";

if (!useHttp) {
  await createServer().connect(new StdioServerTransport());
} else {
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = process.env.HOST || "0.0.0.0";
  const TOKEN = process.env.MCP_AUTH_TOKEN || "";
  if (!TOKEN) console.error("[arcane-docs] AVISO: MCP_AUTH_TOKEN não definido — endpoint /mcp está aberto.");

  const sendJson = (res, status, obj) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(obj));
  };

  const readBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on("data", (c) => {
        size += c.length;
        if (size > 1_000_000) {
          reject(new Error("payload grande demais"));
          req.destroy();
        } else chunks.push(c);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });

  const httpServer = createHttpServer(async (req, res) => {
    const { pathname } = new URL(req.url, "http://localhost");

    if (pathname === "/health") {
      return sendJson(res, 200, { ok: true, pages: pages.length, syncedAt: data.syncedAt });
    }
    if (pathname !== "/mcp") return sendJson(res, 404, { error: "not found" });

    if (TOKEN) {
      const auth = req.headers.authorization || "";
      const given = Buffer.from(auth.startsWith("Bearer ") ? auth.slice(7) : "");
      const expected = Buffer.from(TOKEN);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        return sendJson(res, 401, { error: "unauthorized" });
      }
    }

    // Modo stateless: só POST; um servidor/transport novo por requisição.
    if (req.method !== "POST") {
      return sendJson(res, 405, { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
    }

    try {
      const raw = await readBody(req);
      const body = raw ? JSON.parse(raw) : undefined;
      const server = createServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        transport.close();
        server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      console.error("[arcane-docs] erro:", err);
      if (!res.headersSent) {
        sendJson(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: String(err.message || err) }, id: null });
      }
    }
  });

  httpServer.listen(PORT, HOST, () => console.error(`[arcane-docs] HTTP em http://${HOST}:${PORT}/mcp`));
}
