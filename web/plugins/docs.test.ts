import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { alerts, buildLibrary, libraryFiles, loadLibrary, pageHtml, parseSummary, renderPage, resolveHref, searchIndex, slugify, textOf } from "./docs";

const DOCS = fileURLToPath(new URL("../../docs/", import.meta.url));
const fonts = { semibold: "../assets/a.ttf", bold: "../assets/b.ttf" };

const summary = (...files: string[]) => `# Contents\n\n- [Welcome](README.md)\n\n## Guides\n\n${files.map((f) => `- [${f}](${f})`).join("\n")}\n`;

describe("the docs in the repo", () => {
  // Fails on a link to a missing page or heading, a page missing from SUMMARY.md, or a page with no title.
  const lib = loadLibrary(DOCS);

  it("builds, with a title and an introduction on every page", () => {
    expect(lib.pages[0]!.slug).toBe("");
    expect(lib.pages.length).toBeGreaterThan(10);
    for (const p of lib.pages) {
      expect(p.title, p.file).not.toBe("");
      expect(p.description.length, p.file).toBeGreaterThan(20);
    }
  });

  it("emits a page per doc, plus the stylesheet, script and search index", () => {
    const files = libraryFiles(lib, fonts);
    expect(files.has("index.html")).toBe(true);
    expect(files.has("tablets/index.html")).toBe(true);
    expect(files.get("docs.css")).toContain('url("../assets/a.ttf")');
    expect(files.get("docs.js")).toContain("search.json");
    const index = JSON.parse(files.get("search.json")!) as { u: string }[];
    expect(index.some((e) => e.u === "tablets/#syncing")).toBe(true);
  });
});

describe("links", () => {
  const files = new Set(["README.md", "tablets.md"]);

  it("turns page links into relative URLs for where the page is served", () => {
    expect(resolveHref("tablets.md", "", files).href).toBe("./tablets/");
    expect(resolveHref("tablets.md#syncing", "scores", files)).toEqual({ href: "../tablets/#syncing", target: { slug: "tablets", anchor: "syncing" } });
    expect(resolveHref("README.md", "tablets", files).href).toBe("../");
    expect(resolveHref("#syncing", "tablets", files).target).toEqual({ slug: "tablets", anchor: "syncing" });
  });

  it("keeps dashboard links on the same site, so a self-hosted copy links to itself", () => {
    expect(resolveHref("https://scout.chatfieldrobotics.org/#/settings", "tablets", files).href).toBe("../../#/settings");
    expect(resolveHref("https://scout.chatfieldrobotics.org/app/", "", files).href).toBe("../app/");
  });

  it("sends other repo files to GitHub and leaves other sites alone", () => {
    expect(resolveHref("../agent/README.md#cloud-gpus-hosted-site", "x", files).href).toBe(
      "https://github.com/Burger-tech/resonance-scouting/blob/main/agent/README.md#cloud-gpus-hosted-site",
    );
    expect(resolveHref("https://www.runpod.io", "x", files).href).toBe("https://www.runpod.io");
    expect(() => resolveHref("missing.md", "x", files)).toThrow(/missing\.md/);
    expect(() => resolveHref("../../etc/passwd", "x", files)).toThrow(/outside the repo/);
  });

  it("fails the build on a link to a heading that doesn't exist", () => {
    const sources = { "SUMMARY.md": summary("a.md"), "README.md": "# Home\n\nHi. See [A](a.md#nope).\n", "a.md": "# A\n\nText.\n\n## Yes\n" };
    expect(() => buildLibrary(sources)).toThrow(/#nope in docs\/a\.md/);
    expect(() => buildLibrary({ ...sources, "README.md": "# Home\n\nSee [A](a.md#yes).\n" })).not.toThrow();
  });

  it("fails the build on a page missing from SUMMARY.md, or listed but missing", () => {
    expect(() => buildLibrary({ "SUMMARY.md": summary(), "README.md": "# Home\n\nHi.\n", "a.md": "# A\n" })).toThrow(/a\.md isn't listed/);
    expect(() => buildLibrary({ "SUMMARY.md": summary("b.md"), "README.md": "# Home\n\nHi.\n" })).toThrow(/b\.md, which doesn't exist/);
  });
});

describe("rendering", () => {
  it("makes heading ids the way GitHub does", () => {
    const seen = new Map<string, number>();
    expect(slugify("People, AI or both", seen)).toBe("people-ai-or-both");
    expect(slugify("1. Make an account", seen)).toBe("1-make-an-account");
    expect(slugify("The tablet says \"Sync issue\"", seen)).toBe("the-tablet-says-sync-issue");
    expect(slugify("People, AI or both", seen)).toBe("people-ai-or-both-1");
  });

  it("turns GitHub alerts into callouts, but not inside code", () => {
    const out = alerts("> [!TIP]\n> Use **this**.\n\n```\n> [!NOTE]\n```");
    expect(out).toContain('<div class="callout tip" role="note">');
    expect(out).toContain("Use **this**.");
    expect(out).toContain("```\n> [!NOTE]\n```");
  });

  it("reads SUMMARY.md groups", () => {
    expect(parseSummary(summary("a.md", "b.md"))).toEqual([
      { title: null, items: [{ label: "Welcome", slug: "README.md" }] },
      { title: "Guides", items: [{ label: "a.md", slug: "a.md" }, { label: "b.md", slug: "b.md" }] },
    ]);
  });

  it("lays out a page: nav with the current page, relative assets, pager and sections", () => {
    const lib = buildLibrary({
      "SUMMARY.md": summary("a.md", "b.md"),
      "README.md": "# Home\n\nThe intro.\n",
      "a.md": "# Page A\n\nAbout A & more.\n\n> [!NOTE]\n> Careful.\n\n## First\n\n| x | y |\n| - | - |\n| 1 | 2 |\n\n## Second\n\nSee [B](b.md).\n",
      "b.md": "# Page B\n\nAbout B.\n",
    });
    const a = lib.pages.find((p) => p.slug === "a.md".replace(".md", ""))!;
    expect(a.title).toBe("Page A");
    expect(a.description).toBe("About A & more.");
    const html = pageHtml(lib, a);
    expect(html).toContain('<link rel="stylesheet" href="../docs.css">');
    expect(html).toContain('<a href="../a/" aria-current="page">a.md</a>');
    expect(html).toContain('<div class="callout note" role="note">');
    expect(html).toContain('<div class="table-wrap"><table>');
    expect(html).toContain('href="../b/" rel="next"');
    expect(html).toContain('href="../" rel="prev"');
    expect(html).toContain('<aside class="toc" aria-label="On this page">');
    expect(html).toContain("https://github.com/Burger-tech/resonance-scouting/blob/main/docs/a.md");

    const home = pageHtml(lib, lib.pages[0]!);
    expect(home).toContain('<link rel="stylesheet" href="./docs.css">');
    expect(home).toContain('<a class="lib-card" href="./a/">');

    expect(searchIndex(lib).filter((e) => e.p === "Page A")).toEqual([
      { p: "Page A", s: "", u: "a/", x: "About A & more. Note Careful." },
      { p: "Page A", s: "First", u: "a/#first", x: "x y 1 2" },
      { p: "Page A", s: "Second", u: "a/#second", x: "See B." },
    ]);
  });

  it("labels table cells with their column, for the phone layout", () => {
    const { html } = renderPage("t.md", "# T\n\nIntro.\n\n| Field | What |\n| :- | -: |\n| Event key | `2026cocc` |\n", new Set(["t.md"]));
    expect(html).toContain('<div class="table-wrap"><table>');
    expect(html).toContain('<th align="left">Field</th><th align="right">What</th>');
    expect(html).toContain('<td data-label="Field" align="left">Event key</td><td data-label="What" align="right"><code>2026cocc</code></td>');
  });

  it("lists subsections on this page, and folds the list under the introduction", () => {
    const lib = buildLibrary({
      "SUMMARY.md": summary("a.md"),
      "README.md": "# Home\n\nHi.\n",
      "a.md": "# A\n\nThe intro.\n\nMore.\n\n## One\n\n### Sub & more\n\nx\n\n## Two\n\ny\n",
    });
    const html = pageHtml(lib, lib.pages.find((p) => p.slug === "a")!);
    const toc = '<div class="toc-group"><a href="#one">One</a><div class="toc-sub"><a class="toc-h3" href="#sub--more">Sub &amp; more</a></div></div>';
    expect(html).toContain(`<aside class="toc" aria-label="On this page"><div class="toc-title">On this page</div>${toc}`);
    expect(html).toContain(`<p>The intro.</p>\n<details class="toc-inline"><summary>On this page</summary><div class="toc-inline-links">${toc}`);
    // One section is no list at all.
    const short = buildLibrary({ "SUMMARY.md": summary("a.md"), "README.md": "# Home\n\nHi.\n", "a.md": "# A\n\nIntro.\n\n## Only\n" });
    expect(pageHtml(short, short.pages[1]!)).not.toContain('class="toc');
  });

  it("gets plain text out of HTML", () => {
    expect(textOf('<h2 id="x">Hi &amp; bye<a class="anchor" href="#x">#</a></h2><p>A <strong>b</strong>, c.</p>')).toBe("Hi & bye A b, c.");
  });
});
