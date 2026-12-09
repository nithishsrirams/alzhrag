# AlzhRAG

A chat interface for an ontology-guided retrieval-augmented generation (RAG) system over 2023
Alzheimer's disease research papers (PubMed Central). Ask a question; AlzhRAG

1. links the biomedical concepts in your question to a knowledge graph of ~32,000 concepts,
2. walks the graph to related, specific concepts (weighted by information content),
3. retrieves passages with MedCPT dense search plus the concept list, fuses and reranks them,
4. streams an answer from a local LLM (qwen2.5:7b via Ollama) with clickable citations:
   **[S#]** text passages (linked to the PMC article) and **[K#]** knowledge-graph facts.

Each answer shows its sources, the concepts found in the question, the explored concept
"constellation" and the KG facts that went into the prompt.

## How the hosted page works

This site is static (GitHub Pages). The models run on your own computer:

```bash
# in the project folder that contains ontorag/ and the indexes
ollama serve            # or open the Ollama app; model: qwen2.5:7b
brew install cloudflared                                         # once
.venv-medcpt-local/bin/python -m ontorag.server --tunnel
```

Modern browsers block an https page such as GitHub Pages from calling `http://localhost`,
so `--tunnel` opens a free public tunnel to the engine and prints two links. It tries a
Cloudflare quick tunnel first and falls back to [localhost.run](https://localhost.run), which
needs only `ssh`. Pick one with `--tunnel cloudflare` or `--tunnel localhost.run`.

- `https://nithishsrirams.github.io/alzhrag/#engine=<tunnel>&key=<key>`, the hosted site
  connected to your engine;
- `<tunnel>/#key=<key>`, the engine's own copy of the site.

The site saves the engine address and key in the browser and removes them from the address
bar. The key lives after `#`, so it is never sent to GitHub. Requests that arrive through the
tunnel must carry that key (header `X-AlzhRAG-Key`), so only people you give the link to can
use your engine. Requests from your own computer need no key. The key is stored in
`alzhrag.key` in the project folder; delete that file to make a new one. You can also paste
the tunnel URL and key under *Engine settings*.

The tunnel URL changes every time the engine starts (and localhost.run's free addresses also
rotate now and then), so share the new link after each start. If Cloudflare answers `429`,
its free quick tunnels are rate-limited for your network and `--tunnel` moves on to
localhost.run. localhost.run's free tier is throttled, so prefer the GitHub Pages link: the
page loads from GitHub and only the questions travel through the tunnel.

On the engine's own computer you can skip the tunnel and open `http://localhost:8000`, which
serves this same interface.

Without a running engine the four suggested questions play recorded answers
(`samples.json`).

## Retrieval modes

| Mode | What it does |
|---|---|
| Ontology hybrid | dense passages + concept-expansion passages + KG facts (default) |
| Hybrid + router | same, but structural questions ("subtypes of", "related to") lean on the graph |
| Dense only | MedCPT dense retrieval and reranking, no knowledge graph |

Research prototype: answers are generated only from retrieved passages and an automatically
built knowledge graph and can be wrong. Not medical advice.

## Confidence, web search and answer history (orchestrator)

Every answer goes through three extra steps in the engine:

1. **History.** Before retrieving, the engine checks whether the same question was answered
   before (in the same mode). It reuses the earlier answer only when the MedCPT query
   embeddings have a cosine of at least 0.93 **and** the two questions name the same
   ontology concepts, numbers, direction words (increase/decrease, not, mice/human, …) and
   name-like tokens. Only answers that scored at least 0.7 are stored. A reused answer is
   labelled *From history* with the question it matched, and *Ask fresh* runs the full
   pipeline again.
2. **Confidence.** After the answer is written, one extra model call (about 1 s) asks
   whether an expert would agree that the answer gets the key facts right, and reads the
   log-odds of "yes". A logistic regression combines that with the reranker score of the
   cited passages to give a calibrated chance that the answer is correct. A refusal scores 0.
3. **Web search.** When confidence is below **0.7**, the `web_search` MCP tool searches
   PubMed (Europe PMC as a fallback) and shows the top papers plus search links for PubMed,
   Europe PMC, Google Scholar and the web.

How well it works, measured on the 141-question evaluation set:

| Check | Result |
|---|---|
| Confidence model, cross-validated (737 graded answers, 7 runs) | AUC 0.74, calibration error 0.05 |
| Answers shown without a warning (hybrid_ic, threshold 0.7) | 90% correct, vs 76% for all answers |
| Wrong answers flagged | 71% |
| Questions flagged | 31% (mostly questions the 2023 corpus cannot answer) |
| History: paraphrases reused (120 generated) | 30%; exact and near-exact repeats always |
| History: near-misses wrongly reused (120, e.g. RIPK1 vs RIPK3) | 0 |
| History: different evaluation questions confused (9,870 pairs) | 0 |
| Time for a reused answer | about 0.3 s instead of 5–20 s |

Limits: the 7B model is a weak judge of its own answers. On its own, its check reaches an AUC
of 0.63, and the cheap signals alone (reranker scores, citation coverage, hedging words)
reach 0.56. Treat the score as a warning light, not a guarantee. Its labels also come from
the same model's grading of the evaluation set. Embedding similarity alone would be unsafe
for reuse: at a cosine of 0.93 it matched 28% of the near-misses, so the concept, number and
name checks matter more than the threshold. Reproduce the numbers with
`python -m ontorag.confidence fit` and `python -m ontorag.history_cache evaluate`.

## Tables, summaries and reading links (MCP tools)

After an answer, type a request such as *"make a table of this"*, *"summarize in plain
language"* or *"give me links to read more"*, or use the buttons under each answer. The
engine routes these to an MCP (Model Context Protocol) server, `ontorag/mcp_tools.py`, which
it starts automatically:

| Tool | What it does |
|---|---|
| `create_table` | builds a table from the answer and its cited passages; every row links to its source article; copy as Markdown or download CSV |
| `summarize` | key points, brief, plain-language or mini-abstract summary, keeping citations |
| `generate_links` | PubMed Central / Europe PMC links for the cited articles, plus MeSH, NCBI Gene, UniProt, OMIM, ClinicalTrials.gov and PubMed links for the concepts. Built from identifiers only, never invented by a model |
| `web_search` | Live PubMed search (Europe PMC as a fallback) for a question the local corpus could not answer confidently: top papers with links, plus search links. Called automatically when confidence is below 0.7 |

The tools use the earlier answer by default; say "all" or "so far" to use the whole
conversation. A request that names a new topic ("make a table of lecanemab trial results")
retrieves first, then builds the table.

The same server works in any MCP client, e.g. Claude Desktop (`claude_desktop_config.json`):

```json
{ "mcpServers": { "alzhrag-tools": {
    "command": "/path/to/project/.venv-medcpt-local/bin/python",
    "args": ["-m", "ontorag.mcp_tools"],
    "cwd": "/path/to/project" } } }
```
