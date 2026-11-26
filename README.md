# RLM Studio

A working Flask app for a **Recursive Language Model (RLM)** agent, powered by OpenRouter.

Instead of stuffing a long document into one prompt, the agent gets a persistent Python REPL with the material in a `context` variable. It writes code to inspect and search that material, delegates hard pieces to fresh sub-LLMs, can recursively spawn full sub-agents, and finally synthesizes an answer. The UI streams every step live: code, REPL output, sub-queries, nested agents, token usage, and cost.

> This is an educational implementation inspired by the recursive language model idea. It is not affiliated with any research group, and the code sandbox is not a hardened multi-tenant security boundary.

---

## What it does

- **External context, not prompt stuffing** — the root model only sees a small description of the context and accesses the rest through the REPL.
- **Real recursive calls** — `rlm_query(question, text)` starts a full child RLM with its own REPL and sub-agents, bounded by a shared depth and call budget.
- **Map-reduce helpers** — `search`, `chunks`, `llm_query`, and `llm_query_batched`.
- **Live SSE trace** — watch each action and observation as it happens.
- **Safe-ish execution** — generated code runs in a separate process with an AST allowlist, output caps, a timeout, and no API key or direct network access in the worker.
- **Polished local UI** — model and budget controls, context file attachments, markdown answers, trace export, stop button, and responsive layout.
- **No frontend build step** — plain HTML, CSS, and JavaScript.

---

## Quick start

Requires **Python 3.10+**.

### 1. Install

```powershell
cd "C:\Users\ayush\OneDrive\Desktop\RLM agent"
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

macOS / Linux:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

### 2. Add your OpenRouter key

```powershell
Copy-Item .env.example .env
notepad .env
```

Set:

```dotenv
OPENROUTER_API_KEY=sk-or-v1-...
```

You can create a key at <https://openrouter.ai/keys>. The key stays on the server and is never sent to the browser.

### 3. Run

```powershell
python app.py
```

Open <http://127.0.0.1:5000>.

Or use the Flask CLI:

```powershell
$env:FLASK_APP = "app.py"
flask run --port 5000
```

The app works with any OpenRouter chat model. The default is `openai/gpt-4o-mini`; change `OPENROUTER_MODEL` in `.env` or use the model field in the sidebar.

---

## Using the app

1. Paste a long document, transcript, codebase, or notes into **Paste context** (or attach text files).
2. Write a task. Examples:
   - “Find the five most important claims, rank them by evidence, and quote the supporting lines.”
   - “Extract every decision, owner, and deadline into a table. Flag ambiguities.”
   - “Compare the beginning and end of this document. Where does it contradict itself?”
3. Press **Run agent** (or `Ctrl/Cmd + Enter`).

The sidebar controls:

| Setting | Meaning |
| --- | --- |
| **Model** | OpenRouter model slug. |
| **Agent steps** | Maximum root-agent `inspect → reason → act` cycles. |
| **Recursion depth** | How many levels of `rlm_query` sub-agents are allowed. `0` disables recursion. |
| **Call budget** | Shared cap on model calls across the root and all sub-agents (default 30). |

**Export trace** downloads the full run as Markdown, including code and observations.

---

## How the loop works

```text
Browser
  │  POST /api/run  (SSE stream)
  ▼
Flask route ──► RLMRunner (root, depth 0)
                   │
                   ├─ OpenRouter chat: "return one JSON action"
                   │
                   ├─ {"action":"python","code":"..."}
                   │       │
                   │       ▼
                   │   ReplClient ──stdin/stdout JSON──► repl_worker.py
                   │       │                               │
                   │       │                               ├─ context, search, chunks
                   │       │                               ├─ llm_query ──► parent ──► OpenRouter
                   │       │                               └─ rlm_query ──► parent ──► child RLMRunner
                   │       ▼
                   │   observation appended to the transcript
                   │
                   └─ {"action":"final","answer":"..."}
```

The worker has **no API key and no network access of its own**. When generated code calls a model helper, the worker emits a request to the parent over stdin/stdout and waits. The parent makes the OpenRouter call, accounts for the budget, and returns the text. This is also what makes true recursive `rlm_query` calls possible.

### Prompt contract

Every root turn must return exactly one JSON object:

```json
{"action":"python","code":"print(len(context))"}
```

or

```json
{"action":"final","answer":"..."}
```

The parser tolerates code fences and stray prose around the object.

### REPL helpers

| Name | Behavior |
| --- | --- |
| `context` | Full input string. |
| `question` | The task string. |
| `search(pattern, text=None, flags=0, max_results=50)` | Regex matches with `match`, `start`, `end`, `line`, and `preview`. |
| `chunks(text=None, size=4000, overlap=200)` | List of `{index, start, end, text}`. |
| `llm_query(prompt, text=None)` | Focused sub-LLM call. Text defaults to the full context and must fit the sub-query limit. |
| `llm_query_batched(prompts, texts=None)` | Several focused calls in sequence. |
| `rlm_query(question, text=None)` | Recursively run another full RLM on a sub-context. |
| `scratch` | Persistent dict for notes. |
| `re`, `json`, `math`, `collections`, `Counter`, `defaultdict` | Safe standard-library helpers. |

Assignments, loops, conditionals, comprehensions, and printing are supported. Imports, dunder attributes, `open`, `eval`, `exec`, function/class definitions, and similar escape hatches are rejected by the AST filter.

---

## Configuration

All settings live in `.env`:

| Variable | Default | Notes |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | — | Required. |
| `OPENROUTER_MODEL` | `openai/gpt-4o-mini` | Any OpenRouter chat model slug. |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | Change only for a compatible proxy. |
| `OPENROUTER_SITE_URL` | `http://localhost:5000` | Sent as `HTTP-Referer`. |
| `OPENROUTER_APP_NAME` | `RLM Studio` | Sent as `X-Title`. |
| `PORT` | `5000` | Local server port. |
| `FLASK_DEBUG` | `0` | Set `1` for Flask debug mode. |

Other hard limits:

- Context: **1.5 million characters**.
- Task: 20,000 characters.
- Request body: 12 MB.
- REPL output per step: 12,000 characters (truncated).
- REPL wall-clock execution: 300 seconds (configurable in `RunSettings`).
- Sub-query text: 32,000 characters by default.
- Model call budget: 4–60 per run, shared across all sub-agents.

The step, depth, and call budgets are deliberately small defaults. Increase them for harder tasks, and watch the token/cost counters.

---

## API

### `GET /api/status`

Returns whether a key is configured, a masked key hint, model choices, and defaults. Never returns the key.

### `POST /api/run`

Request:

```json
{
  "task": "What changed between the two plans?",
  "context": "…long text…",
  "model": "openai/gpt-4o-mini",
  "max_steps": 12,
  "max_depth": 2,
  "max_calls": 30
}
```

Response: `text/event-stream` with JSON events:

```text
data: {"type":"run_start","run_id":"…","context_chars":48120,…}

data: {"type":"step_start","step":1,"depth":0}

data: {"type":"python","step":1,"code":"print(len(context))"}

data: {"type":"observation","step":1,"output":"48120","error":null,…}

data: {"type":"final","answer":"…","steps":5,"usage":{…}}

data: {"type":"done","usage":{…}}
```

Other event types: `model_start`, `model_end`, `subcall_start`, `subcall_end`, `subagent_start`, `subagent_end`, `parse_error`, `limit`, `depth_limit`, `cancelled`, and `error`.

### `GET /healthz`

Simple health check.

---

## Testing

```powershell
.\.venv\Scripts\python -m unittest discover -s tests -v
```

The tests cover action parsing, the REPL sandbox, persistent state, blocked imports/dunder access, and a real recursive `rlm_query` loop using a fake model client. They do not need an API key.

---

## Safety and limitations

- **The sandbox is not a security boundary.** It is an AST-filtered subprocess with output and time limits. Python sandboxing is hard; a determined attacker may find a way out. Run this locally, or put it inside a hardened container/VM with no host mounts and strict egress rules. Do not expose it as a public multi-tenant service.
- The worker can consume CPU/memory with a pathological program. The timeout kills the process, but there is no cross-platform memory cgroup here.
- Model-generated code and answers can be wrong. Treat outputs as drafts.
- The context is untrusted data. The system prompt tells the model to ignore instructions inside it, but prompt injection is still possible.
- Costs are estimates based on OpenRouter usage metadata. Check your OpenRouter dashboard for authoritative billing.
- Runs are not persisted server-side. The browser keeps the trace for export until you start a new run.

### Recommended production posture

- Run one trusted user or a small trusted team.
- Use a container with a non-root user, read-only root filesystem, no secrets in the worker, and no outbound network from the worker.
- Put authentication and rate limiting in front of Flask.
- Use `gunicorn -w 1 --threads 8 -b 0.0.0.0:8000 app:app` (SSE needs threaded workers; one process is fine because runs are stateless).
- Terminate TLS at a reverse proxy and keep `.env` out of version control.

---

## Project layout

```text
app.py             Flask routes, validation, SSE bridge
agent.py           RLM loop, prompts, budget, REPL client, recursion
repl_worker.py     Separate Python process with the restricted REPL
openrouter.py      OpenRouter chat client with retries and usage
templates/
  index.html       Single-page UI
static/
  styles.css       Visual system and responsive layout
  app.js           SSE handling, trace rendering, markdown, export
tests/
  test_smoke.py    Sandbox, parser, and recursive-agent tests
.env.example       Copy to .env
requirements.txt
```

---

## Troubleshooting

**“OPENROUTER_API_KEY is not configured”** — Create `.env` from `.env.example`, paste the key, and restart `python app.py`. The key must start with `sk-or-`.

**“OpenRouter rejected the API key”** — Check for quotes/whitespace in `.env`, or create a new key.

**“The selected model was not found”** — Use a current slug from <https://openrouter.ai/models>. The sidebar field accepts any slug.

**Model keeps returning invalid actions** — Use a stronger instruction-following model, lower the step budget, or try again. The parser handles code fences, but some small models still struggle with strict JSON.

**A run takes a long time** — Each sub-agent is another model loop. Lower recursion depth and step count, or use a faster/cheaper model.

**The REPL worker crashes** — It is restarted automatically on the next code action. Scratch notes from the previous worker are lost; the agent can rebuild them from `context`.
