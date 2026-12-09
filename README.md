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
