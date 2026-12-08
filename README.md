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
.venv-medcpt-local/bin/python -m ontorag.server        # http://localhost:8000
```

Open the page; it connects to `http://localhost:8000` automatically (change it under
*Engine settings*). Use Chrome, Edge or Firefox — Safari blocks a hosted page from calling
localhost — or simply open `http://localhost:8000`, which serves this same interface.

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
