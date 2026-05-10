# Web UI Guide

The web UI is served at `http://localhost:3000/`. It is a single-page application (vanilla HTML/CSS/JS, no framework) with three main views: **Chat**, **API Tester**, and **Documentation**.

---

## Layout

```
┌─────────────────────────────────────────────────────────────────────┐
│  [K] Kilo Webhook [SDK]                    ● Connected  ⚙ ☰       │  ← Topbar
├────────┬────────────────────────────────────────────────────────────┤
│        │                                                            │
│ ☰ Sess-│  Chat messages / empty state                               │
│ ions   │                                                            │
│        │                                                            │
│        │                                                            │
│        │                                                            │
│ ┌──────┴─────────────────────────────────────────────────────────┐  │
│ │ Agent ▼  Provider ▼  Model ▼                  Processing…    │  │  ← Input toolbar
│ │ ┌─────────────────────────────────────────────────────────┐  │  │
│ │ │ Type a message… (Shift+Enter for new line)      [➤]    │  │  │  ← Input area
│ │ └─────────────────────────────────────────────────────────┘  │  │
│ │ Enter to send · Shift+Enter for new line · Esc to abort      │  │
│ └──────────────────────────────────────────────────────────────┘  │
├────────────────────────────────────────────────────────────────────┤
│ Session: abc1234 | Model: deepseek-chat | Workspace: … | Prov: 119│  ← Status bar
└────────────────────────────────────────────────────────────────────┘
```

---

## Topbar

| Element | Action |
|---|---|
| `[K]` logo | — |
| `● Connected` / `● SDK error` | Health status (polls every 8 s) |
| `⚡ API` | Toggle API Tester view |
| `📚 Docs` | Open documentation modal |
| `⚙ Settings` | Open settings modal |
| `☰` | Toggle sessions sidebar |

---

## Chat Panel

### Sessions Sidebar

- Lists all sessions, sorted by creation time (newest first)
- Click a session to open its message history
- `+` button creates a new session
- `✕` on hover deletes a session
- Active session is highlighted with accent colour

### Message Input

| Key | Action |
|---|---|
| `Enter` | Send message |
| `Shift`+`Enter` | Insert new line |
| `Esc` | Abort streaming response |

**Dropdowns:**
- **Agent** — override the agent for this message (empty = default)
- **Provider** — filter models by provider
- **Model** — selected model; filtered by chosen provider

### Message Types

| Type | Appearance |
|---|---|
| **User** | Blue bubble, right-aligned |
| **Assistant text** | Bubble with markdown rendering (headings, code, tables, lists, links) |
| **Thinking** | Purple italic block — chain-of-thought |
| **Tool call** | Expandable card with tool name, status (running/done/error), input, output |
| **Agent switch** | Tag with agent name when a sub-agent takes over |
| **Permission** | Yellow notification — auto-approved by server |
| **Todo list** | Checkbox list showing task status |
| **Typing indicator** | Three animated dots during streaming |

### Streaming

When a response is streaming, the send button changes to a red **■ Stop** button. The input area shows a **Processing…** status with an animated dot. Tool blocks update their status live (running → done/error).

---

## ⚡ API Tester

The API tester replaces the chat view with a Swagger-like interface for testing endpoints.

### Opening

Click **⚡ API** in the topbar. The chat sidebar is hidden while the API tester is active. Click again to return to chat.

### Endpoint Sidebar (left)

- 19 pre-defined endpoints across 5 groups: **Prompt**, **Sessions**, **Events**, **Config**, **Resources**
- Each row shows method + path
- **Filter box** at the top — type to filter endpoints by method, path, or description
- Selected endpoint is highlighted

### Request Panel (right, top)

| Section | Contents |
|---|---|
| **Description** | Italicised text describing the selected endpoint |
| **URL bar** | Method selector (GET/POST/PUT/PATCH/DELETE), editable URL with base URL pre-populated, **▶ Send** button, **cURL ↗** button |
| **Path Parameters** | Only appears for endpoints with `:id` segments. Each param gets an input; editing it updates the URL in real time |
| **Body / Headers / Query** tabs |
| **Body** | JSON textarea with `{ } Format` button to pretty-print. Auto-filled with the endpoint's example payload |
| **Headers** | Key/value table. Add or remove rows. Pre-populated with required headers for each endpoint |
| **Query** | Key/value table for query string parameters |

#### 🔑 Credentials Panel

Only visible for Prompt endpoints. Collapsible section with:

| Field | Purpose |
|---|---|
| **Provider** | Dropdown with all 119+ known providers |
| **Model** | Filtered to the selected provider's models |
| **API Key** | Password field for the provider's API key |
| **Apply Key** | Sends the key to the server, causing it to start an isolated SDK process for this credential set |

When both Provider and API Key are filled, clicking **▶ Send** automatically:
1. Applies the credential (caches if same key, starts new SDK process if different)
2. Waits for the SDK to be ready
3. Sends the prompt

### Response Panel (right, bottom)

| Element | Description |
|---|---|
| **Status badge** | Colour-coded (2xx green, 3xx blue, 4xx yellow, 5xx red) |
| **Time** | Elapsed milliseconds |
| **Size** | Response body size |
| **● SSE** | Animated dot — visible during SSE streaming |
| **Raw / Format** toggle | Switch between raw and pretty-printed JSON |
| **Copy** | Copy response body to clipboard |
| **Response body** | Monospace preformatted text area |

For SSE streaming endpoints, the **■ Stop** button allows aborting the stream. Output scrolls in real time.

---

## 📚 Documentation

Click **📚 Docs** in the topbar to open the documentation modal (840 px wide). Content is organised into 8 tabs that load lazily (first click).

| Tab | Content |
|---|---|
| **📋 Overview** | Endpoint reference table, request body field descriptions, SSE event type reference |
| **cURL** | Examples for health check, JSON response, streaming SSE, multi-turn, async, session management, custom provider+key |
| **Postman** | Step-by-step setup: collection, variables, health, send prompt, SSE, session management, custom credentials, provider table |
| **Python** | `requests` library examples: health, JSON, streaming SSE via `iter_lines`, multi-turn, fire-and-forget, custom provider, session listing |
| **JavaScript** | `fetch` examples: health, JSON, streaming via `ReadableStream`, multi-turn, `EventSource`, custom provider |
| **C#** | `HttpClient` examples: health, JSON, streaming SSE, multi-turn, custom provider |
| **PowerShell** | `Invoke-RestMethod` examples: health, JSON, multi-turn, sessions, SSE, custom provider |
| **PHP** | `file_get_contents` + cURL examples: health, JSON, streaming SSE via `CURLOPT_WRITEFUNCTION`, multi-turn, sessions |

Every code block has a **Copy** button.

---

## ⚙ Settings

| Setting | Description |
|---|---|
| **Workspace Directory** | Path the agent works in |
| **Default Agent** | Agent to use when none is specified |
| **Default Model** | Model to use when none is specified (filtered by provider) |
| **SDK Status** | Read-only: SDK ready state, error, server URL, provider/agent counts |

**Buttons:**
- **↺ Restart SDK** — restarts the default SDK instance (takes 5–15 s)
- **Save** — applies workspace/agent/model changes

---

## Status Bar

Bottom bar showing:
- **Session:** current session slug
- **Model:** default model
- **Workspace:** workspace directory (shortened)
- **Providers:** count of loaded providers

---

## State Management

| Variable | Location | Description |
|---|---|---|
| `config` | Script scope | Server configuration from `/api/config` |
| `sessions` | Script scope | Session list from `/api/session` |
| `currentSessionId` | Script scope | Active session ID |
| `isStreaming` | Script scope | Whether a prompt is currently streaming |
| `renderedMessages` | `Map` | Rendered DOM elements by message ID |
| `streamingParts` | `Map` | In-progress streamed text parts |
| `toolBlocks` | `Map` | Tool DOM elements by part ID |
