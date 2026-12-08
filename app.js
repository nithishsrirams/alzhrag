"use strict";

/* ===================================================================== config */
const DEFAULT_API = (location.protocol.startsWith("http") && ["localhost", "127.0.0.1"].includes(location.hostname))
  ? location.origin : "http://localhost:8000";
const MODES = {
  "hybrid_ic": "Ontology hybrid",
  "hybrid_ic+router": "Hybrid + router",
  "dense_only": "Dense only",
};
const SUGGESTIONS = [
  { kind: "Mechanism", q: "What is the role of RIPK1 in necroptosis in Alzheimer's disease?" },
  { kind: "Biomarker", q: "Which plasma biomarkers best predict amyloid PET positivity?" },
  { kind: "Treatment", q: "What did trials report about lecanemab and amyloid-related imaging abnormalities?" },
  { kind: "Genetics", q: "How does APOE4 affect microglial function?" },
];
const STORE_KEY = "alzhrag.conversations.v1";
const API_KEY = "alzhrag.api";
const MODE_KEY = "alzhrag.mode";

const state = {
  api: localStorage.getItem(API_KEY) || DEFAULT_API,
  mode: localStorage.getItem(MODE_KEY) || "hybrid_ic",
  online: false,
  busy: false,
  conversations: loadConversations(),
  current: null,
  samples: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, cls, html) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (html !== undefined) node.innerHTML = html;
  return node;
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ===================================================================== storage */
function loadConversations() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; } catch { return []; }
}
function saveConversations() {
  const keep = state.conversations.slice(0, 30);
  try { localStorage.setItem(STORE_KEY, JSON.stringify(keep)); }
  catch { localStorage.setItem(STORE_KEY, JSON.stringify(keep.slice(0, 8))); }
}

/* ===================================================================== engine status */
async function checkHealth() {
  const dot = $("#engineDot"), text = $("#engineText");
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const res = await fetch(state.api.replace(/\/$/, "") + "/api/health", { signal: ctrl.signal });
    clearTimeout(timer);
    const h = await res.json();
    state.online = true;
    dot.className = "dot " + (h.ollama ? "ok" : "warn");
    text.textContent = h.ollama ? `Engine online · ${h.model}` : "Engine online · Ollama not running";
  } catch {
    state.online = false;
    dot.className = "dot off";
    text.textContent = "Engine offline · demo answers";
  }
  $("#offlineBanner").hidden = state.online;
}

/* ===================================================================== markdown + citations */
function renderMarkdown(src, ctx) {
  const lines = esc(src.trim()).split(/\n/);
  let html = "", list = null;
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  let para = [];
  const flush = () => { if (para.length) { html += `<p>${inline(para.join(" "), ctx)}</p>`; para = []; } };
  for (const raw of lines) {
    const line = raw.trim();
    const ul = line.match(/^[-*•]\s+(.*)/), ol = line.match(/^\d+[.)]\s+(.*)/);
    if (!line) { flush(); closeList(); continue; }
    if (ul || ol) {
      flush();
      const kind = ul ? "ul" : "ol";
      if (list !== kind) { closeList(); html += `<${kind}>`; list = kind; }
      html += `<li>${inline((ul || ol)[1], ctx)}</li>`;
      continue;
    }
    closeList();
    if (/^evidence conflicts?:/i.test(line)) { flush(); html += `<span class="conflict">${inline(line, ctx)}</span>`; continue; }
    const h = line.match(/^#{1,4}\s+(.*)/);
    if (h) { flush(); html += `<p><strong>${inline(h[1], ctx)}</strong></p>`; continue; }
    para.push(line);
  }
  flush(); closeList();
  return html;
}
function inline(s, ctx) {
  s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
       .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, "$1<em>$2</em>")
       .replace(/`([^`]+)`/g, "<code>$1</code>");
  return s.replace(/\[((?:\s*[SK]\d+\s*[,;]?)+)\]/g, (_, inner) =>
    inner.split(/[,;\s]+/).filter(Boolean).map((tag) => {
      const kind = tag[0], n = +tag.slice(1);
      const ok = kind === "S" ? n <= (ctx?.nSources ?? 99) : n <= (ctx?.nTriples ?? 99);
      return ok ? `<button class="cite ${kind === "K" ? "k" : ""}" data-ref="${kind}${n}" type="button">${kind}${n}</button>` : `[${tag}]`;
    }).join(""));
}

/* ===================================================================== thread */
function clearThread() {
  $("#thread").innerHTML = "";
}
function showHero() {
  clearThread();
  const hero = el("div", "hero");
  hero.id = "hero";
  hero.innerHTML = `
    <div class="hero-orbit" aria-hidden="true"><span></span><span></span><span></span></div>
    <h1>Ask the <em>literature</em>.</h1>
    <p class="hero-sub">AlzhRAG reads 69,521 passages from 2023 Alzheimer's papers, walks a knowledge
      graph of 32,000 biomedical concepts, and answers with citations you can check.</p>
    <div class="suggestions" id="suggestions"></div>`;
  $("#thread").append(hero);
  const box = $("#suggestions");
  for (const s of SUGGESTIONS) {
    const b = el("button", "suggestion", `<span class="s-kind">${esc(s.kind)}</span><span class="s-q">${esc(s.q)}</span>`);
    b.type = "button";
    b.onclick = () => ask(s.q);
    box.append(b);
  }
}

function addUserMessage(text) {
  const m = el("div", "msg user");
  m.append(el("div", "bubble", esc(text)));
  $("#thread").append(m);
  scrollDown();
}

const AVATAR = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="2.6" fill="#2a1a05"/><circle cx="5" cy="7" r="1.6" fill="#2a1a05"/><circle cx="19" cy="6" r="1.4" fill="#2a1a05"/><circle cx="18" cy="18" r="1.7" fill="#2a1a05"/><path d="M12 12L5 7M12 12L19 6M12 12L18 18" stroke="#2a1a05" stroke-width="1.2"/></svg>`;

function addBotMessage(mode) {
  const m = el("div", "msg bot");
  m.append(el("div", "avatar", AVATAR));
  const body = el("div", "bot-body");
  const steps = mode === "dense_only"
    ? ["Searching passages", "Reranking evidence", "Writing answer"]
    : ["Linking concepts", "Walking the graph", "Reranking evidence", "Writing answer"];
  const pipe = el("div", "pipeline");
  steps.forEach((s) => pipe.append(el("span", "step", `<i></i>${s}`)));
  const answer = el("div", "answer");
  body.append(pipe, answer);
  m.append(body);
  $("#thread").append(m);
  scrollDown();
  return { root: m, body, pipe, answer, steps: [...pipe.children], timers: [] };
}

function setStep(view, idx) {
  view.steps.forEach((s, i) => { s.className = "step" + (i < idx ? " done" : i === idx ? " active" : ""); });
}
function animateRetrieval(view) {
  setStep(view, 0);
  const n = view.steps.length - 1;
  for (let i = 1; i < n; i++) view.timers.push(setTimeout(() => setStep(view, i), i * 550));
}
function stopTimers(view) { view.timers.forEach(clearTimeout); view.timers = []; }

function scrollDown() {
  const t = $("#thread");
  if (t.scrollHeight - t.scrollTop - t.clientHeight < 260) t.scrollTop = t.scrollHeight;
}

/* ===================================================================== evidence panel */
function pmcLink(pmcid) {
  if (!pmcid) return null;
  const id = String(pmcid).toUpperCase().startsWith("PMC") ? pmcid : "PMC" + pmcid;
  return `https://pmc.ncbi.nlm.nih.gov/articles/${encodeURIComponent(id)}/`;
}

function renderEvidence(view, data, done) {
  view.body.querySelector(".evidence")?.remove();
  view.body.querySelector(".meta")?.remove();
  const r = data.retrieval;
  const cited = new Set((done?.cited_sources) || []);
  const citedK = new Set((done?.cited_triples) || []);
  const ev = el("div", "evidence");
  const tabs = el("div", "tabs");
  tabs.setAttribute("role", "tablist");
  const hasKG = (r.graph?.nodes?.length || 0) > 0 || r.triples.length > 0;
  const panes = {};
  const mk = (id, label, count) => {
    const b = el("button", "tab", `${label}<span class="count">${count}</span>`);
    b.type = "button"; b.setAttribute("role", "tab"); b.dataset.tab = id;
    b.onclick = () => selectTab(ev, id);
    tabs.append(b);
  };
  mk("sources", "Sources", r.sources.length);
  if (hasKG) mk("kg", "Knowledge graph", r.graph?.n_expanded ?? r.triples.length);
  ev.append(tabs);

  /* sources */
  const sp = el("div", "tab-panel"); sp.dataset.pane = "sources";
  const list = el("div", "sources");
  for (const s of r.sources) {
    const link = pmcLink(s.pmcid);
    const card = el("div", "source");
    card.id = `${view.root.dataset.id}-S${s.n}`;
    card.innerHTML = `
      <div class="source-head">
        <span class="source-n">S${s.n}</span>
        ${link ? `<a class="source-doc" href="${link}" target="_blank" rel="noopener">${esc(s.pmcid)} ↗</a>` : `<span class="source-doc">${esc(s.pmcid || "unknown")}</span>`}
        ${cited.has(s.n) ? `<span class="source-cited">cited</span>` : ""}
        <span class="source-sec">${esc(s.section || "")}</span>
      </div>
      <p class="source-text">${esc(s.text)}</p>`;
    const more = el("button", "more", "Show full passage");
    more.type = "button";
    more.onclick = () => { card.classList.toggle("open"); more.textContent = card.classList.contains("open") ? "Show less" : "Show full passage"; };
    card.append(more);
    list.append(card);
  }
  sp.append(list);
  ev.append(sp); panes.sources = sp;

  /* knowledge graph */
  if (hasKG) {
    const kp = el("div", "tab-panel"); kp.dataset.pane = "kg";
    if (r.seeds?.length) {
      kp.append(el("div", "seeds", "Concepts found in your question: " + r.seeds.map((s) =>
        `<span class="seed-pill">${esc(s.label)}<small>${s.method === "synonym" ? "exact" : "semantic"}</small></span>`).join("")));
    }
    const grid = el("div", "kg");
    const left = el("div");
    left.append(drawConstellation(r.graph));
    left.append(el("div", "kg-legend",
      `<span><b style="background:var(--amber)"></b>from your question</span><span><b style="background:var(--lilac)"></b>reached by graph expansion</span><span>size = weight</span>`));
    const facts = el("ul", "facts");
    r.triples.forEach((t) => {
      const li = el("li", "fact");
      li.id = `${view.root.dataset.id}-K${t.n}`;
      li.innerHTML = `<span class="fact-n">K${t.n}</span><span><span class="ent">${esc(t.subject)}</span> <span class="pred">${esc(t.predicate.replace(/_/g, " "))}</span> <span class="ent">${esc(t.object)}</span>${citedK.has(t.n) ? ` <span class="source-cited">cited</span>` : ""}</span>`;
      facts.append(li);
    });
    if (!r.triples.length) facts.append(el("li", "fact", `<span></span><span style="color:var(--text-3)">No KG facts for this question.</span>`));
    grid.append(left, facts);
    kp.append(grid);
    ev.append(kp); panes.kg = kp;
  }
  view.body.append(ev);
  selectTab(ev, "sources");

  /* meta line */
  const t = { ...(r.timing || {}), ...(done?.timing || {}) };
  const meta = el("div", "meta");
  const parts = [];
  if (t.retrieval_s != null) parts.push(`retrieval <b>${(+t.retrieval_s).toFixed(2)}s</b>`);
  if (t.linking_expansion_s) parts.push(`graph walk <b>${(t.linking_expansion_s * 1000).toFixed(0)} ms</b>`);
  if (t.generation_s != null) parts.push(`writing <b>${(+t.generation_s).toFixed(1)}s</b>`);
  if (r.graph?.n_expanded) parts.push(`<b>${r.graph.n_expanded}</b> concepts explored`);
  if (r.route) parts.push(`router: <b>${esc(r.route)}</b>`);
  parts.push(`mode: <b>${esc(MODES[data.mode] || data.mode)}</b>`);
  meta.innerHTML = parts.map((p) => `<span>${p}</span>`).join("");
  view.body.append(meta);
}

function selectTab(ev, id) {
  ev.querySelectorAll(".tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === id)));
  ev.querySelectorAll(".tab-panel").forEach((p) => { p.hidden = p.dataset.pane !== id; });
}

/* citation chip clicks (delegated) */
document.addEventListener("click", (e) => {
  const chip = e.target.closest(".cite");
  if (!chip) return;
  const msg = chip.closest(".msg");
  const ref = chip.dataset.ref;
  const ev = msg.querySelector(".evidence");
  if (!ev) return;
  selectTab(ev, ref[0] === "K" ? "kg" : "sources");
  const target = document.getElementById(`${msg.dataset.id}-${ref}`);
  if (target) {
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.classList.add("flash");
    setTimeout(() => target.classList.remove("flash"), 1600);
  }
});

/* ===================================================================== constellation */
function drawConstellation(graph) {
  const NS = "http://www.w3.org/2000/svg";
  const W = 680, H = 400, cx = W / 2, cy = H / 2;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "constellation");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Concept graph explored for this question");
  const nodes = (graph?.nodes || []).slice();
  if (!nodes.length) return svg;

  const parent = {};
  (graph.links || []).forEach((l) => { parent[l.target] = l.source; });
  const ringOf = (n) => (n.seed ? 0 : Math.min(2, Math.max(1, n.hops)));
  const byRing = [[], [], []];
  nodes.forEach((n) => byRing[ringOf(n)].push(n));
  const nSeed = byRing[0].length;
  const radius = [nSeed > 1 ? Math.min(78, 26 + 13 * nSeed) : 0, 122, 172];
  const pos = {}, angle = {};
  byRing.forEach((ring, ri) => {
    // order each ring by the angle of the node's parent so branches stay together
    ring.sort((a, b) => ((angle[parent[a.id]] ?? 0) - (angle[parent[b.id]] ?? 0)) || (b.weight - a.weight));
    ring.forEach((n, i) => {
      const a = (i / Math.max(1, ring.length)) * Math.PI * 2 - Math.PI / 2 + ri * 0.35;
      angle[n.id] = a;
      pos[n.id] = { x: cx + Math.cos(a) * radius[ri] * 1.55, y: cy + Math.sin(a) * radius[ri] * 1.0 };
    });
  });

  for (const l of graph.links || []) {
    const a = pos[l.source], b = pos[l.target];
    if (!a || !b) continue;
    const line = document.createElementNS(NS, "line");
    Object.entries({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: "edge" }).forEach(([k, v]) => line.setAttribute(k, v));
    svg.append(line);
  }
  const maxW = Math.max(...nodes.map((n) => n.weight), 0.01);
  const labelled = new Set(nodes.filter((n) => n.seed).concat(nodes.filter((n) => !n.seed).sort((a, b) => b.weight - a.weight).slice(0, 8)).map((n) => n.id));
  const tip = $("#tooltip");
  for (const n of nodes) {
    const p = pos[n.id];
    const g = document.createElementNS(NS, "g");
    g.setAttribute("class", "node" + (n.seed ? " seed" : ""));
    const r = 3 + 8 * Math.sqrt(n.weight / maxW);
    if (n.seed) {
      const halo = document.createElementNS(NS, "circle");
      Object.entries({ cx: p.x, cy: p.y, r: r + 5, class: "halo" }).forEach(([k, v]) => halo.setAttribute(k, v));
      g.append(halo);
    }
    const c = document.createElementNS(NS, "circle");
    Object.entries({ cx: p.x, cy: p.y, r }).forEach(([k, v]) => c.setAttribute(k, v));
    c.style.opacity = n.seed ? 1 : 0.45 + 0.55 * (n.weight / maxW);
    g.append(c);
    if (labelled.has(n.id)) {
      const t = document.createElementNS(NS, "text");
      const right = p.x >= cx;
      t.setAttribute("x", p.x + (right ? r + 4 : -(r + 4)));
      t.setAttribute("y", p.y + 3.5);
      t.setAttribute("text-anchor", right ? "start" : "end");
      const max = n.seed ? 30 : 22;
      const label = n.label.length > max ? n.label.slice(0, max - 1) + "…" : n.label;
      t.textContent = label;
      g.append(t);
    }
    g.addEventListener("mouseenter", (e) => {
      tip.innerHTML = `<b>${esc(n.label)}</b>${n.seed ? "in your question" : `${n.hops} hop${n.hops === 1 ? "" : "s"} away`}` +
        `<br>weight ${n.weight.toFixed(3)}${n.specificity != null ? ` · specificity ${(+n.specificity).toFixed(2)}` : ""}` +
        (n.semtype ? `<br>${esc(String(n.semtype).replace(/_/g, " ").toLowerCase())}` : "");
      tip.hidden = false;
      moveTip(e);
    });
    g.addEventListener("mousemove", moveTip);
    g.addEventListener("mouseleave", () => { tip.hidden = true; });
    svg.append(g);
  }
  return svg;
}
function moveTip(e) {
  const tip = $("#tooltip");
  tip.style.left = Math.min(e.clientX + 14, innerWidth - 280) + "px";
  tip.style.top = e.clientY + 14 + "px";
}

/* ===================================================================== asking */
async function ask(question) {
  question = question.trim();
  if (!question || state.busy) return;
  state.busy = true;
  $("#send").disabled = true;

  if (!state.current) {
    state.current = { id: "c" + Date.now(), title: question.slice(0, 80), messages: [] };
    state.conversations.unshift(state.current);
    clearThread();
  }
  $("#topbarTitle").textContent = state.current.title;
  addUserMessage(question);
  state.current.messages.push({ role: "user", text: question });

  const mode = state.mode;
  const view = addBotMessage(mode);
  view.root.dataset.id = "m" + Date.now();
  const record = { role: "bot", mode, question, retrieval: null, answer: "", done: null };
  animateRetrieval(view);

  let raf = 0;
  const paint = (final) => {
    const ctx = { nSources: record.retrieval?.sources.length, nTriples: record.retrieval?.triples.length };
    let html = renderMarkdown(record.answer, ctx);
    if (!final) {
      const caret = `<span class="caret"></span>`;
      html = /<\/(p|li|span)>(<\/[uo]l>)?$/.test(html) ? html.replace(/(<\/(?:p|li|span)>)((?:<\/[uo]l>)?)$/, caret + "$1$2") : html + caret;
    }
    view.answer.innerHTML = html;
    if (final && /retrieved sources do not answer/i.test(record.answer)) view.answer.classList.add("abstain");
    scrollDown();
  };
  const handlers = {
    retrieval(d) {
      record.retrieval = d;
      stopTimers(view);
      setStep(view, view.steps.length - 1);
      renderEvidence(view, record, null);
      paint(false);
    },
    token(d) {
      record.answer += d.t;
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(false); });
    },
    done(d) {
      record.done = d;
      record.answer = d.answer || record.answer;
      setStep(view, view.steps.length);
      cancelAnimationFrame(raf);
      paint(true);
      if (record.retrieval) renderEvidence(view, record, d);
    },
    error(d) { throw new Error(d.error || "Unknown error"); },
  };

  try {
    if (state.online) await streamAsk(question, mode, handlers);
    else await playDemo(question, mode, handlers);
  } catch (err) {
    stopTimers(view);
    view.pipe.remove();
    view.answer.innerHTML = `<div class="error">${esc(err.message || String(err))}</div>`;
    record.error = err.message || String(err);
  } finally {
    state.current.messages.push(record);
    saveConversations();
    renderHistory();
    state.busy = false;
    $("#send").disabled = false;
    $("#input").focus();
  }
}

async function streamAsk(question, mode, handlers) {
  const res = await fetch(state.api.replace(/\/$/, "") + "/api/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, mode }),
  });
  if (!res.ok || !res.body) {
    let msg = `Engine error (${res.status})`;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = (block.match(/^event: (.*)$/m) || [])[1];
      const data = (block.match(/^data: (.*)$/m) || [])[1];
      if (ev && data && handlers[ev]) handlers[ev](JSON.parse(data));
    }
  }
}

/* demo: recorded answers when the engine is offline (e.g. on GitHub Pages) */
async function playDemo(question, mode, handlers) {
  if (!state.samples) {
    try { state.samples = await (await fetch("samples.json")).json(); } catch { state.samples = []; }
  }
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const sample = state.samples.find((s) => norm(s.question) === norm(question) && (s.mode === mode))
              || state.samples.find((s) => norm(s.question) === norm(question));
  if (!sample) {
    throw new Error("The engine is offline, so only the suggested questions have recorded answers. Start the engine (Engine settings) to ask anything.");
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(1700);
  handlers.retrieval(sample.retrieval);
  const words = sample.answer.match(/\S+\s*/g) || [];
  for (const w of words) { handlers.token({ t: w }); await wait(18); }
  handlers.done({ ...sample.done, answer: sample.answer });
  const last = [...document.querySelectorAll(".msg.bot .meta")].pop();
  if (last) last.insertAdjacentHTML("beforeend", `<span class="demo-tag">recorded answer</span>`);
}

/* ===================================================================== history */
function renderHistory() {
  const ul = $("#history");
  ul.innerHTML = "";
  if (!state.conversations.length) { ul.append(el("li", "empty", "Your questions appear here.")); return; }
  for (const c of state.conversations) {
    const li = el("li");
    const b = el("button", c === state.current ? "active" : "", esc(c.title));
    b.type = "button";
    b.onclick = () => openConversation(c);
    li.append(b);
    ul.append(li);
  }
}

function openConversation(c) {
  if (state.busy) return;
  state.current = c;
  clearThread();
  $("#topbarTitle").textContent = c.title;
  for (const m of c.messages) {
    if (m.role === "user") { addUserMessage(m.text); continue; }
    const view = addBotMessage(m.mode);
    view.root.dataset.id = "m" + Math.random().toString(36).slice(2);
    view.pipe.remove();
    if (m.error) { view.answer.innerHTML = `<div class="error">${esc(m.error)}</div>`; continue; }
    const ctx = { nSources: m.retrieval?.sources.length, nTriples: m.retrieval?.triples.length };
    view.answer.innerHTML = renderMarkdown(m.answer, ctx);
    if (m.retrieval) renderEvidence(view, m, m.done);
  }
  renderHistory();
  closeSidebar();
}

function newConversation() {
  if (state.busy) return;
  state.current = null;
  $("#topbarTitle").textContent = "New conversation";
  showHero();
  renderHistory();
  closeSidebar();
  $("#input").focus();
}

/* ===================================================================== UI wiring */
function setMode(mode) {
  state.mode = MODES[mode] ? mode : "hybrid_ic";
  localStorage.setItem(MODE_KEY, state.mode);
  document.querySelectorAll("#modes button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.mode === state.mode)));
  $("#modeChip").textContent = MODES[state.mode];
}
function closeSidebar() { $("#sidebar").classList.remove("open"); }

function openSettings() {
  $("#apiUrl").value = state.api;
  $("#settings").showModal();
}

function init() {
  setMode(state.mode);
  showHero();
  renderHistory();
  checkHealth();
  setInterval(checkHealth, 15000);

  document.querySelectorAll("#modes button").forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
  $("#newChat").onclick = newConversation;
  $("#menuBtn").onclick = () => $("#sidebar").classList.toggle("open");
  $("#settingsBtn").onclick = openSettings;
  $("#bannerSettings").onclick = openSettings;
  $("#settings").addEventListener("close", () => {
    if ($("#settings").returnValue === "save") {
      const v = $("#apiUrl").value.trim() || DEFAULT_API;
      state.api = v.replace(/\/$/, "");
      localStorage.setItem(API_KEY, state.api);
      checkHealth();
    }
  });

  const input = $("#input");
  const grow = () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 180) + "px"; };
  input.addEventListener("input", grow);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#composer").requestSubmit(); }
  });
  $("#composer").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = input.value;
    if (!q.trim()) return;
    input.value = ""; grow();
    ask(q);
  });
  startSynapses();
}

/* ===================================================================== background */
function startSynapses() {
  const cv = $("#synapses");
  const ctx = cv.getContext("2d");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let pts = [], w = 0, h = 0;
  const resize = () => {
    w = cv.width = innerWidth * devicePixelRatio; h = cv.height = innerHeight * devicePixelRatio;
    cv.style.width = innerWidth + "px"; cv.style.height = innerHeight + "px";
    const n = Math.round((innerWidth * innerHeight) / 26000);
    pts = Array.from({ length: n }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.18 * devicePixelRatio, vy: (Math.random() - 0.5) * 0.18 * devicePixelRatio,
      amber: Math.random() < 0.18, r: (Math.random() * 1.4 + 0.6) * devicePixelRatio,
    }));
  };
  resize();
  addEventListener("resize", resize);
  const link = 140 * devicePixelRatio;
  const frame = () => {
    ctx.clearRect(0, 0, w, h);
    for (const p of pts) {
      if (!reduce) { p.x += p.vx; p.y += p.vy; }
      if (p.x < 0 || p.x > w) p.vx *= -1;
      if (p.y < 0 || p.y > h) p.vy *= -1;
    }
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d < link) {
          ctx.strokeStyle = `rgba(185,166,255,${0.16 * (1 - d / link)})`;
          ctx.lineWidth = devicePixelRatio * 0.7;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
      }
    }
    for (const p of pts) {
      ctx.fillStyle = p.amber ? "rgba(244,184,96,0.8)" : "rgba(185,166,255,0.55)";
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
    }
    if (!reduce) requestAnimationFrame(frame);
  };
  frame();
}

init();
