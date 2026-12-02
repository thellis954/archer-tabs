// Regenerates web/llms.txt, llms-full.txt, robots.txt, and sitemap.xml from
// web/*.html plus tools/sitefiles.config.json. Updates the hash manifest and
// JSON-LD softwareVersion on index.html.
//
// Run: npm run site
// Check (no write): node tools/sitefiles.mjs --check

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, basename } from "node:path";

const ROOT = resolveRoot();
const WEB = join(ROOT, "web");
const CONFIG_PATH = join(ROOT, "tools/sitefiles.config.json");
const MANIFEST_PATH = join(ROOT, "tools/sitefiles.manifest.json");
const MANIFEST_VERSION = 1;

const CHECK = process.argv.includes("--check");
const STALE_MSG = "run npm run site";

function resolveRoot() {
  return dirname(dirname(fileURLToPath(import.meta.url)));
}

export function readJson(rel) {
  return JSON.parse(readFileSync(join(ROOT, rel), "utf8"));
}

export function isoDate(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

export function pageRoute(filename) {
  const base = basename(filename, ".html");
  return base === "index" ? "/" : `/${base}`;
}

export function pageUrl(siteUrl, filename) {
  const route = pageRoute(filename);
  return route === "/" ? `${siteUrl}/` : `${siteUrl}${route}`;
}

export function hashContent(text) {
  const normalized = text.replace(/\r\n/g, "\n");
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

const META =
  /<meta\s+name="([^"]+)"\s+content="([^"]*)"\s*\/?>/gi;
const META_REV =
  /<meta\s+content="([^"]*)"\s+name="([^"]+)"\s*\/?>/gi;

export function parseMeta(html) {
  const meta = {};
  for (const re of [META, META_REV]) {
    re.lastIndex = 0;
    for (const m of html.matchAll(re)) {
      const name = re === META ? m[1].toLowerCase() : m[2].toLowerCase();
      const content = re === META ? m[2] : m[1];
      meta[name] = content;
    }
  }
  return meta;
}

export function parseTitle(html) {
  const m = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  return m ? decodeEntities(m[1].trim()) : "";
}

export function isNoindex(html, meta) {
  const robots = (meta.robots || "").toLowerCase();
  return robots.includes("noindex");
}

export function extractMainHtml(html) {
  const m = html.match(/<main\b[^>]*\bid=["']main["'][^>]*>([\s\S]*?)<\/main>/i);
  return m ? m[1] : "";
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripTags(s) {
  return decodeEntities(s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

export function firstH1(html) {
  const main = extractMainHtml(html) || html;
  const m = main.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  return m ? stripTags(m[1]) : "";
}

/** Minimal HTML → Markdown for <main> content (dependency-free). */
export function htmlToMarkdown(fragment) {
  if (!fragment.trim()) return "";

  let src = fragment;
  src = src.replace(/<!--[\s\S]*?-->/g, "");
  src = src.replace(/<script[\s\S]*?<\/script>/gi, "");
  src = src.replace(/<style[\s\S]*?<\/style>/gi, "");
  src = src.replace(/<svg[\s\S]*?<\/svg>/gi, "");

  return regexHtmlToMarkdown(src);
}

/** Regex fallback when no DOM parser is available. */
function regexHtmlToMarkdown(src) {
  let out = src;

  const block = (tag, fmt) => {
    const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "gi");
    out = out.replace(re, (_, inner) => fmt(stripBlock(inner)));
  };

  const stripBlock = (s) => s.trim();

  block("h1", (t) => `\n# ${inlineMd(t)}\n\n`);
  block("h2", (t) => `\n## ${inlineMd(t)}\n\n`);
  block("h3", (t) => `\n### ${inlineMd(t)}\n\n`);
  block("h4", (t) => `\n#### ${inlineMd(t)}\n\n`);

  out = out.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_, inner) => `${inlineMd(inner)}\n\n`);

  out = out.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `- ${inlineMd(inner)}\n`);

  out = out.replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, (_, row) => {
    const cells = [...row.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((m) =>
      inlineMd(m[1]).replace(/\|/g, "\\|"),
    );
    return cells.length ? `| ${cells.join(" | ")} |\n` : "";
  });

  out = out.replace(/<br\s*\/?>/gi, "\n");

  out = out.replace(/<[^>]+>/g, "");
  out = decodeEntities(out);
  out = out.replace(/\n{3,}/g, "\n\n").trim();
  return out;
}

function inlineMd(s) {
  let x = s;
  x = x.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, (_, t) => `**${inlineMd(t)}**`);
  x = x.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, (_, t) => `**${inlineMd(t)}**`);
  x = x.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, (_, t) => `*${inlineMd(t)}*`);
  x = x.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, t) => "`" + stripTags(t) + "`");
  x = x.replace(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
    const text = inlineMd(label);
    return `[${text || href}](${href})`;
  });
  return stripTags(x);
}

export function discoverPages(webDir = WEB) {
  return readdirSync(webDir)
    .filter((f) => f.endsWith(".html"))
    .sort()
    .map((f) => join(webDir, f));
}

export function loadPage(filePath) {
  const html = readFileSync(filePath, "utf8");
  const filename = basename(filePath);
  const meta = parseMeta(html);
  const title = parseTitle(html);
  const description = meta.description?.trim() || "";
  const h1 = firstH1(html);
  const noindex = isNoindex(html, meta);
  const contentHash = hashContent(html);
  const mainHtml = extractMainHtml(html);
  const markdown = htmlToMarkdown(mainHtml);

  if (!title) throw new Error(`${filename}: missing <title>`);
  if (!description) throw new Error(`${filename}: missing meta description`);

  return {
    filePath,
    filename,
    title,
    description,
    h1,
    noindex,
    contentHash,
    markdown,
    linkTitle: h1 || title.split(" - ")[0].split(" – ")[0],
  };
}

export function updateManifest(pages, manifest, today) {
  const next = {
    version: MANIFEST_VERSION,
    pages: { ...(manifest.pages || {}) },
  };

  for (const page of pages) {
    if (page.noindex) {
      delete next.pages[page.filename];
      continue;
    }
    const prev = next.pages[page.filename];
    const hashChanged = !prev || prev.hash !== page.contentHash;
    next.pages[page.filename] = {
      hash: page.contentHash,
      lastmod: hashChanged ? today : prev?.lastmod || today,
    };
  }

  // Drop manifest entries for removed html files
  for (const key of Object.keys(next.pages)) {
    if (!pages.some((p) => p.filename === key)) delete next.pages[key];
  }

  return next;
}

export function buildLlmsTxt(config, indexedPages) {
  const siteOrder = ["index.html", "atlas-alternative.html", "compare.html", "privacy.html"];
  const byFile = Object.fromEntries(indexedPages.map((p) => [p.filename, p]));
  const ordered = [
    ...siteOrder.filter((f) => byFile[f]).map((f) => byFile[f]),
    ...indexedPages.filter((p) => !siteOrder.includes(p.filename)),
  ];

  const lines = [];
  lines.push(`# ${config.title}`);
  lines.push("");
  lines.push(`> ${config.summary}`);
  lines.push("");
  lines.push(config.intro);
  lines.push("");
  lines.push(
    `- Chrome Web Store: ${config.chromeWebStoreUrl}`,
    `- Source: ${config.repoUrl}`,
  );
  lines.push("");
  lines.push("## Site pages");
  lines.push("");
  for (const p of ordered) {
    const url = pageUrl(config.siteUrl, p.filename);
    const label = p.linkTitle;
    lines.push(`- [${label}](${url}): ${p.description}`);
  }
  lines.push("");
  lines.push("## Docs and source");
  lines.push("");
  for (const link of config.docLinks) {
    lines.push(`- [${link.title}](${link.url}): ${link.description}`);
  }
  lines.push("");
  lines.push("## Optional");
  lines.push("");
  for (const link of config.optionalLinks) {
    lines.push(`- [${link.title}](${link.url}): ${link.description}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function buildLlmsFullTxt(llmsTxt, indexedPages, config) {
  const parts = [llmsTxt, "", "---", ""];
  for (const p of indexedPages) {
    const url = pageUrl(config.siteUrl, p.filename);
    parts.push(`## ${p.linkTitle}`);
    parts.push("");
    parts.push(`URL: ${url}`);
    parts.push("");
    parts.push(p.markdown);
    parts.push("");
  }
  return parts.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function buildRobotsTxt(config) {
  const lines = [
    `# ${config.robotsComment}`,
    "",
    "User-agent: *",
    "Allow: /",
    "",
  ];
  for (const bot of config.crawlers) {
    lines.push(`User-agent: ${bot}`, "Allow: /", "");
  }
  lines.push(`Sitemap: ${config.siteUrl}/sitemap.xml`, "");
  return lines.join("\n");
}

export function buildSitemap(config, manifest, indexedPages) {
  const urls = indexedPages
    .map((p) => ({
      loc: pageUrl(config.siteUrl, p.filename),
      lastmod: manifest.pages[p.filename].lastmod,
    }))
    .sort((a, b) => {
      if (a.loc === `${config.siteUrl}/`) return -1;
      if (b.loc === `${config.siteUrl}/`) return 1;
      return a.loc.localeCompare(b.loc);
    });

  const body = urls
    .map(
      (u) =>
        `  <url>\n    <loc>${escapeXml(u.loc)}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n  </url>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

function escapeXml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function syncJsonLdVersion(indexHtml, version) {
  const re = /("softwareVersion"\s*:\s*")[^"]+(")/;
  if (!re.test(indexHtml)) {
    throw new Error("web/index.html: JSON-LD softwareVersion not found");
  }
  return indexHtml.replace(re, `$1${version}$2`);
}

export function readExtensionVersion() {
  const manifest = JSON.parse(readFileSync(join(ROOT, "extension/manifest.json"), "utf8"));
  return manifest.version;
}

export function generateSitefiles({ today = isoDate(), webDir = WEB } = {}) {
  const config = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
  const manifestOnDisk = existsSync(MANIFEST_PATH)
    ? JSON.parse(readFileSync(MANIFEST_PATH, "utf8"))
    : { version: MANIFEST_VERSION, pages: {} };

  const version = readExtensionVersion();
  const indexPath = join(webDir, "index.html");
  const indexHtmlNext = syncJsonLdVersion(readFileSync(indexPath, "utf8"), version);

  const allPages = discoverPages(webDir).map((filePath) => {
    const page = loadPage(filePath);
    if (page.filename === "index.html") {
      page.contentHash = hashContent(indexHtmlNext);
    }
    return page;
  });
  const indexed = allPages.filter((p) => !p.noindex).sort((a, b) => a.filename.localeCompare(b.filename));
  const manifest = updateManifest(allPages, manifestOnDisk, today);

  const llmsTxt = buildLlmsTxt(config, indexed);
  const llmsFullTxt = buildLlmsFullTxt(llmsTxt, indexed, config);
  const robotsTxt = buildRobotsTxt(config);
  const sitemapXml = buildSitemap(config, manifest, indexed);

  return {
    config,
    manifest,
    outputs: {
      "web/llms.txt": llmsTxt,
      "web/llms-full.txt": llmsFullTxt,
      "web/robots.txt": robotsTxt,
      "web/sitemap.xml": sitemapXml,
      "web/index.html": indexHtmlNext,
      "tools/sitefiles.manifest.json": JSON.stringify(manifest, null, 2) + "\n",
    },
    indexed,
    version,
  };
}

export function checkSitefilesFresh() {
  const result = generateSitefiles();
  const stale = [];
  for (const [rel, content] of Object.entries(result.outputs)) {
    const path = join(ROOT, rel);
    const onDisk = existsSync(path) ? readFileSync(path, "utf8") : null;
    const norm = rel.endsWith(".json") ? content : content.replace(/\r\n/g, "\n");
    const disk = onDisk?.replace(/\r\n/g, "\n") ?? "";
    if (norm !== disk) stale.push(rel);
  }
  return stale;
}

function writeOutputs(outputs) {
  for (const [rel, content] of Object.entries(outputs)) {
    writeFileSync(join(ROOT, rel), content, "utf8");
  }
}

function main() {
  try {
    execFileSync(process.execPath, ["--check", join(ROOT, "tools/sitefiles.mjs")], {
      stdio: "pipe",
    });
  } catch (e) {
    console.error(e.stderr?.toString() || e.message);
    process.exit(1);
  }

  const result = generateSitefiles();

  if (CHECK) {
    const stale = [];
    for (const [rel, content] of Object.entries(result.outputs)) {
      const path = join(ROOT, rel);
      const onDisk = existsSync(path) ? readFileSync(path, "utf8") : null;
      const norm = content.replace(/\r\n/g, "\n");
      const disk = onDisk?.replace(/\r\n/g, "\n") ?? "";
      if (norm !== disk) stale.push(rel);
    }
    if (stale.length) {
      console.error(`✗ site files stale (${stale.join(", ")}): ${STALE_MSG}`);
      process.exit(1);
    }
    console.log("✓ site files fresh");
    return;
  }

  writeOutputs(result.outputs);
  console.log(
    `✓ wrote llms.txt, llms-full.txt, robots.txt, sitemap.xml, manifest (v${result.version})`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}