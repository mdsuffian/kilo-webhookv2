# Architecture

## System Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                         Kilo Webhook                                │
│                                                                     │
│  ┌──────────────────────────────────────────────────────────────┐   │
│  │                  Express HTTP Server                          │   │
│  │                                                               │   │
│  │  POST /api/prompt ──┬──→ runPrompt() ─────────────────────┐  │   │
│  │  POST /api/prompt/async                                   │  │   │
│  │  GET  /api/events                                         │  │   │
│  │  GET  /api/session / POST /api/session                    │  │   │
│  │  GET  /api/config  / POST /api/config                     │  │   │
│  │  GET  /api/health                                         │  │   │
│  │  GET  /api/providers /api/agents /api/vcs                 │  │   │
│  │  GET  / ──────────────────────────────────────────────────┤  │   │
│  │       serves public/index.html                             │  │   │
│  └──────────────────────────────────────────────────────────────┘   │
│                               │                                     │
│                               ▼                                     │
│  ┌──────────────────────────────────────────────────────────────┐   │
│  │                   SDK Instance Pool                          │   │
│  │                                                              │   │
│  │  ┌─────────────────────────┐   ┌─────────────────────────┐   │   │
│  │  │  Default SDK Instance   │   │  Pool Entry (groq/A)    │   │   │
│  │  │  @ 127.0.0.1:4096      │   │  @ 127.0.0.1:4201      │   │   │
│  │  │  env: .env + kilo.json  │   │  env: GROQ_API_KEY=gskA │   │   │
│  │  │  kilo client (auth.)    │   │  kilo client (auth.)    │   │   │
│  │  └─────────────────────────┘   └─────────────────────────┘   │   │
│  │                                                              │   │
│  │  ┌─────────────────────────┐   ┌─────────────────────────┐   │   │
│  │  │  Pool Entry (deepseek/B)│   │  Pool Entry (openai/C)  │   │   │
│  │  │  @ 127.0.0.1:4202      │   │  @ 127.0.0.1:4203      │   │   │
│  │  │  env: DEEPSEEK_KEY=skB │   │  env: OPENAI_KEY=sk-C   │   │   │
│  │  └─────────────────────────┘   └─────────────────────────┘   │   │
│  └──────────────────────────────────────────────────────────────┘   │
│                        │                                            │
│                        ▼ (each spawns its own kilo binary)          │
│  ┌──────────────────────────────────────────────────────────────┐   │
│  │                 kilo server process                          │   │
│  │  - Inherits parent's env vars at spawn time                  │   │
│  │  - Runs unlimited concurrent sessions                        │   │
│  │  - Routes prompt modelID → correct provider                  │   │
│  │  - Emits SSE events on /event                                │   │
│  └──────────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────────┘
```

---

## Request Lifecycle

### Flow for `POST /api/prompt` (with custom credentials)

```
Client                          Kilo Webhook                     Kilo SDK (pool entry)
  │                                  │                                  │
  │  POST /api/prompt                │                                  │
  │  {                               │                                  │
  │    "prompt": "...",              │                                  │
  │    "provider": "groq",           │                                  │
  │    "model": "groq/...",          │                                  │
  │    "apiKey": "gsk-A"             │                                  │
  │  }                               │                                  │
  │─────────────────→                │                                  │
  │                                  │                                  │
  │                          1. Parse body                              │
  │                          2. Extract provider + apiKey               │
  │                          3. Call getClientFor("groq", "gsk-A")      │
  │                             │                                       │
  │                             ├─ hash = sha256("groq:gsk-A")          │
  │                             ├─ Lookup in _sdkPool map ───────────→  │
  │                             │  miss (first use)                     │
  │                             │                                       │
  │                             ├─ Acquire spawn mutex (env-key scoped) │
  │                             ├─ Set process.env.GROQ_API_KEY = gsk-A │
  │                             ├─ createKiloServer({ port, config })   │
  │                             │        │                              │
  │                             │        │ spawns kilo.exe              │
  │                             │        │← inherits GROQ_API_KEY ──────│
  │                             │        │                              │
  │                             ├─ Restore original env var             │
  │                             ├─ Create client with Basic auth        │
  │                             ├─ Store { server, client } in pool     │
  │                             └─ Return the client                    │
  │                                  │                                  │
  │                          4. Call runPrompt(..., client)             │
  │                             │                                       │
  │                             ├─ client.session.create()              │
  │                             ├─ client.event.subscribe()             │
  │                             ├─ client.session.promptAsync()         │
  │                             │                                       │
  │                             │  ┌─────────────────────────────────┐  │
  │                             │  │ LLM processes prompt            │  │
  │                             │  │ Emits text_delta, tool_*, idle  │  │
  │                             │  └─────────────────────────────────┘  │
  │                             │                                       │
  │  SSE: text_delta / tool_*   │                                       │
  │←────────────────────────────│                                       │
  │                             │                                       │
  │  SSE: done (stats)          │                                       │
  │←────────────────────────────│                                       │
  │                             │                                       │
```

---

## Module Design (server.js)

### Core Data Flow

```
                  ┌──────────────┐
                  │   Express    │
                  │  Router      │
                  └──────┬───────┘
                         │
          ┌──────────────┼──────────────────┐
          │              │                  │
          ▼              ▼                  ▼
  ┌─────────────┐ ┌─────────────┐  ┌─────────────────┐
  │ runPrompt() │ │ getClient() │  │ initKiloSDK()   │
  │             │ │             │  │ (default only)   │
  │ _runPrompt  │ │ _credHash() │  └─────────────────┘
  │   Inner()   │ │             │
  │             │ │ _spawnPool  │  ┌─────────────────┐
  │ collect     │ │   Entry()   │  │ buildMerged     │
  │  Session    │ └─────────────┘  │   Config()      │
  │  Events()   │                  │                 │
  │             │  ┌─────────────┐ │ loadProject     │
  │ getEvent    │  │ _active     │ │   Config()      │
  │   Stream()  │  │  Sessions   │ │ loadGlobal      │
  └─────────────┘  │  Drain      │ │   Config()      │
                   └─────────────┘ └─────────────────┘
```

### Key Functions

| Function | Role |
|---|---|
| `initKiloSDK(forceRestart)` | Starts or restarts the **default** SDK instance. Loads server + client modules, finds a free port, calls `createKiloServer`, creates `kiloClient` with Basic auth. |
| `runPrompt(prompt, opts, sseWrite, client)` | Wrapper that increments/decrements `_activeSessions` for the default instance, then delegates to `_runPromptInner`. |
| `_runPromptInner(prompt, opts, sseWrite, client)` | Creates/reuses a session, subscribes to events, sends prompt via `promptAsync`, waits for session idle. |
| `collectSessionEvents(sessionId, sseWrite, signal, client)` | Opens an SSE stream to the kilo server, parses events, accumulates text deltas, tracks tool calls, auto-approves permissions. |
| `getEventStream(options, client)` | Wraps `client.event.subscribe()` and returns the async generator. |
| `getClientFor(provider, apiKey)` | Returns a cached or newly-spawned SDK client for the given credentials. Cache key is `sha256(provider:apiKey)`. |
| `_spawnPoolEntry(provider, apiKey, hash)` | Sets the provider's env var, spawns a kilo server, creates a client, stores in pool, restores env. Serialised per env-var via `_spawnLocks`. |
| `buildMergedConfig(overrides)` | Merges global `kilo.jsonc` → project `kilo.json` → runtime overrides. Injects auto-approve permissions. |

---

## Concurrency Model

### Three isolation levels

| Level | Mechanism | Scope |
|---|---|---|
| **Process isolation** | Separate `kilo.exe` process per credential set | Different `(provider, apiKey)` pairs |
| **Session isolation** | Kilo SDK supports multiple sessions per process | Same credentials, different prompts |
| **Request serialisation** | `_spawnLocks` map per env-var name | Spawning pool entries that write to the same env var |

### What runs in parallel vs. serial

| Scenario | Behaviour |
|---|---|
| Two requests, same credentials | ✅ Parallel — same pool entry, two sessions |
| Two requests, different credentials | ✅ Parallel — different pool entries, different processes |
| Two credential changes for the same env var | ⏳ Serialised via `_spawnLocks[envKey]` — second spawn waits for the first to finish setting env and spawning |
| `POST /api/config { restart: true }` | ⏳ Waits for `_activeSessions === 0` (default instance drain), then restarts |

---

## Startup Sequence

```
npm start
  │
  ├─ require('dotenv').config()        # Load .env → process.env
  ├─ Generate random KILO_SERVER_PASSWORD
  ├─ findKiloBin()                     # Search PATH + .antigravity/extensions
  ├─ findSDKDir()                      # Search .kilo/ + .config/kilo/ + extensions
  ├─ loadProjectConfig()               # Read project kilo.json
  ├─ loadGlobalConfig()                # Read ~/.config/kilo/kilo.jsonc
  │
  ├─ initKiloSDK()                     # Async
  │   ├─ Load @kilocode/sdk (server + client modules)
  │   ├─ Find free port (4096–4200)
  │   ├─ createKiloServer({ port, config })
  │   ├─ createKiloClient({ baseUrl, directory, auth })
  │   ├─ refreshProviderData()
  │   └─ Mark sdkReady = true
  │
  ├─ app.listen(PORT)                  # Express HTTP server
  │
  └─ Pool cleanup interval starts      # Every 10 min: close idle entries
```

---

## SSE Event Bus Architecture

```
kilo server           Kilo Webhook              HTTP Client
(event source)        (event collector)          (SSE consumer)
      │                      │                        │
      │──── SSE /event ─────→│                        │
      │   session.idle       │                        │
      │   message.part.delta │                        │
      │   permission.updated │                        │
      │   ...                │                        │
      │                      │──── text_delta ──────→│
      │                      │    tool_start         │
      │                      │    tool_done          │
      │                      │    done               │
      │                      │                        │
```

The webhook subscribes to the kilo server's internal event stream via `client.event.subscribe()`. It translates these into a simplified SSE protocol for the external HTTP client. Permission events are auto-approved internally; the client never sees them.
