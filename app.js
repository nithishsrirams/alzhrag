"use strict";

/* ===================================================================== config */
// When the engine itself serves this page (locally or through its tunnel), talk to that same origin.
const SERVED_BY_ENGINE = location.protocol.startsWith("http") &&
  (["localhost", "127.0.0.1"].includes(location.hostname) ||
   /\.(trycloudflare\.com|lhr\.life|localhost\.run)$/.test(location.hostname));
const DEFAULT_API = SERVED_BY_ENGINE ? location.origin : "http://localhost:8000";
const MODES = {
  "hybrid_ic": "Text + knowledge graph",
  "hybrid_ic+router": "With question router",
  "dense_only": "Text only",
};
const SUGGESTIONS = [
  { kind: "Mechanism", q: "What is the role of RIPK1 in necroptosis in Alzheimer's disease?" },
  { kind: "Biomarker", q: "Which plasma biomarkers best predict amyloid PET positivity?" },
  { kind: "Treatment", q: "What did trials report about lecanemab and amyloid-related imaging abnormalities?" },
  { kind: "Genetics", q: "How does APOE4 affect microglial function?" },
];
const STORE_KEY = "alzhrag.conversations.v2";
const SESSION_KEY = "alzhrag.session";
const API_KEY = "alzhrag.api";
const MODE_KEY = "alzhrag.mode";
const ACCESS_KEY = "alzhrag.key";

/* A share link looks like …/alzhrag/#engine=https://xyz.trycloudflare.com&key=SECRET.
   It is a #fragment, so the key never reaches GitHub's servers; we store it and clear the address bar. */
(function readShareLink() {
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  const engine = hash.get("engine"), key = hash.get("key");
  if (!engine && !key) return;
  if (engine && /^https?:\/\//.test(engine)) localStorage.setItem(API_KEY, engine.replace(/\/$/, ""));
  else if (key && SERVED_BY_ENGINE) localStorage.setItem(API_KEY, location.origin);
  if (key) localStorage.setItem(ACCESS_KEY, key);
  history.replaceState(null, "", location.pathname + location.search);
})();

const state = {
  api: localStorage.getItem(API_KEY) || DEFAULT_API,
  key: localStorage.getItem(ACCESS_KEY) || "",
  mode: localStorage.getItem(MODE_KEY) || "hybrid_ic",
  online: false,
  busy: false,
  user: null,
  conversations: [],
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
const userKey = () => `${STORE_KEY}:${state.user?.email || "anon"}`;
function loadConversations() {
  try { return JSON.parse(localStorage.getItem(userKey())) || []; } catch { return []; }
}
function saveConversations() {
  const keep = state.conversations.slice(0, 30);
  try { localStorage.setItem(userKey(), JSON.stringify(keep)); }
  catch { localStorage.setItem(userKey(), JSON.stringify(keep.slice(0, 8))); }
}

/* ===================================================================== sign in */
async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function accountFor(email) {
  return (window.ALZHRAG_ACCOUNTS || []).find((a) => a.email === email);
}
async function signIn(email, password) {
  email = email.trim().toLowerCase();
  const acct = accountFor(email);
  if (!acct) return null;
  return (await sha256(`alzhrag:${email}:${password}`)) === acct.hash ? acct : null;
}
function showLogin() {
  $("#app").hidden = true;
  $("#login").hidden = false;
  $("#password").value = "";
  $("#loginError").hidden = true;
  setTimeout(() => $("#email").focus(), 0);
}
function enterApp(acct) {
  state.user = { email: acct.email, name: acct.name };
  localStorage.setItem(SESSION_KEY, JSON.stringify(state.user));
  state.conversations = loadConversations();
  state.current = null;
  $("#userName").textContent = acct.name;
  $("#userEmail").textContent = acct.email;
  $("#userInitial").textContent = acct.name.replace(/^Dr\.?\s*/, "").charAt(0).toUpperCase();
  $("#login").hidden = true;
  $("#app").hidden = false;
  newConversation();
}
function signOut() {
  if (state.busy) return;
  localStorage.removeItem(SESSION_KEY);
  state.user = null;
  state.conversations = [];
  state.current = null;
  showLogin();
}
function wireLogin() {
  const form = $("#loginForm"), err = $("#loginError"), btn = $("#loginBtn");
  $("#pwToggle").onclick = () => {
    const pw = $("#password");
    const show = pw.type === "password";
    pw.type = show ? "text" : "password";
    $("#pwToggle").textContent = show ? "Hide" : "Show";
    $("#pwToggle").setAttribute("aria-label", show ? "Hide password" : "Show password");
  };
  [$("#email"), $("#password")].forEach((i) => i.addEventListener("input", () => { err.hidden = true; }));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("#email").value, pw = $("#password").value;
    if (!email.trim() || !pw) { err.textContent = "Enter your email and password."; err.hidden = false; return; }
    btn.disabled = true;
    const acct = await signIn(email, pw);
    btn.disabled = false;
    if (!acct) { err.textContent = "That email and password don't match a demo account."; err.hidden = false; $("#password").select(); return; }
    enterApp(acct);
  });
}

/* ===================================================================== engine status */
function authHeaders(extra = {}) {
  return state.key ? { ...extra, "X-AlzhRAG-Key": state.key } : extra;
}

async function checkHealth() {
  const dot = $("#engineDot"), text = $("#engineText");
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const res = await fetch(state.api.replace(/\/$/, "") + "/api/health", { signal: ctrl.signal, headers: authHeaders() });
    clearTimeout(timer);
    const h = await res.json();
    if (h.authorized === false) {
      state.online = false;
      dot.className = "dot warn";
      text.textContent = state.key ? "Engine found · access key rejected" : "Engine found · access key needed";
      if (!state.bannerDefault) state.bannerDefault = $("#bannerText").innerHTML;
      $("#bannerText").innerHTML = state.key
        ? "<strong>Access key rejected.</strong> The engine restarted with a new key, or it was mistyped. Open the latest share link, or paste the key under Settings."
        : "<strong>Access key needed.</strong> This engine is reachable but private. Open the full share link printed by the engine, or paste its key under Settings.";
      $("#offlineBanner").hidden = false;
      return;
    }
    state.online = true;
    dot.className = "dot " + (h.ollama ? "ok" : "warn");
    text.textContent = h.ollama ? `Engine online · ${h.model}` : "Engine online · Ollama not running";
  } catch {
    state.online = false;
    if (state.bannerDefault) $("#bannerText").innerHTML = state.bannerDefault;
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
  const w = el("div", "welcome");
  const first = (state.user?.name || "").replace(/^Dr\.?\s*/, "");
  w.innerHTML = `
    <div class="kicker">${first ? `Welcome, ${esc(first)}` : "Welcome"}</div>
    <h1>What would you like to know about Alzheimer's research?</h1>
    <p>Answers are written only from passages in 2023 PubMed Central papers and facts from an Alzheimer's
      knowledge graph. Every sentence is cited, so you can check it against the source. After an answer,
      ask for <em>a table</em>, <em>a summary</em> or <em>reading links</em> and the MCP tools build them from it.</p>
    <div class="examples" id="suggestions"></div>`;
  $("#thread").append(w);
  const box = $("#suggestions");
  for (const s of SUGGESTIONS) {
    const b = el("button", "example", `<span class="ex-kind">${esc(s.kind)}</span><span class="ex-q">${esc(s.q)}</span><span class="ex-go" aria-hidden="true">→</span>`);
    b.type = "button";
    b.onclick = () => ask(s.q);
    box.append(b);
  }
}

function addUserMessage(text) {
  const m = el("div", "msg user");
  m.append(el("div", "q-label", "Question"), el("div", "q-text", esc(text)));
  $("#thread").append(m);
  scrollDown();
}


function addBotMessage(mode) {
  const m = el("div", "msg bot");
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
        `<span class="seed-pill">${esc(s.label)}<small>${s.method === "synonym" ? "exact match" : "similar"}</small></span>`).join("")));
    }
    const grid = el("div", "kg");
    const left = el("div");
    left.append(drawConstellation(r.graph));
    left.append(el("div", "kg-legend",
      `<span><b style="background:var(--brick)"></b>in your question</span><span><b style="background:var(--sage)"></b>reached through the graph</span><span>size = weight</span>`));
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
/* ===================================================================== MCP tools */
const TOOL_LABELS = { create_table: "Table creator", summarize: "Summarizer", generate_links: "Link generator" };
const TOOL_HINT = /\b(table|tabulate|tabular|spreadsheet|csv|summari[sz]e|summary|tl;?dr|recap|key (points|takeaways)|links?|urls?|read more|further reading|references|reading list)\b/i;

function toTurn(rec) {
  const r = rec.retrieval || {};
  const nodes = r.graph?.nodes || [];
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const concepts = (r.seeds || []).map((s) => ({ id: s.id, label: s.label, semtype: byId[s.id]?.semtype || null }));
  nodes.filter((n) => !n.seed).sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, 10 - concepts.length))
    .forEach((n) => concepts.push({ id: n.id, label: n.label, semtype: n.semtype || null }));
  return {
    question: rec.question, answer: rec.answer,
    sources: (r.sources || []).map((s) => ({ n: s.n, pmcid: s.pmcid, section: s.section, text: (s.text || "").slice(0, 1200) })),
    triples: (r.triples || []).map((t) => ({ n: t.n, text: t.text })),
    concepts,
  };
}
function historyTurns() {
  return (state.current?.messages || []).filter((m) => m.role === "bot" && m.answer && m.retrieval).map(toTurn).slice(-8);
}

const pmcHref = (pmcid) => pmcLink(pmcid);
function csvCell(v) { v = String(v ?? ""); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }
function download(name, text, type) {
  const a = el("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
  document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function flashButton(b, text) { const old = b.textContent; b.textContent = text; setTimeout(() => (b.textContent = old), 1400); }

function renderTool(view, d) {
  view.body.querySelector(".tool-card")?.remove();
  const res = d.result || {};
  const card = el("div", "tool-card");
  const head = el("div", "tool-head", `<span class="tool-tag">${esc(d.label || TOOL_LABELS[d.name] || d.name)}<small>MCP tool</small></span>`);
  card.append(head);
  if (!res.ok) {
    card.append(el("p", "tool-empty", esc(res.error || "The tool returned nothing.")));
  } else if (d.name === "create_table") {
    const cols = res.columns || [];
    const actions = el("div", "tool-actions");
    const md = el("button", "", "Copy as Markdown"); md.type = "button";
    md.onclick = async () => { try { await navigator.clipboard.writeText(res.markdown); flashButton(md, "Copied"); } catch { flashButton(md, "Copy failed"); } };
    const csv = el("button", "", "Download CSV"); csv.type = "button";
    csv.onclick = () => {
      const lines = [[...cols, "Sources"].map(csvCell).join(",")].concat(res.rows.map((r) =>
        [...r.cells, [...new Set(r.sources.map((x) => x.pmcid))].join("; ")].map(csvCell).join(",")));
      download((res.title || "alzhrag-table").replace(/[^\w-]+/g, "_").slice(0, 60) + ".csv", lines.join("\n"), "text/csv");
    };
    actions.append(md, csv);
    head.append(actions);
    card.append(el("h3", "tool-title", esc(res.title || "")));
    const rows = res.rows.map((r) => `<tr>${r.cells.map((c) => `<td>${esc(c)}</td>`).join("")}<td class="src">${
      [...new Map(r.sources.map((x) => [x.pmcid, x])).values()].map((x) =>
        `<a href="${pmcHref(x.pmcid)}" target="_blank" rel="noopener">${esc(x.pmcid)}</a>`).join("<br>") || "–"}</td></tr>`).join("");
    card.append(el("div", "table-scroll", `<table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}<th>Source</th></tr></thead><tbody>${rows}</tbody></table>`));
    if (res.note) card.append(el("p", "tool-note", esc(res.note)));
  } else if (d.name === "summarize") {
    const styleName = { brief: "brief", bullets: "key points", plain: "plain language", abstract: "mini-abstract" }[res.style] || res.style;
    head.querySelector(".tool-tag small").textContent = `MCP tool · ${styleName}`;
    const urls = Object.fromEntries((res.sources || []).map((x) => [x.n, x]));
    let html = renderMarkdown((res.text || "").replace(/\s*\[K\d+(?:\s*,\s*K?\d+)*\]/g, ""), { nSources: 0, nTriples: 0 });
    html = html.replace(/\[S(\d+)\]/g, (m, n) => urls[n] ? `<a class="cite" href="${urls[n].url}" target="_blank" rel="noopener" title="${esc(urls[n].pmcid)}">S${n}</a>` : "");
    card.append(el("div", "tool-summary", html));
    const copy = el("button", "", "Copy"); copy.type = "button";
    copy.onclick = async () => { try { await navigator.clipboard.writeText(res.text); flashButton(copy, "Copied"); } catch {} };
    const a = el("div", "tool-actions"); a.append(copy); head.append(a);
  } else if (d.name === "generate_links") {
    let html = "";
    if (res.articles?.length) {
      html += `<h4>Articles behind this answer</h4><ul class="link-list">` + res.articles.map((x) =>
        `<li><a href="${x.url}" target="_blank" rel="noopener">${esc(x.pmcid)} on PubMed Central</a>${x.cited ? ` <span class="source-cited">cited</span>` : ""}
          <span class="muted"> · ${esc((x.sections || []).slice(0, 2).join("; "))}</span>
          <a class="alt" href="${x.europepmc}" target="_blank" rel="noopener">Europe PMC</a></li>`).join("") + "</ul>";
    }
    if (res.concepts?.length) {
      html += `<h4>Concepts</h4><ul class="link-list concepts">` + res.concepts.map((c) =>
        `<li><span class="c-label">${esc(c.label)}</span>${c.links.map((l) => `<a class="pill" href="${l.url}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join("")}</li>`).join("") + "</ul>";
    }
    if (res.searches?.length) {
      html += `<h4>Search further</h4><ul class="link-list">` + res.searches.map((x) => `<li><a href="${x.url}" target="_blank" rel="noopener">${esc(x.label)}</a></li>`).join("") + "</ul>";
    }
    card.append(el("div", "tool-links", html));
  }
  const meta = [];
  if (d.turns_used) meta.push(`built from ${d.turns_used} answer${d.turns_used === 1 ? "" : "s"}`);
  if (d.tool_s != null) meta.push(`${(+d.tool_s).toFixed(1)}s`);
  if (meta.length) card.append(el("div", "tool-meta", meta.join(" · ")));
  view.answer.insertAdjacentElement("afterend", card);
  scrollDown();
}

/* ===================================================================== orchestrator: confidence, history, web */
function timeAgo(sec) {
  const d = Math.max(0, Date.now() / 1000 - sec);
  if (d < 90) return "just now";
  if (d < 5400) return `${Math.round(d / 60)} min ago`;
  if (d < 129600) return `${Math.round(d / 3600)} h ago`;
  return `${Math.round(d / 86400)} days ago`;
}

function renderConfidence(view, c) {
  view.body.querySelector(".verdict")?.remove();
  if (!c) return;
  const pct = Math.round(c.confidence * 100);
  const low = c.level === "low";
  const v = el("div", "verdict " + (low ? "low" : "high"));
  const label = c.refusal ? "Not in the 2023 corpus" : low ? "Low confidence" : "High confidence";
  v.innerHTML = `
    <div class="v-meter" role="img" aria-label="Confidence ${pct}%"><span style="width:${Math.max(pct, 2)}%"></span><i style="left:${Math.round(c.threshold * 100)}%"></i></div>
    <div class="v-text"><strong>${label} · ${(c.confidence).toFixed(2)}</strong>
      <span>${esc(c.reason || "")}${low ? " Related papers from a live literature search are below." : ""}</span>
      <small>Threshold ${c.threshold}. Score = calibrated chance the answer is correct, from an answer check by the model and the strength of the cited evidence.</small></div>`;
  view.answer.after(v);
}

function renderCached(view, d, record) {
  view.body.querySelector(".cached-note")?.remove();
  if (!d) return;
  const same = d.question.trim().toLowerCase() === record.question.trim().toLowerCase();
  const n = el("div", "cached-note");
  n.innerHTML = `<span><strong>From history</strong> · ${same ? "asked before" : `matches “${esc(d.question)}”`} (similarity ${d.similarity.toFixed(2)}, ${timeAgo(d.asked_at)}). Reused instead of searching again.</span>`;
  const b = el("button", "", "Ask fresh"); b.type = "button";
  b.onclick = () => ask(record.question, { fresh: true });
  n.append(b);
  view.answer.before(n);
}

function renderWeb(view, d) {
  view.body.querySelector(".web-card")?.remove();
  if (!d) return;
  const res = d.result || {};
  const card = el("div", "tool-card web-card");
  card.append(el("div", "tool-head", `<span class="tool-tag">Web search<small>MCP tool · ${esc(res.source || "PubMed")}${res.hits ? ` · ${res.hits.toLocaleString()} matches` : ""}</small></span>`));
  if (res.papers?.length) {
    const ul = el("ul", "link-list papers");
    res.papers.forEach((p) => {
      const meta = [p.authors, p.journal, p.year].filter(Boolean).map(esc).join(" · ");
      ul.append(el("li", "", `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.title)}</a>
        <div class="p-meta">${meta}${p.open_access ? ' <span class="oa">open access</span>' : ""}</div>`));
    });
    card.append(ul);
  } else {
    card.append(el("p", "tool-empty", esc(res.error ? "The live search could not be reached. Use the search links below." : "No papers matched. Try the search links below.")));
  }
  const links = el("div", "web-links");
  (res.searches || []).forEach((s) => links.append(el("a", "pill", esc(s.label) + " ↗")));
  [...links.children].forEach((a, i) => { a.href = res.searches[i].url; a.target = "_blank"; a.rel = "noopener"; });
  links.prepend(el("span", "muted", "Search for yourself:"));
  card.append(links);
  (view.body.querySelector(".verdict") || view.answer).after(card);
}

function addQuickActions(view, record) {
  view.body.querySelector(".quick")?.remove();
  if (!record.answer || record.done?.tool_only) return;
  const q = el("div", "quick");
  [["table", "Make a table", "Make a table from this answer"],
   ["summary", "Summarize", "Summarize this answer in key points"],
   ["links", "Reading links", "Give me reading links for this answer"]].forEach(([tool, label, text]) => {
    const b = el("button", "", label); b.type = "button";
    b.onclick = () => ask(text, { tool, turns: [toTurn(record)] });
    q.append(b);
  });
  view.body.append(q);
}

async function ask(question, opts = {}) {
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
  const record = { role: "bot", mode, question, retrieval: null, answer: "", done: null, tool: null };
  const history = opts.turns || historyTurns();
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
    stage(d) {
      if (d.stage === "checking" || d.stage === "web") {
        stopTimers(view);
        view.steps.forEach((s) => (s.className = "step done"));
        const st = el("span", "step active", `<i></i>${d.stage === "checking" ? "Checking the answer" : "Searching PubMed"}`);
        view.pipe.append(st); view.steps.push(st);
        return;
      }
      if (d.stage !== "tool") return;
      stopTimers(view);
      if (!record.retrieval) { view.pipe.innerHTML = ""; view.steps = []; }
      view.steps.forEach((s) => (s.className = "step done"));
      const st = el("span", "step active", `<i></i>Running ${esc(TOOL_LABELS[d.tool] || d.tool)}`);
      view.pipe.append(st); view.steps.push(st);
    },
    tool(d) {
      record.tool = d;
      renderTool(view, d);
    },
    confidence(d) { record.confidence = d; renderConfidence(view, d); },
    cached(d) {
      record.cached = d;
      stopTimers(view);
      view.steps.forEach((s) => (s.className = "step done"));
      renderCached(view, d, record);
    },
    web(d) { record.web = d; renderWeb(view, d); },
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
      if (d.tool_only) view.answer.innerHTML = ""; else paint(true);
      if (record.retrieval) renderEvidence(view, record, d);
      addQuickActions(view, record);
    },
    error(d) { throw new Error(d.error || "Unknown error"); },
  };

  try {
    if (state.online) await streamAsk({ question, mode, history, tool: opts.tool, fresh: !!opts.fresh }, handlers);
    else if (opts.tool || TOOL_HINT.test(question)) {
      throw new Error("Tables, summaries and reading links are made by the MCP tools in the engine. Start the engine (Engine settings) to use them.");
    } else await playDemo(question, mode, handlers);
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

async function streamAsk(body, handlers) {
  const res = await fetch(state.api.replace(/\/$/, "") + "/api/ask", {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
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
    view.answer.innerHTML = m.answer ? renderMarkdown(m.answer, ctx) : "";
    if (m.retrieval) renderEvidence(view, m, m.done);
    if (m.tool) renderTool(view, m.tool);
    if (m.cached) renderCached(view, m.cached, m);
    if (m.confidence) renderConfidence(view, m.confidence);
    if (m.web) renderWeb(view, m.web);
    addQuickActions(view, m);
  }
  renderHistory();
  closeSidebar();
}

function newConversation() {
  if (state.busy) return;
  state.current = null;
  $("#topbarTitle").textContent = "New question";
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
  $("#apiKey").value = state.key;
  $("#settings").showModal();
}

function init() {
  setMode(state.mode);
  wireLogin();
  $("#logoutBtn").onclick = signOut;
  let session = null;
  try { session = JSON.parse(localStorage.getItem(SESSION_KEY)); } catch {}
  const acct = session && accountFor(session.email);
  if (acct) enterApp(acct); else showLogin();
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
      state.key = $("#apiKey").value.trim();
      if (state.key) localStorage.setItem(ACCESS_KEY, state.key); else localStorage.removeItem(ACCESS_KEY);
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
}

init();
