// The docs library's only script: search, the phone menu, copy buttons on code, and "on this page" highlighting.
(() => {
  const root = document.body.dataset.root || "./";

  // Phone menu.
  const menu = document.querySelector(".menu");
  const nav = document.getElementById("nav");
  const setMenu = (open) => {
    nav.classList.toggle("open", open);
    menu.setAttribute("aria-expanded", String(open));
  };
  if (menu && nav) {
    menu.addEventListener("click", () => setMenu(!nav.classList.contains("open")));
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && nav.classList.contains("open")) {
        setMenu(false);
        menu.focus();
      }
    });
  }

  // Copy buttons on code blocks. A self-hosted server is plain http, where browsers
  // have no clipboard API, so fall back to selecting the text and copying that.
  const copyText = (text) => {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok ? Promise.resolve() : Promise.reject(new Error("copy failed"));
  };
  document.querySelectorAll(".doc pre").forEach((pre) => {
    const code = pre.querySelector("code") || pre;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy";
    button.textContent = "Copy";
    button.setAttribute("aria-label", "Copy this code");
    let reset = 0;
    button.addEventListener("click", () => {
      copyText(code.innerText.replace(/\n$/, "")).then(
        () => {
          button.textContent = "Copied";
          button.classList.add("done");
        },
        () => (button.textContent = "Select and copy"),
      );
      clearTimeout(reset);
      reset = setTimeout(() => {
        button.textContent = "Copy";
        button.classList.remove("done");
      }, 2000);
    });
    const wrap = document.createElement("div");
    wrap.className = "code";
    pre.replaceWith(wrap);
    wrap.append(pre, button);
  });

  // Folded "on this page" (narrow screens): close it once a section is picked.
  document.querySelectorAll(".toc-inline a").forEach((a) =>
    a.addEventListener("click", () => a.closest("details")?.removeAttribute("open")),
  );

  // "On this page": mark the section being read, and open its subsections.
  const aside = document.querySelector(".toc");
  const toc = document.querySelectorAll(".toc a");
  if (aside && toc.length && "IntersectionObserver" in window) {
    aside.classList.add("js");
    const byId = new Map([...toc].map((a) => [decodeURIComponent(a.hash.slice(1)), a]));
    const visible = new Set();
    const headings = [...byId.keys()].map((id) => document.getElementById(id)).filter(Boolean);
    const mark = () => {
      const first = headings.find((h) => visible.has(h.id));
      if (!first) return;
      const current = byId.get(first.id);
      toc.forEach((a) => a.classList.toggle("active", a === current));
      const group = current.closest(".toc-group");
      aside.querySelectorAll(".toc-group").forEach((g) => g.classList.toggle("current", g === group));
      // Keep the marked entry in view when the list is taller than the window.
      const top = current.offsetTop;
      if (top < aside.scrollTop + 40 || top > aside.scrollTop + aside.clientHeight - 40) aside.scrollTop = top - aside.clientHeight / 3;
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
    // "/" as on GitHub, or Ctrl/⌘K as on the dashboard.
    const slash = ev.key === "/" && !typing && !ev.ctrlKey && !ev.metaKey && !ev.altKey;
    const k = ev.key.toLowerCase() === "k" && (ev.ctrlKey || ev.metaKey) && !ev.altKey;
    if (slash || k) {
      ev.preventDefault();
      input.focus();
    }
  });

})();
