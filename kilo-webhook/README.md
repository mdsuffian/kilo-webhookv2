# Kilo Webhook

A full-featured **REST API server + Web UI** that exposes the [Kilo Code](https://kilo.ai) AI agent over HTTP. Send prompts, stream responses, manage sessions, and call the API from any tool — Postman, cURL, Python, JavaScript, C#, PowerShell, or PHP — without touching VS Code.

---

## Table of Contents

- [Features](#features)
- [Requirements](#requirements)
- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [Web UI](#web-ui)
- [API Reference](#api-reference)
- [Per-Request Credentials](#per-request-credentials)
- [Streaming (SSE)](#streaming-sse)
- [SDK Instance Pool](#sdk-instance-pool)
- [Client Examples](#client-examples)
- [Architecture](#architecture)

---

## Features

| Category | Details |
|---|---|
| **REST API** | Full CRUD for sessions, streaming SSE, fire-and-forget async |
| **Web Chat UI** | Session sidebar, markdown rendering, tool-call display, multi-turn conversations |
| **API Tester** | Built-in Swagger-like client — pick an endpoint, fill in fields, click Send |
| **Documentation** | In-app code examples for cURL, Postman, Python, JavaScript, C#, PowerShell, PHP |
| **Provider Flexibility** | 119+ providers; pick model & provider per request without restarting the server |
| **Per-Request API Keys** | Supply `provider` + `model` + `apiKey` in the request body — each credential set gets its own isolated SDK process |
| **Concurrent Requests** | Different providers run in parallel on separate SDK processes; same-provider requests share one instance |
| **Auto-permissions** | All tool calls auto-approved (read, write, edit, bash, glob, grep, webfetch…) |
| **Session Management** | Create, list, update, fork, revert, diff, abort, delete sessions |
| **Health & Observability** | `/api/health` exposes SDK status, active sessions, pool size, current model |

---

## Requirements

- **Node.js 18+** (tested on Node.js 24)
- **[Kilo Code VS Code extension](https://marketplace.visualstudio.com/items?itemName=kilocode.kilo-code)** installed (provides the SDK and binary)
- At least one LLM API key (DeepSeek, Groq, OpenAI, Anthropic, Google, etc.)

---

## Quick Start

```bash
# 1. Navigate to the kilo-webhook directory
cd kilo-webhook

# 2. Install dependencies
npm install

# 3. Configure environment
cp .env.example .env
# Edit .env and add your API key(s)

# 4. Start the server
npm start
# → Web UI: http://localhost:3000
# → API:    http://localhost:3000/api/health
```

### Minimal `.env`

```env
PORT=3000

# Add at least one provider key
DEEPSEEK_API_KEY=sk-your_key_here
# or
GROQ_API_KEY=gsk_your_key_here
# or
OPENAI_API_KEY=sk-your_key_here
```

The server auto-detects which providers are available based on the keys present.

---

## Configuration

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `WORKSPACE_DIR` | Parent of `kilo-webhook/` | Working directory the agent operates in |
| `KILO_BIN` | Auto-detected | Path to the kilo binary |
| `KILO_AGENT` | From `kilo.json` | Default agent name (e.g. `supreme`) |
| `KILO_MODEL` | From `kilo.json` | Default model (e.g. `deepseek/deepseek-chat`) |
| `DEEPSEEK_API_KEY` | — | DeepSeek API key |
| `GROQ_API_KEY` | — | Groq API key |
| `OPENAI_API_KEY` | — | OpenAI API key |
| `ANTHROPIC_API_KEY` | — | Anthropic API key |
| `GOOGLE_GENERATIVE_AI_API_KEY` | — | Google Gemini API key |
| `MISTRAL_API_KEY` | — | Mistral API key |
| `OPENROUTER_API_KEY` | — | OpenRouter API key |
| `XAI_API_KEY` | — | xAI (Grok) API key |
| `TOGETHER_API_KEY` | — | Together AI API key |
| `COHERE_API_KEY` | — | Cohere API key |

The server also reads your global Kilo Code config at `~/.config/kilo/kilo.jsonc` and the project `kilo.json` for agent definitions, model settings, and permissions.

### Runtime config update

```bash
# Change model/agent/workspace without restarting
curl -X POST http://localhost:3000/api/config \
  -H "Content-Type: application/json" \
  -d '{"model": "groq/llama-3.3-70b-versatile", "agent": "smart"}'

# Add a new provider API key and restart the SDK
curl -X POST http://localhost:3000/api/config \
  -H "Content-Type: application/json" \
  -d '{"providerApiKeys": {"groq": "gsk_new_key"}, "restart": true}'
```

---

## Web UI

Open `http://localhost:3000` in your browser.

### Chat (`☰` sessions sidebar)

- Multi-turn conversations with session history
- Real-time token streaming with typing indicator
- Tool-call blocks (expand to inspect inputs/outputs)
- Chain-of-thought reasoning blocks
- Todo-list display during agentic tasks
- Provider + Model dropdowns per message
- Fork, diff, and delete sessions

### ⚡ API Tester

Click **⚡ API** in the top bar to open the built-in API explorer:

- **19 pre-defined endpoints** grouped by category (Prompt, Sessions, Events, Config, Resources)
- **Filter box** — type to narrow endpoints
- **Method** selector with colour coding (GET=blue, POST=green, DELETE=red, PATCH=yellow)
- **Path parameters** — `:id` fields with live URL update
- **Body / Headers / Query** tabs
- **Body formatter** — `{ } Format` button to pretty-print JSON
- **🔑 Provider & API Key Override** panel (prompt endpoints only) — pick provider, filter models, enter key, click Send
- **Response viewer** — status badge, time, size, Raw/Format toggle, Copy button
- **● SSE** streaming view for event-stream endpoints
- **cURL ↗** — copies the current request as a `curl` command

### 📚 Documentation

Click **📚 Docs** in the top bar for in-app code examples across 8 tabs:

**Overview · cURL · Postman · Python · JavaScript · C# · PowerShell · PHP**

Every code block has a **Copy** button. The base URL is automatically set to your running server.

---

## API Reference

All endpoints are relative to `http://localhost:3000`. No authentication required (local server).

### Prompt

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/prompt` | Send a prompt. Returns JSON or streams SSE. |
| `POST` | `/api/prompt/async` | Fire-and-forget. Returns `sessionId` immediately. |

#### `POST /api/prompt` — Request body

| Field | Type | Description |
|---|---|---|
| `prompt` | `string` **required** | The message or task to send |
| `sessionId` | `string` | Reuse an existing session for multi-turn chat |
| `stream` | `boolean` | `true` → SSE stream. Also triggered by `Accept: text/event-stream` |
| `model` | `string` | Override model, e.g. `groq/llama-3.3-70b-versatile` |
| `agent` | `string` | Override agent, e.g. `supreme`, `smart` |
| `provider` | `string` | Provider for custom key, e.g. `groq`, `deepseek`, `openai` |
| `apiKey` | `string` | Custom API key. Starts an isolated SDK process for this credential set. |

#### `POST /api/prompt` — JSON response

```json
{
  "success": true,
  "sessionId": "ses_...",
  "response": "The full response text",
  "toolCalls": [],
  "iterations": 0,
  "duration_ms": 3100,
  "cost": 0.000788,
  "tokens": { "input": 246, "output": 12, "reasoning": 0 },
  "model": "deepseek-chat",
  "provider": "deepseek",
  "error": null
}
```

### Sessions

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/session` | List all sessions |
| `POST` | `/api/session` | Create a new session |
| `GET` | `/api/session/:id` | Get session info |
| `PATCH` | `/api/session/:id` | Update session (e.g. rename) |
| `DELETE` | `/api/session/:id` | Delete a session |
| `GET` | `/api/session/:id/messages` | Get all messages |
| `POST` | `/api/session/:id/abort` | Abort a running session |
| `POST` | `/api/session/:id/fork` | Fork session at a message |
| `GET` | `/api/session/:id/diff` | Get file diff for the session |

### Events & Config

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/events` | Global SSE stream — all events from all sessions |
| `GET` | `/api/health` | Server status, SDK info, active sessions, pool size |
| `GET` | `/api/config` | Current effective configuration |
| `POST` | `/api/config` | Update model / agent / workspace / provider API keys |
| `GET` | `/api/providers` | All providers and their available models |
| `GET` | `/api/agents` | Available agents |
| `GET` | `/api/vcs` | Git info for the workspace |

### Health response

```json
{
  "status": "ok",
  "sdkReady": true,
  "serverUrl": "http://127.0.0.1:4096",
  "currentModel": "deepseek/deepseek-chat",
  "currentAgent": "supreme",
  "providerCount": 119,
  "agentCount": 16,
  "activeSessions": 0,
  "poolSize": 0,
  "workspace": "C:\\vscode\\myproject"
}
```

---

## Per-Request Credentials

Send any combination of `provider`, `model`, and `apiKey` in the request body to use a different LLM without restarting the server or changing global config.

```json
POST /api/prompt
{
  "prompt": "Explain gradient descent",
  "provider": "groq",
  "model": "groq/llama-3.3-70b-versatile",
  "apiKey": "gsk_your_groq_key",
  "stream": false
}
```

**`provider` is optional** — inferred from the model prefix automatically:

```json
{
  "prompt": "Write a sorting algorithm",
  "model": "deepseek/deepseek-chat",
  "apiKey": "sk-your_deepseek_key"
}
```

### Supported providers

| `provider` value | Env var set | Example model |
|---|---|---|
| `deepseek` | `DEEPSEEK_API_KEY` | `deepseek/deepseek-chat` |
| `groq` | `GROQ_API_KEY` | `groq/llama-3.3-70b-versatile` |
| `openai` | `OPENAI_API_KEY` | `openai/gpt-4o` |
| `anthropic` | `ANTHROPIC_API_KEY` | `anthropic/claude-sonnet-4-5` |
| `google` | `GOOGLE_GENERATIVE_AI_API_KEY` | `google/gemini-2.5-flash` |
| `mistral` | `MISTRAL_API_KEY` | `mistral/mistral-large-latest` |
| `openrouter` | `OPENROUTER_API_KEY` | `openrouter/anthropic/claude-sonnet-4` |
| `xai` | `XAI_API_KEY` | `xai/grok-3` |
| `together` | `TOGETHER_API_KEY` | `together/meta-llama/Llama-3.3-70B` |
| `cohere` | `COHERE_API_KEY` | `cohere/command-r-plus` |
| `fireworks` | `FIREWORKS_API_KEY` | `fireworks/accounts/fireworks/models/llama-v3p3-70b-instruct` |
| `azure` | `AZURE_API_KEY` | `azure/gpt-4o` |
| `ollama` | `OLLAMA_API_KEY` | `ollama/llama3.3` |

### Credential timing

| Scenario | Latency |
|---|---|
| Key already active (cache hit) | ✅ Zero — instant request |
| New key for a provider | ⏳ ~5–15 s first use (SDK process spawned), instant thereafter |
| Different keys for different providers simultaneously | ✅ Fully concurrent — each runs on its own SDK process |

---

## Streaming (SSE)

Add `"stream": true` to the body **or** set `Accept: text/event-stream` to receive a real-time event stream.

```bash
curl -X POST http://localhost:3000/api/prompt \
  -H "Content-Type: application/json" \
  -H "Accept: text/event-stream" \
  -N \
  -d '{"prompt": "Write a Python web scraper", "stream": true}'
```

### SSE event types

| `type` | Key fields | Description |
|---|---|---|
| `session` | `sessionId` | First event — assigned session |
| `text_delta` | `delta`, `partId` | Incremental text chunk — append to build response |
| `thinking` | `delta` | Model reasoning chunk |
| `tool_start` | `tool`, `args`, `title` | Agent started a tool |
| `tool_done` | `tool`, `output`, `duration_ms` | Tool completed |
| `status` | `status` | Session status (`busy` / `idle`) |
| `idle` | — | Agent finished the current turn |
| `done` | `response`, `tokens`, `cost`, `model` | Final event with full stats |
| `error` | `error` | An error occurred |

**Minimal streaming consumer:**

```javascript
// Parse only text_delta + done
const res = await fetch('http://localhost:3000/api/prompt', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' },
  body: JSON.stringify({ prompt: 'Write a quicksort', stream: true }),
});
const reader = res.body.getReader();
const dec = new TextDecoder();
let buf = '';
while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  buf += dec.decode(value, { stream: true });
  for (const part of buf.split('\n\n')) {
    if (!part.startsWith('data:')) continue;
    const ev = JSON.parse(part.slice(5).trim());
    if (ev.type === 'text_delta') process.stdout.write(ev.delta);
    if (ev.type === 'done')       console.log('\n\nStats:', ev.tokens, ev.cost);
    buf = '';
  }
}
```

---

## SDK Instance Pool

Under the hood, each unique `(provider, apiKey)` pair gets its own **isolated kilo SDK process** running on its own port.

```
Request A  →  provider: "groq",     apiKey: "gsk-A"  →  SDK process @ port 4201
Request B  →  provider: "deepseek", apiKey: "sk-B"   →  SDK process @ port 4202
Request C  →  (no custom creds)                       →  default SDK @ port 4096
```

All three run **concurrently with zero interference**. Request A cannot break Request B regardless of which model, agent, or tool calls are involved.

**Cache behaviour:**
- Same `(provider, apiKey)` → reuses the existing process (instant, no spawn)
- Different `(provider, apiKey)` → new process started on first use
- Pool entries idle for 30 minutes → automatically closed and removed

**Concurrency guarantee:**
- Requests using the same credentials share one SDK process (multiple concurrent sessions per process are supported natively by the kilo SDK)
- `POST /api/config` restarts only the **default** SDK process; pool entries are unaffected

---

## Client Examples

### cURL

```bash
# Non-streaming
curl -X POST http://localhost:3000/api/prompt \
  -H "Content-Type: application/json" \
  -d '{"prompt": "Explain REST APIs in 3 sentences"}'

# Streaming
curl -X POST http://localhost:3000/api/prompt \
  -H "Content-Type: application/json" \
  -H "Accept: text/event-stream" \
  -N \
  -d '{"prompt": "Write a Python web server", "stream": true}'

# Custom provider
curl -X POST http://localhost:3000/api/prompt \
  -H "Content-Type: application/json" \
  -d '{"prompt": "Hello", "model": "groq/llama-3.3-70b-versatile", "apiKey": "gsk_..."}'
```

### Python

```python
import requests, json

BASE = "http://localhost:3000"

# Non-streaming
result = requests.post(f"{BASE}/api/prompt", json={
    "prompt": "Write a Python quicksort",
    "stream": False
}).json()
print(result["response"])

# Streaming
with requests.post(f"{BASE}/api/prompt", json={
    "prompt": "Explain async/await", "stream": True
}, headers={"Accept": "text/event-stream"}, stream=True) as resp:
    for line in resp.iter_lines():
        if line and line.startswith(b"data: "):
            ev = json.loads(line[6:])
            if ev["type"] == "text_delta": print(ev["delta"], end="", flush=True)
            if ev["type"] == "done": print()

# Custom provider
result = requests.post(f"{BASE}/api/prompt", json={
    "prompt": "Hello",
    "provider": "groq",
    "model": "groq/llama-3.3-70b-versatile",
    "apiKey": "gsk_your_key",
    "stream": False
}).json()
print(result["response"])
```

### JavaScript / Node.js

```javascript
const BASE = 'http://localhost:3000';

// Non-streaming
const result = await fetch(`${BASE}/api/prompt`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ prompt: 'Write a REST API in Express' }),
}).then(r => r.json());
console.log(result.response);

// Multi-turn session
const session = await fetch(`${BASE}/api/session`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
}).then(r => r.json());

const reply1 = await fetch(`${BASE}/api/prompt`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ prompt: 'What is memoization?', sessionId: session.id }),
}).then(r => r.json());

const reply2 = await fetch(`${BASE}/api/prompt`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ prompt: 'Show a JavaScript example', sessionId: session.id }),
}).then(r => r.json());
```

### PowerShell

```powershell
$BASE = "http://localhost:3000"

# Non-streaming
$body = @{ prompt = "Explain PowerShell pipelines" } | ConvertTo-Json
$result = Invoke-RestMethod -Uri "$BASE/api/prompt" -Method POST `
    -ContentType "application/json" -Body $body
Write-Host $result.response

# Custom provider
$body2 = @{
    prompt   = "List 5 PowerShell tips"
    provider = "deepseek"
    model    = "deepseek/deepseek-chat"
    apiKey   = "sk-your_key"
} | ConvertTo-Json
$result2 = Invoke-RestMethod -Uri "$BASE/api/prompt" -Method POST `
    -ContentType "application/json" -Body $body2
Write-Host $result2.response
```

### C#

```csharp
using System.Net.Http;
using System.Text;
using System.Text.Json;

var BASE = "http://localhost:3000";
var http = new HttpClient();

// Non-streaming
var payload = JsonSerializer.Serialize(new { prompt = "Write a C# LINQ example" });
var resp = await http.PostAsync(BASE + "/api/prompt",
    new StringContent(payload, Encoding.UTF8, "application/json"));
var json = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
Console.WriteLine(json.RootElement.GetProperty("response").GetString());

// Streaming SSE
var request = new HttpRequestMessage(HttpMethod.Post, BASE + "/api/prompt");
request.Headers.Add("Accept", "text/event-stream");
request.Content = new StringContent(
    JsonSerializer.Serialize(new { prompt = "Write a binary search", stream = true }),
    Encoding.UTF8, "application/json");

using var stream = await (await http.SendAsync(request,
    HttpCompletionOption.ResponseHeadersRead)).Content.ReadAsStreamAsync();
using var reader = new System.IO.StreamReader(stream);
while (!reader.EndOfStream) {
    var line = await reader.ReadLineAsync();
    if (line?.StartsWith("data: ") == true) {
        var ev = JsonDocument.Parse(line[6..]).RootElement;
        if (ev.GetProperty("type").GetString() == "text_delta")
            Console.Write(ev.GetProperty("delta").GetString());
        if (ev.GetProperty("type").GetString() == "done") break;
    }
}
```

---

## Architecture

```
                        ┌─────────────────────────────────────┐
                        │      Kilo Webhook  (port 3000)       │
                        │                                      │
  Postman / cURL  ──→   │  Express HTTP Server                 │
  Python script   ──→   │    POST /api/prompt                  │
  Web browser     ──→   │    GET  /api/session                 │
  Any HTTP client ──→   │    GET  /api/events (SSE)            │
                        │    …                                 │
                        │                                      │
                        │  SDK Instance Pool                   │
                        │  ┌────────────────────────────────┐  │
                        │  │ default SDK  @ port 4096       │  │
                        │  │ (configured API keys from .env)│  │
                        │  ├────────────────────────────────┤  │
                        │  │ pool entry A @ port 4201       │  │
                        │  │ (groq / gsk-A)                 │  │
                        │  ├────────────────────────────────┤  │
                        │  │ pool entry B @ port 4202       │  │
                        │  │ (deepseek / sk-B)              │  │
                        │  └────────────────────────────────┘  │
                        └─────────────────────────────────────┘
                                     │
                          Each SDK instance is a kilo
                          process with its own env vars,
                          sessions, and tool execution
```

**Default instance** — started at boot from `.env` + `kilo.json`. Handles all requests that don't supply a custom `apiKey`.

**Pool entries** — spawned on first use when a request includes a new `(provider, apiKey)` pair. The spawned process inherits only the env vars needed for that provider. Idle entries close after 30 minutes.

**Session isolation** — each kilo SDK process can hold unlimited concurrent sessions. Two requests using the same `(provider, apiKey)` share one process but run as separate sessions inside it, fully independent.

---

## Development

```bash
# Auto-reload on file change
npm run dev

# Run Playwright UI test (requires server running)
npm run test:ui

# Check API health
curl http://localhost:3000/api/health
```

---

## License

MIT
