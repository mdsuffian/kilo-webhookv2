# API Reference

Base URL: `http://localhost:3000`

All endpoints are local-only (no authentication). Request body must be `Content-Type: application/json`.

---

## Prompt

### `POST /api/prompt`

Send a prompt to the Kilo agent. Returns either a JSON response (after completion) or an SSE stream of events.

#### Request Body

```json
{
  "prompt":    "<string>  required  The message or task for the agent",
  "sessionId": "<string>  optional  Reuse existing session for multi-turn chat",
  "stream":    "<bool>    optional  true → SSE streaming (default: false)",
  "model":     "<string>  optional  Override model, e.g. \"groq/llama-3.3-70b-versatile\"",
  "agent":     "<string>  optional  Override agent, e.g. \"supreme\"",
  "messageId": "<string>  optional  Continue from a specific message in the session",
  "provider":  "<string>  optional  Provider for credential override, e.g. \"groq\"",
  "apiKey":    "<string>  optional  API key for the specified provider"
}
```

> **Note:** `provider` is automatically inferred from the model prefix when omitted.
> E.g. `"model": "deepseek/deepseek-chat"` implies `"provider": "deepseek"`.
> Inferred provider only applies when `apiKey` is also supplied.

#### JSON Response (200)

```json
{
  "success":     true,
  "sessionId":   "ses_1f37f525effeP6GSpuukyRrGEV",
  "response":    "The full response text from the agent",
  "toolCalls":   [],
  "iterations":  0,
  "duration_ms": 2994,
  "cost":        0.00078764,
  "tokens": {
    "input":     246,
    "output":    2,
    "reasoning": 0
  },
  "model":    "deepseek-chat",
  "provider": "deepseek",
  "error":    null
}
```

#### SSE Streaming

When `stream: true` or `Accept: text/event-stream` header is set, the server responds with `Content-Type: text/event-stream` and emits events as the agent processes the prompt. See [STREAMING-PROTOCOL.md](STREAMING-PROTOCOL.md) for a complete event reference.

#### Error Response (4xx/5xx)

```json
{ "error": "prompt is required" }
```

| HTTP Status | Condition |
|---|---|
| `400` | Missing `prompt` field |
| `503` | SDK not connected (custom credentials failed to spawn) |

---

### `POST /api/prompt/async`

Fire-and-forget. Creates a session (or reuses one), sends the prompt, and returns immediately with the `sessionId`. The agent continues processing in the background.

#### Request Body

```json
{
  "prompt":    "<string>  required",
  "sessionId": "<string>  optional",
  "model":     "<string>  optional",
  "agent":     "<string>  optional",
  "provider":  "<string>  optional",
  "apiKey":    "<string>  optional"
}
```

#### Response (200)

```json
{
  "success":   true,
  "sessionId": "ses_...",
  "message":   "Prompt sent. Stream events from /api/events or poll /api/session/.../messages"
}
```

---

## Sessions

### `GET /api/session`

List all sessions, sorted by creation time (newest first).

**Response (200):**
```json
{
  "sessions": [
    {
      "id": "ses_...",
      "slug": "eager-squid",
      "title": "New session",
      "projectID": "...",
      "directory": "C:\\vscode\\myproject",
      "version": "7.2.40",
      "summary": { "additions": 0, "deletions": 0, "files": 0 },
      "time": { "created": 1778327326083, "updated": 1778327326813 }
    }
  ]
}
```

### `POST /api/session`

Create a new session.

**Request Body:**
```json
{
  "agent":  "<string>  optional  Override the agent for this session",
  "model":  "<string>  optional  Not used at session level",
  "title":  "<string>  optional  Session title",
  "parentID": "<string> optional  Parent session ID (for forking)"
}
```

**Response (200):** Single session object (same shape as list entry).

### `GET /api/session/:id`

Get a single session's metadata.

**Parameters:** `id` — session ID.

**Response (200):** Single session object.

### `PATCH /api/session/:id`

Update session metadata.

**Request Body:**
```json
{
  "title": "<string>  optional  New title"
}
```

**Response (200):** `{ "success": true }`

### `DELETE /api/session/:id`

Delete a session and all its messages.

**Response (200):** `{ "success": true }`

### `GET /api/session/:id/messages`

Get all messages in a session.

**Response (200):**
```json
{
  "messages": [
    {
      "id": "msg_...",
      "role": "user" | "assistant",
      "parts": [
        { "type": "text", "text": "..." },
        { "type": "tool", "tool": "bash", "state": { "status": "completed", ... } },
        { "type": "reasoning", "reasoning": "..." },
        { "type": "agent", "name": "SUPREME" }
      ],
      "modelID": "deepseek-chat",
      "providerID": "deepseek",
      "cost": 0.000788,
      "tokens": { "input": 246, "output": 12, "reasoning": 0 },
      "time": { "created": 1778327326107, "completed": 1778327329060 },
      "finish": "stop"
    }
  ]
}
```

| Part `type` | Fields | Description |
|---|---|---|
| `text` | `text` | Textual response content |
| `tool` | `tool`, `callID`, `state.input`, `state.output`, `state.status` | Tool execution |
| `reasoning` | `reasoning` | Chain-of-thought text |
| `agent` | `name` | Agent switch event |

### `GET /api/session/:id/message/:messageID`

Get a single message by ID.

**Response (200):** A single message object.

### `POST /api/session/:id/abort`

Abort a running session.

**Response (200):** `{ "success": true }`

### `POST /api/session/:id/revert`

Revert the session to a previous message (removes later messages).

**Request Body:**
```json
{ "messageId": "<string>  required" }
```

### `POST /api/session/:id/unrevert`

Restore the most recently reverted messages.

### `POST /api/session/:id/fork`

Fork the session at a specific message, creating a new session.

**Request Body:**
```json
{ "messageId": "<string>  required" }
```

**Response (200):** A new session object.

### `GET /api/session/:id/diff`

Get the file diff produced by the session.

**Response (200):**
```json
{
  "content": "--- a/file.txt\n+++ b/file.txt\n@@ -1 +1,2 @@\n-old\n+new\n",
  "files": [ ... ]
}
```

### `GET /api/todo/:sessionId`

Get the todo list for a session.

**Response (200):**
```json
{
  "todos": [
    { "content": "Implement X", "status": "completed" },
    { "content": "Test Y", "status": "in_progress" }
  ]
}
```

### `POST /api/session/:id/permission/:permId`

Respond to a permission request (normally auto-approved by the server).

**Request Body:**
```json
{ "response": "allow" | "deny" }
```

---

## Events

### `GET /api/events`

Global SSE event stream. Receives events from **all** sessions running on the **default** SDK instance (pool entries are excluded from this global stream).

- `Content-Type: text/event-stream`
- Events are raw kilo server events (not translated to simplified format)
- Useful for monitoring, logging, or building custom UIs

---

## Config

### `GET /api/config`

Current effective configuration, merged from global `kilo.jsonc` → project `kilo.json` → runtime overrides.

**Response (200):**
```json
{
  "sdkReady": true,
  "model": "deepseek/deepseek-chat",
  "defaultAgent": "supreme",
  "workspace": "C:\\vscode\\myproject",
  "providers": [ ... ],
  "agents": [ ... ],
  "runtimeConfig": {
    "agent": null,
    "model": null,
    "workspace": "C:\\vscode\\myproject"
  }
}
```

### `POST /api/config`

Update runtime configuration. Supports partial updates.

**Request Body:**
```json
{
  "agent":    "<string>  optional  Set default agent",
  "model":    "<string>  optional  Set default model",
  "workspace": "<string> optional  Set workspace directory",
  "restart":  "<bool>    optional  Restart the default SDK instance after applying changes",
  "providerApiKeys": {
    "groq":    "<string>  optional  Set Groq API key",
    "deepseek": "<string> optional  Set DeepSeek API key"
  }
}
```

**Behaviour:**
- `restart: true` → returns immediately with `{ "success": true, "restarting": true }`. The server restarts the default SDK instance in the background and will be unavailable for up to 15 seconds. Clients should poll `/api/health` and wait for `sdkReady: true`.
- `providerApiKeys` → injected into `process.env` (takes effect on next SDK restart or pool spawn).
- Changes without `restart` take effect immediately via `recreateClient()` (only workspace changes at runtime).

---

## Health

### `GET /api/health`

Server and SDK status.

**Response (200):**
```json
{
  "status":         "ok" | "degraded",
  "sdkReady":       true,
  "serverUrl":      "http://127.0.0.1:4096",
  "kiloBin":        "C:\\...\\kilo.exe",
  "sdkDir":         "C:\\...\\@kilocode\\sdk",
  "providerCount":  119,
  "agentCount":     16,
  "workspace":      "C:\\vscode\\myproject",
  "activeSessions": 0,
  "poolSize":       1,
  "currentModel":   "deepseek/deepseek-chat",
  "currentAgent":   "supreme",
  "initError":      null,
  "timestamp":      "2026-05-09T12:00:00.000Z"
}
```

| Field | Description |
|---|---|
| `activeSessions` | Prompts currently running on the default SDK instance |
| `poolSize` | Number of custom-credential SDK processes currently active |
| `initError` | Error message from last failed SDK init, or null |

---

## Providers & Agents

### `GET /api/providers`

All providers with their available models.

**Response (200):**
```json
{
  "providers": [
    {
      "id": "deepseek",
      "name": "DeepSeek",
      "source": "deepseek",
      "enabled": true,
      "env": ["DEEPSEEK_API_KEY"],
      "models": [
        { "id": "deepseek-chat", "name": "DeepSeek Chat", "contextLength": 65536, "cost": { ... }, "family": "deepseek" }
      ]
    }
  ]
}
```

### `GET /api/agents`

Available agents defined in `kilo.json`.

**Response (200):**
```json
{
  "agents": [
    { "id": "supreme", "name": "SUPREME", "description": "Unified SUPREME Mode...", "mode": "primary", "color": "#D500F9" }
  ]
}
```

---

## VCS

### `GET /api/vcs`

Git information for the workspace directory.

**Response (200):** Git branch, status, and other VCS metadata.
