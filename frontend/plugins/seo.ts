import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build, type Plugin, type ResolvedConfig } from "vite";
import { BLOG_POSTS } from "../src/pages/blog/post-meta.ts";
import {
  DEFAULT_SEO,
  PAGE_SEO,
  SITE_URL,
  getHeadTags,
  type HeadTag,
  type PageSeo,
} from "../src/lib/seo/pages.ts";

const START_MARKER = "<!-- seo:start -->";
const END_MARKER = "<!-- seo:end -->";
const EMPTY_ROOT = '<div id="root"></div>';
const PRERENDER_ENTRY = "src/prerender.tsx";

/**
 * Build-time SEO output, driven by src/lib/seo/pages.ts:
 * - index.html gets the default title and description, and no canonical URL,
 *   since the host serves it for every route without a file of its own;
 * - every static route and blog post gets a copy at `<route>/index.html`
 *   with its own title, description, canonical and robots tags. The host
 *   serves these files ahead of the SPA rewrite, so crawlers and link
 *   previews that don't run JavaScript still see the right metadata;
 * - routes listed in src/prerender.tsx also get their page content rendered
 *   into #root of that file;
 * - every auction house item in the published catalog gets a
 *   `market/items/<id>/index.html` with its own title and canonical URL;
 * - sitemap.xml lists every indexable static page.
 *
 * It also makes `vite preview` serve `<route>/index.html` for `/route` the
 * way the production host does, so local Lighthouse runs see the same HTML.
 */
export function seoPlugin(): Plugin[] {
  return [seoBuildPlugin(), previewRouteFilesPlugin()];
}

function seoBuildPlugin(): Plugin {
  let config: ResolvedConfig;
  return {
    name: "cairn-seo",
    // The nested prerender build loads this config too; skip it there.
    apply: (userConfig, env) => env.command === "build" && !userConfig.build?.ssr,
    enforce: "post",
    configResolved(resolved) {
      config = resolved;
    },
    transformIndexHtml(html) {
      return withHeadTags(html, getHeadTags(DEFAULT_SEO, null));
    },
    async generateBundle(_options, bundle) {
      const index = bundle["index.html"];
      if (index?.type !== "asset" || typeof index.source !== "string") {
        this.error("index.html is missing from the bundle");
      }
      const staticPages = getStaticPages();
      const renderPage = await buildPrerenderer(config);
      for (const [path, seo] of staticPages) {
        let html = withHeadTags(index.source, getHeadTags(seo, path));
        const content = renderPage(path);
        if (content !== null) html = withRootContent(html, content);
        this.emitFile({ type: "asset", fileName: `${path.slice(1)}/index.html`, source: html });
      }

      const items = await loadItemCatalog(config).catch((error: unknown) => {
        this.warn(`Skipping market item pages: ${String(error)}`);
        return null;
      });
      for (const [id, item] of Object.entries(items ?? {})) {
        if (!/^\d+$/.test(id) || !item?.name) continue;
        const path = `/market/items/${id}`;
        this.emitFile({
          type: "asset",
          fileName: `${path.slice(1)}/index.html`,
          source: withHeadTags(index.source, getHeadTags(getMarketItemSeo(item.name), path)),
        });
      }

      this.emitFile({ type: "asset", fileName: "sitemap.xml", source: renderSitemap() });
    },
  };
}

/** Builds src/prerender.tsx for Node and returns its renderPage(). */
async function buildPrerenderer(config: ResolvedConfig): Promise<(path: string) => string | null> {
  const outDir = path.join(config.cacheDir, "prerender");
  await build({
    configFile: config.configFile,
    root: config.root,
    mode: config.mode,
    logLevel: "warn",
    build: {
      ssr: PRERENDER_ENTRY,
      outDir,
      emptyOutDir: true,
      copyPublicDir: false,
      minify: false,
      rolldownOptions: { output: { entryFileNames: "prerender.js" } },
    },
  });
  const url = pathToFileURL(path.join(outDir, "prerender.js"));
  url.searchParams.set("t", String(Date.now()));
  const mod = (await import(url.href)) as { renderPage(path: string): string | null };
  return mod.renderPage;
}

/**
 * The auction house item catalog (id -> item) the app reads at runtime: the
 * published one on R2 when VITE_PUBLIC_BUCKET_ORIGIN is set, else the local
 * public/auction bundle, if any.
 */
async function loadItemCatalog(
  config: ResolvedConfig,
): Promise<Record<string, { name?: string }> | null> {
  const origin = (config.env.VITE_PUBLIC_BUCKET_ORIGIN as string | undefined)?.replace(/\/+$/, "");
  if (!origin) {
    const file = path.join(config.publicDir, "auction", "items.json");
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  }
  const manifest = await fetchJson<{ version?: string }>(`${origin}/auction/manifest.json`);
  const version = manifest.version ? `?v=${encodeURIComponent(manifest.version)}` : "";
  return fetchJson(`${origin}/auction/items.json${version}`);
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Matches the title MarketItemPage sets once its data loads. */
function getMarketItemSeo(name: string): PageSeo {
  return {
    title: `${name} Price – Vintage Story Auction House`,
    description: `${name} on the Vintage Story TOPS auction house: price history, typical price, recent sales, rarity and trader availability.`,
  };
}

function withRootContent(html: string, content: string): string {
  if (!html.includes(EMPTY_ROOT)) {
    throw new Error(`index.html must contain ${EMPTY_ROOT}`);
  }
  return html.replace(EMPTY_ROOT, () => `<div id="root">${content}</div>`);
}

function previewRouteFilesPlugin(): Plugin {
  return {
    name: "cairn-seo-preview",
    apply: (_config, env) => Boolean(env.isPreview),
    configurePreviewServer(server) {
      const outDir = path.resolve(server.config.root, server.config.build.outDir);
      server.middlewares.use((req, _res, next) => {
        const url = req.url ?? "/";
        const queryStart = url.indexOf("?");
        const pathname = queryStart === -1 ? url : url.slice(0, queryStart);
        const hasRouteFile =
          pathname !== "/" &&
          !pathname.endsWith("/") &&
          !path.extname(pathname) &&
          fs.existsSync(path.join(outDir, decodeURIComponent(pathname), "index.html"));
        if (hasRouteFile) {
          req.url = `${pathname}/${queryStart === -1 ? "" : url.slice(queryStart)}`;
        }
        next();
      });
    },
  };
}

function getStaticPages(): Array<[string, PageSeo]> {
  const blogPages = BLOG_POSTS.map((post): [string, PageSeo] => [
    `/blog/${post.slug}`,
    { title: post.translations.en.title, description: post.translations.en.excerpt },
  ]);
  return [...Object.entries(PAGE_SEO), ...blogPages];
}

function withHeadTags(html: string, tags: HeadTag[]): string {
  const start = html.indexOf(START_MARKER);
  const end = html.indexOf(END_MARKER);
  if (start === -1 || end < start) {
    throw new Error(`index.html must contain ${START_MARKER} and ${END_MARKER}`);
  }
  const indent = "    ";
  const rendered = tags.map((tag) => indent + renderTag(tag)).join("\n");
  return `${html.slice(0, start + START_MARKER.length)}\n${rendered}\n${indent}${html.slice(end)}`;
}

function renderTag(tag: HeadTag): string {
  switch (tag.tag) {
    case "title":
      return `<title>${escapeHtml(tag.text)}</title>`;
    case "meta":
      return `<meta ${tag.attr}="${escapeHtml(tag.key)}" content="${escapeHtml(tag.content)}" />`;
    case "link":
      return `<link rel="${escapeHtml(tag.rel)}" href="${escapeHtml(tag.href)}" />`;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderSitemap(): string {
  const lastModified = new Map(BLOG_POSTS.map((post) => [`/blog/${post.slug}`, post.date]));
  const urls = getStaticPages()
    .filter(([, seo]) => !seo.noindex && !seo.canonicalPath)
    .map(([path]) => {
      const lastmod = lastModified.get(path);
      const lastmodTag = lastmod ? `\n    <lastmod>${lastmod}</lastmod>` : "";
      return `  <url>\n    <loc>${SITE_URL}${path}</loc>${lastmodTag}\n  </url>`;
    });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}
