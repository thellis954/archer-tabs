// Checks the invariants this repo actually has, which a generic style linter
// would not know about: MV3's CSP rules, the no-innerHTML rule that keeps
// attacker-influenceable page titles inert, the CSS token discipline, and the
// fact that every shipped file must be reachable from the manifest.
//
// Deliberately dependency-free — see docs/ROADMAP.md "Engineering foundation".
// Run: npm run lint

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join, extname } from "node:path";
import { readPNG, pixelAt } from "./png.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Everything the browser loads lives under extension/; tooling and docs do not.
const EXT = join(ROOT, "extension");
const problems = [];

const fail = (file, msg) => problems.push(`${file}: ${msg}`);
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

// --- 1. every JS file parses -------------------------------------------------

// Shipped = loaded by the extension page. Tooling is checked for syntax but is
// exempt from the browser-facing rules below, since it never runs in a page.
const SHIPPED_JS = [
  "extension/background.js",
  "extension/newtab.js",
  "extension/options.js",
  "extension/src/analytics.js",
  "extension/src/answer.js",
  "extension/src/browsing.js",
  "extension/src/builtin.js",
  "extension/src/classify.js",
  "extension/src/clock.js",
  "extension/src/conversations.js",
  "extension/src/dashboard.js",
  "extension/src/extract.js",
  "extension/src/favorites.js",
  "extension/src/history.js",
  "extension/src/library.js",
  "extension/src/markdown.js",
  "extension/src/modemenu.js",
  "extension/src/onboarding.js",
  "extension/src/pdf.js",
  "extension/src/router.js",
  "extension/src/rows.js",
  "extension/src/permissions.js",
  "extension/src/settings.js",
  "extension/src/weather.js",
  "extension/src/tlds.js",
];
// A module missing from the list above skips every browser-facing rule below
// without a word — extract.js did, for its whole life — so the list is checked
// against the folder.
for (const name of readdirSync(join(ROOT, "extension/src"))) {
  if (name.endsWith(".js") && !SHIPPED_JS.includes(`extension/src/${name}`)) {
    fail(`extension/src/${name}`, "not in SHIPPED_JS in tools/lint.js, so no shipped-code rule checks it");
  }
}

const JS_FILES = [
  ...SHIPPED_JS,
  "tools/lint.js",
  "tools/png.js",
  "tools/genicons.mjs",
  "tools/sitefiles.mjs",
];

for (const f of JS_FILES) {
  try {
    execFileSync(process.execPath, ["--check", join(ROOT, f)], { stdio: "pipe" });
  } catch (e) {
    fail(f, `syntax error\n${e.stderr?.toString().trim()}`);
  }
}

// --- 2. MV3 forbids inline script and inline handlers on extension pages -----

// Every page the extension can load, not just the new tab.
const HTML_PAGES = ["extension/newtab.html", "extension/options.html"];
const pages = Object.fromEntries(HTML_PAGES.map((f) => [f, read(f)]));
const html = pages["extension/newtab.html"];

for (const [file, source] of Object.entries(pages)) {
  for (const m of source.matchAll(/<(\w+)[^>]*\son[a-z]+\s*=/gi)) {
    fail(file, `inline event handler on <${m[1]}> — MV3 CSP blocks it silently`);
  }
  if (/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/i.test(source)) {
    fail(file, "inline <script> body — MV3 CSP blocks it; move it to a file");
  }
}

// --- 3. no HTML injection sinks ---------------------------------------------
// Conversation titles come from chrome.history and are attacker-influenceable.

const SINKS = /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/;

for (const f of SHIPPED_JS) {
  read(f)
    .split("\n")
    .forEach((line, i) => {
      if (line.trimStart().startsWith("//")) return;
      const hit = line.match(SINKS);
      if (hit) fail(f, `line ${i + 1}: ${hit[1]} — use textContent instead`);
    });
}

// --- 4. colors live in :root, never in a rule -------------------------------
// A literal hex in a rule body is invisible in one of the two themes.

// Applies to every stylesheet the extension ships, so a second page cannot
// quietly reintroduce hard-coded colors.
for (const file of ["extension/newtab.css", "extension/options.css"]) {
  let depth = 0;
  let inRoot = false;
  let rootDepth = 0;

  read(file).split("\n").forEach((line, i) => {
    const code = line.replace(/\/\*.*?\*\//g, "");
    if (/:root\s*(,[^{]*)?\{/.test(code) && !inRoot) {
      inRoot = true;
      rootDepth = depth;
    }
    if (!inRoot && /#[0-9a-f]{3,8}\b/i.test(code)) {
      fail(file, `line ${i + 1}: literal color outside :root — add a token instead`);
    }
    depth += (code.match(/\{/g) || []).length;
    depth -= (code.match(/\}/g) || []).length;
    if (inRoot && depth <= rootDepth) inRoot = false;
  });
}

// --- 5. the manifest and the page agree with the filesystem -----------------

let manifest;
try {
  manifest = JSON.parse(read("extension/manifest.json"));
} catch (e) {
  fail("extension/manifest.json", `invalid JSON: ${e.message}`);
}

if (manifest) {
  const refs = [
    manifest.chrome_url_overrides?.newtab,
    manifest.options_page,
    manifest.background?.service_worker,
    ...Object.values(manifest.icons ?? {}),
  ].filter(Boolean);

  for (const r of refs) {
    if (!existsSync(join(EXT, r))) fail("extension/manifest.json", `references missing file: ${r}`);
  }
  if (!manifest.icons?.["128"]) {
    fail("extension/manifest.json", "a 128px icon is required for a Web Store listing");
  }
  if (!/^\d+\.\d+(\.\d+)?(\.\d+)?$/.test(manifest.version ?? "")) {
    fail("extension/manifest.json", `version "${manifest.version}" is not a valid extension version`);
  }
}

for (const [file, source] of Object.entries(pages)) {
  // An in-page anchor is not a file. It is still checkable, and worth checking:
  // a nav link pointing at a section that has since been renamed is silent in
  // the browser — the click simply does nothing — so resolve it against the
  // ids the page actually declares.
  const ids = new Set([...source.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));

  for (const m of source.matchAll(/(?:src|href)="(?!https?:|data:)([^"]+)"/g)) {
    const ref = m[1];
    if (ref.startsWith("#")) {
      if (!ids.has(ref.slice(1))) fail(file, `link to #${ref.slice(1)}, which no element on the page has`);
      continue;
    }
    if (!existsSync(join(EXT, ref))) fail(file, `references missing file: ${ref}`);
  }
}

// --- 6. the page's script must be a module, since newtab.js uses import ------

for (const [file, source] of Object.entries(pages)) {
  for (const m of source.matchAll(/<script\b([^>]*)\bsrc="([^"]+\.js)"/g)) {
    if (!/type="module"/.test(m[1]) ) {
      fail(file, `${m[2]} uses import — its <script> needs type="module"`);
    }
  }
}

// --- 7. the generated icons are actually drawn -------------------------------
// The old shell generator shipped icons that were ~60% empty: headless Chromium
// clips its paint to (window height - browser chrome) but writes a screenshot
// the full height of the window. Nothing caught it, because a truncated PNG is
// still a valid PNG of the right dimensions. So look at the pixels.

const ICON_SIZES = [16, 32, 48, 128];
const near = ([r, g, b], [tr, tg, tb], slack = 40) =>
  Math.abs(r - tr) <= slack && Math.abs(g - tg) <= slack && Math.abs(b - tb) <= slack;

const CREAM = [251, 247, 240]; // the legs
const BRASS = [245, 158, 11];  // the bow

for (const size of ICON_SIZES) {
  const rel = `extension/assets/icon-${size}.png`;
  if (!existsSync(join(ROOT, rel))) {
    fail(rel, "missing — run `npm run icons`");
    continue;
  }

  let img;
  try {
    img = readPNG(join(ROOT, rel));
  } catch (e) {
    fail(rel, e.message);
    continue;
  }

  if (img.width !== size || img.height !== size) {
    fail(rel, `is ${img.width}×${img.height}, but its name promises ${size}×${size}`);
    continue;
  }

  // A rounded tile fills most of its box. Anything far below that means a
  // partial paint — which is exactly the bug this check exists for.
  let opaque = 0;
  let cream = 0;
  let brass = 0;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const px = pixelAt(img, x, y);
      if (px[3] < 128) continue;
      opaque++;
      if (near(px, CREAM)) cream++;
      else if (near(px, BRASS)) brass++;
    }
  }

  const coverage = opaque / (size * size);
  if (coverage < 0.7) {
    fail(rel, `only ${(coverage * 100).toFixed(0)}% of the canvas is painted — a partial render; re-run \`npm run icons\``);
  }
  // The bottom edge is the first thing a clipped render loses.
  if (pixelAt(img, size >> 1, size - 1)[3] < 128) {
    fail(rel, "the bottom edge of the tile is transparent — a clipped render");
  }
  if (cream === 0) fail(rel, "no cream pixels — the mark's legs did not draw");
  if (brass === 0) fail(rel, "no brass pixels — the mark's bowstring did not draw");
}

// --- 8. the site runs the shipped classifier, not a copy of it ---------------
// web/index.html claims the demo is the real thing. Vercel only deploys web/,
// so the modules have to physically live there, which is exactly the setup that
// silently drifts. Pin them: if extension/src/ changes and web/vendor/ does not,
// the site is lying and this fails.

const VENDORED = ["classify.js", "router.js", "tlds.js"];

for (const f of VENDORED) {
  const src = join(ROOT, "extension/src", f);
  const copy = join(ROOT, "web/vendor", f);
  if (!existsSync(copy)) {
    fail(`web/vendor/${f}`, `missing — copy it from extension/src/${f}`);
    continue;
  }
  if (readFileSync(src).equals(readFileSync(copy))) continue;
  fail(
    `web/vendor/${f}`,
    `has drifted from extension/src/${f} — the site demo would no longer match ` +
      `what ships. Re-copy it: cp extension/src/${f} web/vendor/${f}`,
  );
}

// --- 9. the site's own invariants -------------------------------------------
// Same no-innerHTML rule as the extension: the demo echoes whatever a reader
// types back into the page.

for (const f of ["web/app.js"]) {
  if (!existsSync(join(ROOT, f))) {
    fail(f, "missing");
    continue;
  }
  try {
    execFileSync(process.execPath, ["--check", join(ROOT, f)], { stdio: "pipe" });
  } catch (e) {
    fail(f, `syntax error\n${e.stderr?.toString().trim()}`);
  }
  read(f)
    .split("\n")
    .forEach((line, i) => {
      if (line.trimStart().startsWith("//")) return;
      const hit = line.match(SINKS);
      if (hit) fail(f, `line ${i + 1}: ${hit[1]} — use textContent instead`);
    });
}

// The site is one page and it references its own assets by absolute path.
//
// srcset is checked as well as src/href, and it is the case that actually
// matters: every dark-theme asset on the page (the arc render, the product
// screenshot) is reachable *only* from a <source srcset>, so a check that read
// src alone would pass a site with no dark imagery at all.
if (existsSync(join(ROOT, "web/index.html"))) {
  const site = read("web/index.html");

  const referenced = new Set();
  for (const m of site.matchAll(/(?:src|href)="\/([^"]+)"/g)) referenced.add(m[1]);
  for (const m of site.matchAll(/srcset="([^"]+)"/g)) {
    // "a.webp 1x, b.webp 2x" -> the url is the first token of each candidate.
    for (const candidate of m[1].split(",")) {
      const url = candidate.trim().split(/\s+/)[0];
      if (url.startsWith("/")) referenced.add(url.slice(1));
    }
  }

  // vercel.json sets cleanUrls, so an extensionless link like /privacy is served
  // by privacy.html. Resolve both shapes before calling a link broken.
  const servable = (rel) =>
    existsSync(join(ROOT, "web", rel)) ||
    (!extname(rel) && existsSync(join(ROOT, "web", `${rel}.html`)));

  // /_vercel/* is served by the platform, not from web/: Web Analytics adds its
  // script there once it is enabled on the project. It is not a file to find.
  const platformRoute = (rel) => rel.startsWith("_vercel/");

  for (const rel of referenced) {
    if (platformRoute(rel)) continue;
    if (!servable(rel)) fail("web/index.html", `references missing file: /${rel}`);
  }
}

// --- 10. the hosted privacy policy stays true --------------------------------
// The Web Store needs a hosted policy URL, and web/privacy.html is it. A policy
// that quietly falls behind the extension it describes is worse than none, so
// check the two things that actually rot: the date against docs/PRIVACY.md, and
// whether every permission the manifest declares is named on the page.

if (existsSync(join(ROOT, "web/privacy.html"))) {
  const page = read("web/privacy.html");
  const doc = read("docs/PRIVACY.md");

  const docDate = doc.match(/Last updated:\s*(\d{4}-\d{2}-\d{2})/)?.[1];
  const pageDate = page.match(/Last updated\s*(\d{4}-\d{2}-\d{2})/)?.[1];

  if (!pageDate) {
    fail("web/privacy.html", "no 'Last updated <date>' line — it is the only signal a reader has");
  } else if (docDate && docDate !== pageDate) {
    fail(
      "web/privacy.html",
      `says ${pageDate} but docs/PRIVACY.md says ${docDate} — the canonical text moved and the page did not`,
    );
  }

  if (manifest) {
    // Host permissions are named without the scheme or the trailing glob.
    const hosts = (manifest.optional_host_permissions ?? []).map((h) =>
      h.replace(/^https?:\/\//, "").replace(/\/\*$/, ""),
    );
    const named = [...(manifest.optional_permissions ?? []), ...hosts];

    for (const p of named) {
      if (!page.includes(p)) {
        fail(
          "web/privacy.html",
          `never mentions the optional permission "${p}" — the manifest asks for it, so the policy has to say why`,
        );
      }
    }
  }

  // /privacy is a document. If it ever grows a script it stops being one, and
  // the CSP in vercel.json is not a per-page thing.
  if (/<script/i.test(page)) {
    fail("web/privacy.html", "has a <script> — the policy page is static on purpose");
  }
}

// --- 11. the deployed CSP does not block the site's own script ---------------
// vercel.json shipped `script-src 'none'` at one point, which would have left
// the live demos dead on the deployed site while working perfectly in every
// local render. Nothing else in this repo would have caught that.

if (existsSync(join(ROOT, "vercel.json"))) {
  let vercel;
  try {
    vercel = JSON.parse(read("vercel.json"));
  } catch (e) {
    fail("vercel.json", `invalid JSON: ${e.message}`);
  }

  const csp = vercel?.headers
    ?.flatMap((h) => h.headers ?? [])
    .find((h) => h.key?.toLowerCase() === "content-security-policy")?.value;

  if (csp && read("web/index.html").includes("<script")) {
    const scriptSrc = csp.match(/script-src ([^;]+)/)?.[1]?.trim();
    if (scriptSrc && !/'self'/.test(scriptSrc)) {
      fail(
        "vercel.json",
        `CSP script-src is "${scriptSrc}", but web/index.html loads /app.js — the demos would be dead on the deployed site`,
      );
    }
    if (!/font-src[^;]*'self'/.test(csp) && !/default-src[^;]*'self'/.test(csp)) {
      fail("vercel.json", "CSP allows no self-hosted fonts, but the site self-hosts Geist");
    }
  }
}

// --- 12. web/vercel.json stays identical to the root vercel.json -------------
// The live site was not applying the root vercel.json's headers or redirects
// (Oct 2026), so a copy also ships inside the output directory. Keep them in
// sync so the two can never drift apart.

if (existsSync(join(ROOT, "vercel.json")) && read("web/vercel.json") !== read("vercel.json")) {
  fail("web/vercel.json", "must be an exact copy of the root vercel.json (cp vercel.json web/vercel.json)");
}

// --- 13. site discovery files match generator --------------------------------
// llms.txt, robots.txt, sitemap.xml, and the hash manifest are generated.
// If web/*.html changes without `npm run site`, CI should fail loudly.

try {
  execFileSync(process.execPath, ["tools/sitefiles.mjs", "--check"], {
    cwd: ROOT,
    stdio: "pipe",
  });
} catch (e) {
  const msg = e.stderr?.toString().trim() || e.message;
  fail("web/", msg.includes("run npm run site") ? msg.split("\n").pop() : `site files stale — run npm run site\n${msg}`);
}

// --- report ------------------------------------------------------------------

if (problems.length) {
  console.error(`✗ ${problems.length} problem${problems.length > 1 ? "s" : ""}\n`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log("✓ lint clean");
