import { readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { Marked, Renderer, type Tokens } from "marked";
import type { Plugin } from "vite";

/**
 * The docs library at <site>/docs/: the Markdown pages in the repo's docs/
 * folder, rendered at build time into static pages styled like the dashboard,
 * with a sidebar, an "on this page" list and search. docs/SUMMARY.md sets the
 * order. Pages link to each other as `page.md` (so they read fine on GitHub
 * too), and to the dashboard as https://scout.chatfieldrobotics.org/…; both
 * become relative links here, so the library also works on a self-hosted
 * server. Other relative links (../agent/README.md) go to the file on GitHub.
 * A link to a page or heading that doesn't exist fails the build.
 */

export const REPO = "https://github.com/Burger-tech/resonance-scouting";
const SITE = "https://scout.chatfieldrobotics.org/";
const HOME = "README.md";
const SUMMARY = "SUMMARY.md";
const STYLE = "docs.css";
const SCRIPT = "docs.js";
const INDEX = "search.json";

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

export interface Heading {
  depth: number;
  id: string;
  text: string;
}

export interface DocPage {
  /** File name in docs/, e.g. "tablets.md". */
  file: string;
  /** "" for the home page, else the file name without ".md". */
  slug: string;
  title: string;
  /** The first paragraph, as plain text. */
  description: string;
  /** The article, with links already relative to where the page is served. */
  html: string;
  headings: Heading[];
}

export interface NavGroup {
  title: string | null;
  items: { slug: string; label: string }[];
}

export interface Library {
  groups: NavGroup[];
  /** Every page, in SUMMARY.md order. */
  pages: DocPage[];
}

export interface SearchEntry {
  /** Page title. */
  p: string;
  /** Section heading ("" for a page's introduction). */
  s: string;
  /** URL relative to the docs root. */
  u: string;
  /** The section's text. */
  x: string;
}

export const pageSlug = (file: string) => (file === HOME ? "" : file.replace(/\.md$/, ""));

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

/** Plain text of an HTML fragment. */
export function textOf(html: string): string {
  return html
    .replace(/<a class="anchor"[^>]*>#<\/a>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#39|amp|lt|gt|quot|nbsp);/g, (_, e: string) => ENTITIES[e]!)
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, " ")
    .replace(/\s([.,;:!?)])/g, "$1")
    .trim();
}

/** Heading ids the way GitHub makes them, so #anchors work in both places. */
export function slugify(text: string, seen: Map<string, number>): string {
  const base = text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n ? `${base}-${n}` : base;
}

const ALERT = /^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/;
const ALERT_TITLE: Record<string, string> = { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" };

/** GitHub's `> [!TIP]` alerts as callout boxes (marked has no syntax for them). */
export function alerts(src: string): string {
  const lines = src.split("\n");
  const out: string[] = [];
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = fence ? null : ALERT.exec(line);
    if (!m) {
      out.push(line);
      continue;
    }
    const body: string[] = [];
    while (i + 1 < lines.length && lines[i + 1]!.startsWith(">")) body.push(lines[++i]!.replace(/^>\s?/, ""));
    const kind = m[1]!.toLowerCase();
    // An HTML block ends at a blank line, so the body between is parsed as Markdown.
    out.push(`<div class="callout ${kind}" role="note">`, `<p class="callout-title">${ALERT_TITLE[kind]}</p>`, "", ...body, "", "</div>");
  }
  return out.join("\n");
}

/** Where a link in `from` points once the page is served (home at docs/, the rest at docs/<slug>/). */
export function resolveHref(href: string, from: string, files: ReadonlySet<string>): { href: string; target?: { slug: string; anchor: string | null } } {
  const root = from ? "../" : "./";
  if (href.startsWith(SITE)) return { href: (from ? "../../" : "../") + href.slice(SITE.length) };
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) return { href };
  if (href.startsWith("#")) return { href, target: { slug: from, anchor: href.slice(1) || null } };
  const cut = href.indexOf("#");
  const path = cut < 0 ? href : href.slice(0, cut);
  const anchor = cut < 0 ? null : href.slice(cut + 1) || null;
  const hash = anchor ? `#${anchor}` : "";
  if (/^[^/]+\.md$/.test(path)) {
    if (!files.has(path)) throw new Error(`links to ${path}, which isn't in docs/`);
    const slug = pageSlug(path);
    return { href: (slug ? `${root}${slug}/` : root) + hash, target: { slug, anchor } };
  }
  const file = posix.normalize(posix.join("docs", path));
  if (file.startsWith("..")) throw new Error(`links to ${href}, outside the repo`);
  return { href: `${REPO}/blob/main/${file}${hash}` };
}

interface Rendered extends DocPage {
  links: { slug: string; anchor: string | null }[];
}

export function renderPage(file: string, src: string, files: ReadonlySet<string>): Rendered {
  const slug = pageSlug(file);
  const headings: Heading[] = [];
  const links: Rendered["links"] = [];
  // Collected rather than thrown: marked rewraps errors thrown from a renderer.
  const problems: string[] = [];
  const seen = new Map<string, number>();
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading(this: Renderer, { tokens, depth }: Tokens.Heading) {
        const text = this.parser.parseInline(tokens, this.parser.textRenderer);
        const id = slugify(text, seen);
        headings.push({ depth, id, text });
        const anchor = depth > 1 ? `<a class="anchor" href="#${id}" aria-label="Link to this section">#</a>` : "";
        return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}${anchor}</h${depth}>\n`;
      },
      link(this: Renderer, { href, title, tokens }: Tokens.Link) {
        let out: ReturnType<typeof resolveHref>;
        try {
          out = resolveHref(href, slug, files);
        } catch (e) {
          problems.push(`docs/${file} ${(e as Error).message}`);
          out = { href };
        }
        if (out.target) links.push(out.target);
        return `<a href="${esc(out.href)}"${title ? ` title="${esc(title)}"` : ""}>${this.parser.parseInline(tokens)}</a>`;
      },
      table(this: Renderer, token: Tokens.Table) {
        // Each cell carries its column's name, so on a phone a row can show as a card.
        const labels = token.header.map((h) => textOf(this.parser.parseInline(h.tokens)));
        const cell = (tag: "th" | "td", c: Tokens.TableCell, i: number) => {
          const align = token.align[i];
          const label = tag === "td" ? ` data-label="${esc(labels[i] ?? "")}"` : "";
          return `<${tag}${label}${align ? ` align="${align}"` : ""}>${this.parser.parseInline(c.tokens)}</${tag}>`;
        };
        const head = `<tr>${token.header.map((h, i) => cell("th", h, i)).join("")}</tr>`;
        const rows = token.rows.map((r) => `<tr>${r.map((c, i) => cell("td", c, i)).join("")}</tr>`).join("\n");
        return `<div class="table-wrap"><table>\n<thead>\n${head}\n</thead>\n${rows ? `<tbody>\n${rows}\n</tbody>\n` : ""}</table></div>\n`;
      },
    },
  });
  const html = marked.parse(alerts(src), { async: false });
  if (problems.length) throw new Error(problems.join("\n"));
  const h1 = headings[0];
  if (!h1 || h1.depth !== 1) throw new Error(`docs/${file} has to start with a # title`);
  const lead = /<p>([\s\S]*?)<\/p>/.exec(html);
  return { file, slug, title: h1.text, description: lead ? textOf(lead[1]!) : "", html, headings, links };
}

/** docs/SUMMARY.md: `## Group` headings over `- [Label](page.md)` lists. */
export function parseSummary(src: string): NavGroup[] {
  const groups: NavGroup[] = [];
  let group: NavGroup | null = null;
  for (const line of src.split("\n")) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      group = { title: heading[1]!, items: [] };
      groups.push(group);
      continue;
    }
    const item = /^\s*[-*]\s+\[([^\]]+)\]\(([^)#\s]+\.md)\)\s*$/.exec(line);
    if (!item) continue;
    if (!group) {
      group = { title: null, items: [] };
      groups.push(group);
    }
    group.items.push({ label: item[1]!, slug: item[2]! });
  }
  return groups;
}

/** Renders every page and checks every link between them. `sources` maps file name → Markdown. */
export function buildLibrary(sources: Record<string, string>): Library {
  const summary = sources[SUMMARY];
  if (summary === undefined) throw new Error(`docs/${SUMMARY} is missing`);
  if (sources[HOME] === undefined) throw new Error(`docs/${HOME} is missing`);
  const files = new Set(Object.keys(sources).filter((f) => f !== SUMMARY));
  const groups = parseSummary(summary);
  const order = groups.flatMap((g) => g.items.map((i) => i.slug));
  for (const f of order) if (!files.has(f)) throw new Error(`docs/${SUMMARY} lists ${f}, which doesn't exist`);
  for (const f of files) if (!order.includes(f)) throw new Error(`docs/${f} isn't listed in docs/${SUMMARY}`);
  if (new Set(order).size !== order.length) throw new Error(`docs/${SUMMARY} lists a page twice`);
  for (const g of groups) for (const i of g.items) i.slug = pageSlug(i.slug);

  const rendered = order.map((f) => renderPage(f, sources[f]!, files));
  const bySlug = new Map(rendered.map((p) => [p.slug, p]));
  for (const p of rendered) {
    for (const l of p.links) {
      const target = bySlug.get(l.slug)!;
      if (l.anchor && !target.headings.some((h) => h.id === l.anchor)) {
        throw new Error(`docs/${p.file} links to #${l.anchor} in docs/${target.file}, which has no such heading`);
      }
    }
  }
  return { groups, pages: rendered.map(({ links: _, ...page }) => page) };
}

export function loadLibrary(dir: string): Library {
  const sources: Record<string, string> = {};
  for (const f of readdirSync(dir)) if (f.endsWith(".md")) sources[f] = readFileSync(join(dir, f), "utf8");
  return buildLibrary(sources);
}

/** Search entries: each page's introduction and each ##/### section. */
export function searchIndex(lib: Library): SearchEntry[] {
  const out: SearchEntry[] = [];
  for (const page of lib.pages) {
    const url = page.slug ? `${page.slug}/` : "";
    const re = /<h([23]) id="([^"]+)">([\s\S]*?)<\/h\1>/g;
    let section = { s: "", u: url };
    let last = 0;
    const push = (chunk: string) => {
      const x = textOf(chunk.replace(/<h1[\s\S]*?<\/h1>/, ""));
      if (x || section.s) out.push({ p: page.title, s: section.s, u: section.u, x });
    };
    for (const m of page.html.matchAll(re)) {
      push(page.html.slice(last, m.index));
      section = { s: textOf(m[3]!), u: `${url}#${m[2]}` };
      last = m.index + m[0].length;
    }
    push(page.html.slice(last));
  }
  return out;
}

const firstSentence = (s: string) => /^.*?[.!?](?=\s|$)/.exec(s)?.[0] ?? s;

function sidebar(lib: Library, current: string, root: string, site: string): string {
  // On phones the header has no room for the dashboard link, so it heads the menu instead.
  const app = `<a class="nav-app" href="${site}">Open the dashboard</a>`;
  return app + lib.groups
    .map((g) => {
      const items = g.items
        .map((i) => `<a href="${i.slug ? `${root}${i.slug}/` : root}"${i.slug === current ? ' aria-current="page"' : ""}>${esc(i.label)}</a>`)
        .join("");
      return `<div class="nav-group">${g.title ? `<div class="nav-title">${esc(g.title)}</div>` : ""}${items}</div>`;
    })
    .join("");
}

/** The home page's index of every other page, by group. */
function library(lib: Library, root: string): string {
  const bySlug = new Map(lib.pages.map((p) => [p.slug, p]));
  return lib.groups
    .filter((g) => g.title && g.items.some((i) => i.slug))
    .map((g) => {
      const cards = g.items
        .filter((i) => i.slug)
        .map((i) => {
          const p = bySlug.get(i.slug)!;
          return `<a class="lib-card" href="${root}${p.slug}/"><span class="lib-card-title">${esc(i.label)}</span><span class="lib-card-desc">${esc(firstSentence(p.description))}</span></a>`;
        })
        .join("");
      return `<section class="lib-group"><h2 class="lib-title">${esc(g.title!)}</h2><div class="lib-grid">${cards}</div></section>`;
    })
    .join("");
}

/** "On this page": each ## section, with its ### subsections under it. */
export function tocLinks(headings: Heading[]): string {
  let out = "";
  let open = false;
  for (const h of headings) {
    if (h.depth === 2) {
      if (open) out += "</div></div>";
      out += `<div class="toc-group"><a href="#${h.id}">${esc(h.text)}</a><div class="toc-sub">`;
      open = true;
    } else if (h.depth === 3 && open) {
      out += `<a class="toc-h3" href="#${h.id}">${esc(h.text)}</a>`;
    }
  }
  return open ? `${out}</div></div>` : out;
}

const SEARCH_ICON =
  '<svg class="search-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14"/></svg>';

export function pageHtml(lib: Library, page: DocPage): string {
  const root = page.slug ? "../" : "./";
  const site = page.slug ? "../../" : "../";
  const flat = lib.groups.flatMap((g) => g.items);
  const at = flat.findIndex((i) => i.slug === page.slug);
  const prev = flat[at - 1];
  const next = flat[at + 1];
  const link = (i: { slug: string; label: string }, dir: "prev" | "next") =>
    `<a class="pager-${dir}" href="${i.slug ? `${root}${i.slug}/` : root}" rel="${dir}"><span class="pager-label">${dir === "prev" ? "Previous" : "Next"}</span><span class="pager-title">${esc(i.label)}</span></a>`;
  const sections = page.headings.filter((h) => h.depth === 2).length;
  const toc = sections > 1 ? tocLinks(page.headings) : "";
  // Narrow screens have no room for the side list: the same links fold up under the introduction.
  const article = toc
    ? page.html.replace(/<\/h1>\n?(?:<p>[\s\S]*?<\/p>\n?)?/, (m) => `${m}<details class="toc-inline"><summary>On this page</summary><div class="toc-inline-links">${toc}</div></details>\n`)
    : page.html;
  const title = page.slug ? `${page.title} · Resonance Scouting docs` : page.title;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<script>if(!location.pathname.endsWith("/"))location.replace(location.pathname+"/"+location.search+location.hash)</script>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(page.description)}">
<meta name="theme-color" content="#0d0e10">
<link rel="icon" href="${site}favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${root}${STYLE}">
<script src="${root}${SCRIPT}" defer></script>
</head>
<body data-root="${root}">
<a class="skip" href="#main">Skip to content</a>
<header class="top">
<a class="brand" href="${root}"><img src="${site}favicon.svg" alt="" width="32" height="32"><span class="brand-name">Resonance <span>Scouting</span></span><span class="brand-docs">Docs</span></a>
<div class="search" role="search" hidden>${SEARCH_ICON}<input type="search" placeholder="Search the docs" aria-label="Search the docs" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="false" aria-controls="search-results" aria-autocomplete="list"><kbd>/</kbd><ul class="results" id="search-results" role="listbox" aria-label="Search results" hidden></ul></div>
<a class="to-app" href="${site}">Dashboard</a>
<button class="menu" type="button" aria-expanded="false" aria-controls="nav">Menu</button>
</header>
<div class="layout">
<nav class="nav" id="nav" aria-label="Docs">${sidebar(lib, page.slug, root, site)}</nav>
<main class="main" id="main">
<article class="doc">
${article}</article>
${page.slug ? "" : library(lib, root)}<footer class="doc-foot">
<div class="pager">${prev ? link(prev, "prev") : "<span></span>"}${next ? link(next, "next") : ""}</div>
<a class="edit" href="${REPO}/blob/main/docs/${page.file}">Edit this page on GitHub</a>
</footer>
</main>
${toc ? `<aside class="toc" aria-label="On this page"><div class="toc-title">On this page</div>${toc}</aside>` : ""}
</div>
</body>
</html>
`;
}

export function docsCss(fonts: { semibold: string; bold: string }): string {
  return readFileSync(here("docs.css"), "utf8").replace("__FONT_SEMIBOLD__", fonts.semibold).replace("__FONT_BOLD__", fonts.bold);
}

export const docsScript = () => readFileSync(here("docs-client.js"), "utf8");

/** Every file of the library, by path under docs/. */
export function libraryFiles(lib: Library, fonts: { semibold: string; bold: string }): Map<string, string> {
  const files = new Map<string, string>();
  for (const p of lib.pages) files.set(p.slug ? `${p.slug}/index.html` : "index.html", pageHtml(lib, p));
  files.set(STYLE, docsCss(fonts));
  files.set(SCRIPT, docsScript());
  files.set(INDEX, JSON.stringify(searchIndex(lib)));
  return files;
}

const FONT_FILES = { semibold: "BarlowCondensed-SemiBold.woff2", bold: "BarlowCondensed-Bold.woff2" } as const;
const FONT_SRC = "src/assets/fonts";

const TYPES: Record<string, string> = { html: "text/html", css: "text/css", js: "text/javascript", json: "application/json" };

export function docs({ dir }: { dir: string }): Plugin {
  return {
    name: "resonance-docs",
    configureServer(server) {
      // Rendered on every request, so edits to docs/ show on reload.
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0]!;
        if (path !== "/docs" && !path.startsWith("/docs/")) return next();
        const rest = path.slice("/docs/".length);
        if (path === "/docs" || (rest && !rest.includes(".") && !rest.endsWith("/"))) {
          res.statusCode = 301;
          res.setHeader("Location", `${path}/`);
          return res.end();
        }
        let files: Map<string, string>;
        try {
          files = libraryFiles(loadLibrary(dir), { semibold: `/${FONT_SRC}/${FONT_FILES.semibold}`, bold: `/${FONT_SRC}/${FONT_FILES.bold}` });
        } catch (e) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          return res.end(`Docs build failed: ${(e as Error).message}\n`);
        }
        const body = files.get(rest === "" || rest.endsWith("/") ? `${rest}index.html` : rest);
        if (body === undefined) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          return res.end("No such docs page.\n");
        }
        const ext = rest === "" || rest.endsWith("/") ? "html" : rest.slice(rest.lastIndexOf(".") + 1);
        res.setHeader("Content-Type", `${TYPES[ext] ?? "text/plain"}; charset=utf-8`);
        res.end(body);
      });
    },
    buildStart() {
      for (const f of readdirSync(dir)) if (f.endsWith(".md")) this.addWatchFile(join(dir, f));
    },
    generateBundle(_options, bundle) {
      // The dashboard already bundles the heading font; point at its hashed files.
      const font = (name: string) => {
        for (const out of Object.values(bundle)) {
          if (out.type !== "asset") continue;
          const names = [...(out.names ?? []), ...(out.originalFileNames ?? [])];
          if (names.some((n) => n.endsWith(name))) return `../${out.fileName}`;
        }
        const fileName = `docs/fonts/${name}`;
        this.emitFile({ type: "asset", fileName, source: readFileSync(here(`../${FONT_SRC}/${name}`)) });
        return `fonts/${name}`;
      };
      const files = libraryFiles(loadLibrary(dir), { semibold: font(FONT_FILES.semibold), bold: font(FONT_FILES.bold) });
      for (const [name, source] of files) this.emitFile({ type: "asset", fileName: `docs/${name}`, source });
    },
  };
}
