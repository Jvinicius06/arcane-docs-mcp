// Baixa todas as páginas de docs.arcane.mp (via sitemap), converte para Markdown
// e salva em data/docs.json para o servidor MCP consultar offline.
import { writeFile, mkdir } from "node:fs/promises";
import * as cheerio from "cheerio";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

const BASE = "https://docs.arcane.mp";
const OUT_DIR = new URL("./data/", import.meta.url);
const CONCURRENCY = 8;

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
});
turndown.use(gfm);
turndown.addRule("fencedWithLang", {
  filter: (node) => node.nodeName === "PRE",
  replacement: (_content, node) => {
    const lang = node.getAttribute("data-language") || "";
    const code = node.textContent.replace(/\n+$/, "");
    return `\n\n\`\`\`${lang === "plaintext" || lang === "text" ? "" : lang}\n${code}\n\`\`\`\n\n`;
  },
});

async function fetchText(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { "user-agent": "arcane-docs-mcp/1.0" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      if (i >= tries) throw new Error(`${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 500 * i));
    }
  }
}

async function getUrls() {
  const index = await fetchText(`${BASE}/sitemap-index.xml`);
  const sitemaps = [...index.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const urls = [];
  for (const sm of sitemaps) {
    const xml = await fetchText(sm);
    urls.push(...[...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
  }
  return [...new Set(urls)];
}

function sectionOf(path) {
  if (path.startsWith("/reference/server/")) return "server";
  if (path.startsWith("/reference/client/")) return "client";
  if (path.startsWith("/guides/")) return "guides";
  return "other";
}

function convert(url, html) {
  const $ = cheerio.load(html);
  const path = new URL(url).pathname;
  const title = $("h1#_top").first().text().trim() || $("title").text().trim();
  const description = $('meta[name="description"]').attr("content") || "";
  const content = $(".sl-markdown-content").first();

  // Limpeza: ícones/âncoras, botões de copiar, elementos ignorados pela busca
  content.find(".sl-anchor-link, .copy, svg, script, link, style, [data-pagefind-ignore]").remove();
  // Títulos: desembrulha o wrapper do Starlight
  content.find(".sl-heading-wrapper").each((_, el) => {
    const h = $(el).find("h1,h2,h3,h4,h5,h6").first();
    $(el).replaceWith(h);
  });
  // Blocos de código Expressive Code: uma linha por .ec-line
  content.find("pre").each((_, el) => {
    const pre = $(el);
    const lines = pre.find(".ec-line");
    const code = lines.length ? lines.map((_, l) => $(l).text()).get().join("\n") : pre.text();
    const lang = pre.attr("data-language") || "";
    pre.replaceWith($("<pre>").attr("data-language", lang).text(code));
  });
  content.find("figcaption").each((_, el) => {
    const t = $(el).text().trim();
    if (t) $(el).replaceWith($("<p>").append($("<em>").text(t)));
    else $(el).remove();
  });
  // Links relativos -> caminhos absolutos do site
  content.find("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    try {
      const abs = new URL(href, url);
      if (abs.origin === BASE) $(el).attr("href", abs.pathname + abs.hash);
    } catch {}
  });

  const headings = content
    .find("h2,h3,h4")
    .map((_, h) => $(h).text().trim())
    .get();
  const markdown = turndown.turndown(content.html() || "").replace(/\n{3,}/g, "\n\n").trim();

  return { path, url, section: sectionOf(path), title, description, headings, markdown };
}

async function main() {
  const urls = await getUrls();
  console.log(`Sitemap: ${urls.length} páginas`);
  const pages = [];
  const failed = [];
  let next = 0;
  let done = 0;

  async function worker() {
    while (next < urls.length) {
      const url = urls[next++];
      try {
        pages.push(convert(url, await fetchText(url)));
      } catch (err) {
        failed.push(String(err.message || err));
      }
      if (++done % 50 === 0) console.log(`  ${done}/${urls.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  pages.sort((a, b) => a.path.localeCompare(b.path));
  await mkdir(OUT_DIR, { recursive: true });
  const data = { source: BASE, syncedAt: new Date().toISOString(), pages };
  await writeFile(new URL("docs.json", OUT_DIR), JSON.stringify(data));

  const counts = pages.reduce((acc, p) => ((acc[p.section] = (acc[p.section] || 0) + 1), acc), {});
  console.log(`Salvo data/docs.json: ${pages.length} páginas`, counts);
  if (failed.length) {
    console.error(`${failed.length} falhas:\n  ${failed.join("\n  ")}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
