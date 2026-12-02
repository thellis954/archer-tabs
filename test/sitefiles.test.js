import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, cpSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemap,
  discoverPages,
  generateSitefiles,
  hashContent,
  htmlToMarkdown,
  isNoindex,
  loadPage,
  pageRoute,
  parseMeta,
  syncJsonLdVersion,
  updateManifest,
} from "../tools/sitefiles.mjs";

const FIXTURE = `<!DOCTYPE html>
<html><head>
<meta name="description" content="Fixture page">
<title>Fixture - Archer</title>
</head><body><main id="main"><h1>Hello</h1><p>Body text.</p></main></body></html>`;

const NOINDEX = FIXTURE.replace(
  "<title>",
  '<meta name="robots" content="noindex">\n<title>',
);

describe("sitefiles", () => {
  it("maps routes and detects noindex", () => {
    assert.equal(pageRoute("index.html"), "/");
    assert.equal(pageRoute("compare.html"), "/compare");
    const meta = parseMeta(NOINDEX);
    assert.equal(isNoindex(NOINDEX, meta), true);
  });

  it("converts main HTML to markdown", () => {
    const md = htmlToMarkdown('<h2>Title</h2><p>Hello <strong>world</strong>.</p>');
    assert.match(md, /## Title/);
    assert.match(md, /\*\*world\*\*/);
  });

  it("requires title and description", () => {
    const dir = mkdtempSync(join(tmpdir(), "archer-site-"));
    const bad = join(dir, "bad.html");
    writeFileSync(bad, "<html><head></head><body></body></html>");
    assert.throws(() => loadPage(bad), /missing <title>/);
  });

  it("builds llms.txt sections in llmstxt.org shape", () => {
    const page = loadPageFromString("index.html", FIXTURE);
    const config = {
      title: "Archer",
      summary: "Summary line.",
      intro: "Intro paragraph.",
      siteUrl: "https://archertabs.app",
      chromeWebStoreUrl: "https://example.com/store",
      repoUrl: "https://github.com/example/repo",
      docLinks: [{ title: "README", url: "https://github.com/example/repo", description: "Read me." }],
      optionalLinks: [],
    };
    const txt = buildLlmsTxt(config, [page]);
    assert.match(txt, /^# Archer\n/);
    assert.match(txt, /^> Summary line\.\n/m);
    assert.match(txt, /^## Site pages\n/m);
    assert.match(txt, /\[Hello\]\(https:\/\/archertabs\.app\/\)/);
    assert.match(txt, /^## Docs and source\n/m);
    assert.match(txt, /^## Optional\n/m);
  });

  it("excludes noindex pages from sitemap manifest", () => {
    const a = loadPageFromString("a.html", FIXTURE);
    const b = loadPageFromString("secret.html", NOINDEX);
    const manifest = updateManifest([a, b], { pages: {} }, "2026-12-02");
    assert.ok(manifest.pages["a.html"]);
    assert.equal(manifest.pages["secret.html"], undefined);
  });

  it("picks up a new html page automatically", () => {
    const dir = mkdtempSync(join(tmpdir(), "archer-site-"));
    const web = join(dir, "web");
    mkdirSync(web);
    cpSync("web/index.html", join(web, "index.html"));
    cpSync("web/compare.html", join(web, "compare.html"));
    writeFileSync(
      join(web, "extra.html"),
      FIXTURE.replace("Fixture", "Extra").replace("Hello", "Extra page"),
    );
    const pages = discoverPages(web).map(loadPage);
    const indexed = pages.filter((p) => !p.noindex);
    assert.ok(indexed.some((p) => p.filename === "extra.html"));
  });

  it("is idempotent for unchanged HTML", () => {
    const hash1 = hashContent(FIXTURE);
    const hash2 = hashContent(FIXTURE);
    assert.equal(hash1, hash2);
    const manifest = updateManifest(
      [loadPageFromString("x.html", FIXTURE)],
      { pages: { "x.html": { hash: hash1, lastmod: "2020-01-01" } } },
      "2026-12-02",
    );
    assert.equal(manifest.pages["x.html"].lastmod, "2020-01-01");
  });

  it("robots.txt lists AI crawlers and sitemap", () => {
    const txt = buildRobotsTxt({
      siteUrl: "https://archertabs.app",
      robotsComment: "Open source.",
      crawlers: ["GPTBot", "ClaudeBot"],
    });
    assert.match(txt, /GPTBot/);
    assert.match(txt, /Sitemap: https:\/\/archertabs\.app\/sitemap\.xml/);
  });

  it("syncs JSON-LD softwareVersion", () => {
    const html = '{"softwareVersion": "1.0.0"}';
    assert.equal(syncJsonLdVersion(html, "1.12.0"), '{"softwareVersion": "1.12.0"}');
  });

  it("generateSitefiles is stable across two runs", () => {
    const once = generateSitefiles({ today: "2026-12-02" });
    const manifest = JSON.parse(once.outputs["tools/sitefiles.manifest.json"]);
    const twice = generateSitefiles({ today: "2026-12-02" });
    assert.deepEqual(
      JSON.parse(twice.outputs["tools/sitefiles.manifest.json"]),
      manifest,
    );
    assert.equal(once.outputs["web/llms.txt"], twice.outputs["web/llms.txt"]);
  });
});

function loadPageFromString(filename, html) {
  const dir = mkdtempSync(join(tmpdir(), "archer-page-"));
  const path = join(dir, filename);
  writeFileSync(path, html);
  return loadPage(path);
}