// The docs library's only script: search, the phone menu, and "on this page" highlighting.
(() => {
  const root = document.body.dataset.root || "./";

  // Phone menu.
  const menu = document.querySelector(".menu");
  const nav = document.getElementById("nav");
  if (menu && nav) {
    menu.addEventListener("click", () => {
      const open = nav.classList.toggle("open");
      menu.setAttribute("aria-expanded", String(open));
    });
  }

  // "On this page": mark the section being read.
  const toc = document.querySelectorAll(".toc a");
  if (toc.length && "IntersectionObserver" in window) {
    const byId = new Map([...toc].map((a) => [decodeURIComponent(a.hash.slice(1)), a]));
    const visible = new Set();
    const headings = [...byId.keys()].map((id) => document.getElementById(id)).filter(Boolean);
    const mark = () => {
      const first = headings.find((h) => visible.has(h.id));
      if (!first) return;
      toc.forEach((a) => a.classList.toggle("active", a === byId.get(first.id)));
    };
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) (en.isIntersecting ? visible.add(en.target.id) : visible.delete(en.target.id));
        mark();
      },
      { rootMargin: "-80px 0px -60% 0px" },
    );
    headings.forEach((h) => io.observe(h));
  }

  // Search over search.json, loaded the first time someone uses the box.
  const box = document.querySelector(".search");
  const input = box && box.querySelector("input");
  const list = box && box.querySelector(".results");
  if (!box || !input || !list) return;
  box.hidden = false;

  let index = null;
  let loading = null;
  let results = [];
  let active = -1;
  const load = () =>
    (loading ??= fetch(`${root}search.json`)
      .then((r) => r.json())
      .then((d) => (index = d))
      .catch(() => (loading = null)));

  const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  function search(query) {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length || !index) return [];
    const scored = [];
    for (const e of index) {
      const page = e.p.toLowerCase();
      const section = e.s.toLowerCase();
      const text = e.x.toLowerCase();
      let score = 0;
      for (const t of terms) {
        const inText = text.includes(t);
        if (!inText && !section.includes(t) && !page.includes(t)) {
          score = -1;
          break;
        }
        if (section.includes(t)) score += 6;
        if (page.includes(t)) score += 3;
        if (inText) score += 1;
        if (section.startsWith(t) || page.startsWith(t)) score += 2;
      }
      if (score > 0) scored.push({ e, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 8).map((s) => s.e);
  }

  function snippet(text, terms) {
    const lower = text.toLowerCase();
    let at = -1;
    for (const t of terms) {
      const i = lower.indexOf(t);
      if (i >= 0 && (at < 0 || i < at)) at = i;
    }
    if (at < 0) return escapeHtml(text.slice(0, 140)) + (text.length > 140 ? "…" : "");
    const start = Math.max(0, at - 50);
    const end = Math.min(text.length, at + 100);
    const part = (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
    const re = new RegExp(`(${terms.map(escapeRe).join("|")})`, "gi");
    return escapeHtml(part).replace(re, "<mark>$1</mark>");
  }

  function close() {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    active = -1;
  }

  function select(i) {
    const links = list.querySelectorAll("a");
    links.forEach((a, n) => a.setAttribute("aria-selected", String(n === i)));
    active = i;
    if (links[i]) {
      input.setAttribute("aria-activedescendant", links[i].id);
      links[i].scrollIntoView({ block: "nearest" });
    }
  }

  function render() {
    const query = input.value.trim();
    if (!query) return close();
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    results = search(query);
    list.innerHTML = results.length
      ? results
          .map(
            (e, i) =>
              `<li role="presentation"><a id="result-${i}" role="option" aria-selected="false" href="${root}${e.u}"><span class="result-title">${escapeHtml(e.p)}${e.s ? ` <span>› ${escapeHtml(e.s)}</span>` : ""}</span><span class="result-snip">${snippet(e.x, terms)}</span></a></li>`,
          )
          .join("")
      : `<li class="empty" role="presentation">${index ? "Nothing matches that." : "Loading…"}</li>`;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    select(results.length ? 0 : -1);
  }

  input.addEventListener("focus", () => {
    load();
    if (input.value.trim()) render();
  });
  input.addEventListener("input", () => {
    render();
    if (!index) load().then(() => input.value.trim() && render());
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" && results.length) {
      ev.preventDefault();
      select((active + 1) % results.length);
    } else if (ev.key === "ArrowUp" && results.length) {
      ev.preventDefault();
      select((active - 1 + results.length) % results.length);
    } else if (ev.key === "Enter" && results[active]) {
      ev.preventDefault();
      location.href = `${root}${results[active].u}`;
      close();
    } else if (ev.key === "Escape") {
      if (input.value) input.value = "";
      close();
      input.blur();
    }
  });
  document.addEventListener("click", (ev) => {
    if (!box.contains(ev.target)) close();
  });
  document.addEventListener("keydown", (ev) => {
    const el = document.activeElement;
    const typing = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
    if (ev.key === "/" && !typing && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      input.focus();
    }
  });

})();
