# Streaming Protocol (SSE)

When `POST /api/prompt` receives `"stream": true` or `Accept: text/event-stream`, it returns a `text/event-stream` response and emits events as the agent processes the prompt.

---

## Wire Format

Standard SSE: each event is a `data:` line followed by `\n\n`:

```
data: {"type": "session", "sessionId": "ses_..."}

data: {"type": "text_delta", "partId": "prt_...", "messageId": "msg_...", "delta": "Hello", "sessionId": "ses_..."}

data: {"type": "done", "success": true, "response": "...", ...}

```

---

## Event Reference

### `session`

First event emitted after the session is created or found.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"session"` |
| `sessionId` | `string` | The session ID assigned to this conversation |

**Client action:** Store the `sessionId` for multi-turn follow-ups.

---

### `server_connected`

Emitted when the SSE subscription to the kilo server is established.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"server_connected"` |

---

### `text_delta`

An incremental chunk of the assistant's response text. Append these in order to reconstruct the full response.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"text_delta"` |
| `delta` | `string` | Text chunk (may be partial word) |
| `partId` | `string` | Part identifier — use to group consecutive deltas |
| `messageId` | `string` | Message identifier |
| `sessionId` | `string` | Session identifier |

**Client action:** Append `delta` to the message being displayed.

---

### `thinking`

A chunk of the model's internal chain-of-thought reasoning.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"thinking"` |
| `delta` | `string` | Reasoning text chunk |
| `partId` | `string` | Part identifier |
| `messageId` | `string` | Message identifier |
| `sessionId` | `string` | Session identifier |

**Client action:** Display in a stylised block separate from the main response.

---

### `thinking_snapshot`

A snapshot of the full reasoning text for a part (emitted when reasoning delta was not already streaming).

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"thinking_snapshot"` |
| `content` | `string` | Full reasoning text |
| `partId` | `string` | Part identifier |
| `messageId` | `string` | Message identifier |
| `sessionId` | `string` | Session identifier |

---

### `tool_start`

The agent started executing a tool.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"tool_start"` |
| `tool` | `string` | Tool name (e.g. `"bash"`, `"read"`, `"write"`, `"grep"`, `"glob"`, `"webfetch"`) |
| `args` | `object` | Tool input arguments |
| `callID` | `string` | Unique call identifier |
| `partId` | `string` | Part identifier |
| `title` | `string` | Human-readable title |
| `messageId` | `string` | Message identifier |
| `sessionId` | `string` | Session identifier |

**Client action:** Display a tool card with the name and input. Show a "running" status indicator.

---

### `tool_done`

A tool call completed.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"tool_done"` |
| `tool` | `string` | Tool name |
| `output` | `string` | Tool output (truncated to 3000 characters in SSE) |
| `callID` | `string` | Call identifier |
| `duration_ms` | `number` | Execution time in milliseconds |
| `title` | `string` | Human-readable title |
| `messageId` | `string` | Message identifier |
| `sessionId` | `string` | Session identifier |

**Client action:** Update the tool card — change status to "done", populate output field.

---

### `tool_error`

A tool call failed.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"tool_error"` |
| `tool` | `string` | Tool name |
| `error` | `string` | Error message or object |
| `callID` | `string` | Call identifier |
| `messageId` | `string` | Message identifier |
| `sessionId` | `string` | Session identifier |

**Client action:** Update the tool card — change status to "error", display error text.

---

### `step_finish`

An agent step completed. The agent may start another step (new turn) or finish.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"step_finish"` |
| `reason` | `string` | Finish reason (e.g. `"stop"`, `"tool_use"`) |
| `messageId` | `string` | Message identifier |
| `sessionId` | `string` | Session identifier |

---

### `agent_switch`

The active agent changed (used in sub-agent workflows).

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"agent_switch"` |
| `name` | `string` | Agent name (e.g. `"Supreme Executor"`) |
| `messageId` | `string` | Message identifier |
| `sessionId` | `string` | Session identifier |

**Client action:** Display an agent tag to indicate the mode change.

---

### `status`

Session status update.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"status"` |
| `status` | `string` | `"busy"` or `"idle"` |
| `sessionId` | `string` | Session identifier |

**Client action:** Update a status indicator.

---

### `idle`

The session is idle — the agent completed its current turn (but may start a new one).

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"idle"` |
| `sessionId` | `string` | Session identifier |

---

### `done`

Final event. Emitted after the SSE stream has fully completed. Contains complete response and statistics.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"done"` |
| `success` | `boolean` | Whether the prompt completed successfully |
| `sessionId` | `string` | Session identifier |
| `response` | `string` | Full concatenated response text |
| `toolCalls` | `array` | All tool calls made during this run |
| `iterations` | `number` | Number of tool iterations |
| `duration_ms` | `number` | Total wall-clock time in milliseconds |
| `cost` | `number` | Total LLM cost in USD |
| `tokens` | `object` | `{ input, output, reasoning }` token counts |
| `model` | `string` | Model ID used |
| `provider` | `string` | Provider ID used |
| `error` | `string` | Error message (null on success) |

**Client action:** Display final statistics (cost, tokens, duration). Clean up streaming state.

---

### `error`

An error occurred during processing. The stream ends after this event.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"error"` |
| `error` | `string` | Error description |
| `sessionId` | `string` | Session identifier |

---

### `session_error`

A session-level error.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"session_error"` |
| `error` | `string` | Error description |
| `sessionId` | `string` | Session identifier |

---

### `session_updated`

The session metadata was updated (title, summary, etc.).

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"session_updated"` |
| `session` | `object` | Full session metadata |
| `sessionId` | `string` | Session identifier |

---

### `message_updated`

An individual message was updated (new metadata or parts).

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"message_updated"` |
| `message` | `object` | Full message object |
| `sessionId` | `string` | Session identifier |

---

### `part_removed`

A part was removed from a message.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"part_removed"` |
| `sessionId` | `string` | Session identifier |

---

### `session_diff`

A diff was generated (when the agent edits files).

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"session_diff"` |
| `diff` | `object` | Diff data |
| `sessionId` | `string` | Session identifier |

---

### `todo`

The session's todo list was updated.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"todo"` |
| `todos` | `array` | `[{ content, status }]` |
| `sessionId` | `string` | Session identifier |

---

### `file_edited`

A file was modified by the agent.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"file_edited"` |
| `path` | `string` | File path |
| `sessionId` | `string` | Session identifier |

---

## Minimal Client Implementation

A streaming client needs to handle at minimum three events:

```javascript
const res = await fetch("http://localhost:3000/api/prompt", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Accept": "text/event-stream" },
  body: JSON.stringify({ prompt: "Write a quicksort", stream: true }),
});

const reader = res.body.getReader();
const decoder = new TextDecoder();
let buffer = "";
let sessionId = null;
let responseText = "";

while (true) {
  const { done, value } = await reader.read();
  if (done) break;

  buffer += decoder.decode(value, { stream: true });
  const lines = buffer.split("\n\n");
  buffer = lines.pop();

  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    const event = JSON.parse(line.slice(5).trim());

    switch (event.type) {
      case "session":
        sessionId = event.sessionId;
        break;

      case "text_delta":
        responseText += event.delta;
        process.stdout.write(event.delta); // real-time display
        break;

      case "done":
        console.log("\n\n✅ Done");
        console.log(`Tokens: ${event.tokens.input}+${event.tokens.output}`);
        console.log(`Cost: $${event.cost?.toFixed(5)}`);
        console.log(`Session: ${event.sessionId}`);
        return;

      case "error":
        console.error("\n❌", event.error);
        return;
    }
  }
}
```

---

## Event Stream State Machine

```
IDLE
  │
  ▼
SESSION_START ──→ session event received
  │
  ▼
PROCESSING
  │
  ├── text_delta ──→ append to response buffer
  ├── thinking ──→ display reasoning text
  ├── tool_start → add tool card (running)
  ├── tool_done  → update tool card (done)
  ├── tool_error → update tool card (error)
  ├── status:busy → set busy indicator
  │
  ▼
  status:idle ──→ agent finished current turn
  │
  ├── text_delta ──→ more content (new turn)
  └── done → emit final stats, close
```
