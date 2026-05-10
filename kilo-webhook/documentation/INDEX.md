# Kilo Webhook — Documentation

> **Kilo Webhook** is a REST API server and web UI that exposes the [Kilo Code](https://kilo.ai) AI agent over HTTP. It mirrors the full functionality of the VS Code extension — streaming SSE, session management, tool execution, permission handling — and adds a credential-isolated SDK pool for concurrent multi-provider requests.

---

## Document Index

| Document | Description |
|---|---|
| [**INDEX.md**](INDEX.md) | this file — overview and navigation |
| [**ARCHITECTURE.md**](ARCHITECTURE.md) | System architecture, request lifecycle, module design, concurrency model, startup sequence |
| [**API-REFERENCE.md**](API-REFERENCE.md) | Complete reference for every REST endpoint: method, path, request body, response schema, error codes |
| [**WEB-UI.md**](WEB-UI.md) | Web interface guide: chat panel, API tester, documentation viewer, settings |
| [**CONFIGURATION.md**](CONFIGURATION.md) | Environment variables, `.env` format, project `kilo.json`, global config, runtime config API |
| [**SDK-POOL.md**](SDK-POOL.md) | Per-credential SDK instance pool: credential hashing, spawn mutex, environment isolation, idle reclamation, concurrency guarantees |
| [**STREAMING-PROTOCOL.md**](STREAMING-PROTOCOL.md) | SSE event protocol: event types, field reference, state machine, backpressure, client implementation guide |

---

## Quick Navigation

### I want to…

| Goal | Start here |
|---|---|
| Start the server | [`CONFIGURATION.md`](CONFIGURATION.md) → Quick Start |
| Call an API endpoint | [`API-REFERENCE.md`](API-REFERENCE.md) |
| Test from Postman or cURL | [`API-REFERENCE.md`](API-REFERENCE.md) → Prompt examples |
| Understand how the SDK pool works | [`SDK-POOL.md`](SDK-POOL.md) |
| Build a streaming client | [`STREAMING-PROTOCOL.md`](STREAMING-PROTOCOL.md) |
| Use the web UI | [`WEB-UI.md`](WEB-UI.md) |
| Understand the system design | [`ARCHITECTURE.md`](ARCHITECTURE.md) |
| Configure providers and models | [`CONFIGURATION.md`](CONFIGURATION.md) |

---

## Technology Stack

| Layer | Technology |
|---|---|
| HTTP server | Express.js 4 |
| Kilo integration | `@kilocode/sdk` v7.2 (client + server modules) |
| Kilo runtime | Standalone `kilo.exe` binary spawned per process |
| Environment | `dotenv` + `process.env` |
| SSE streaming | Native `text/event-stream` with `ReadableStream` |
| Web UI | Vanilla HTML + CSS + JavaScript (no framework) |
| Shared-nothing pool | Isolated Node.js subprocesses per credential set |

### Port allocation

| Port | Owner |
|---|---|
| `3000` | Kilo Webhook HTTP server (Express) |
| `4096` | Default kilo SDK instance (started at boot) |
| `4201`–`4500` | Dynamic — per-credential pool entries |

---

## File Layout

```
kilo-webhook/
├── server.js                  # Main HTTP server (Express)
├── public/
│   └── index.html             # Web UI (single-page app)
├── package.json
├── .env                       # Environment configuration
├── .env.example               # Template for new installs
├── documentation/
│   ├── INDEX.md               # ← you are here
│   ├── ARCHITECTURE.md
│   ├── API-REFERENCE.md
│   ├── WEB-UI.md
│   ├── CONFIGURATION.md
│   ├── SDK-POOL.md
│   └── STREAMING-PROTOCOL.md
└── README.md                  # Quick-start overview
```

---

## Related

- [Kilo Code VS Code Extension](https://marketplace.visualstudio.com/items?itemName=kilocode.kilo-code)
- [Kilo AI Platform](https://kilo.ai)
- [`@kilocode/sdk`](https://www.npmjs.com/package/@kilocode/sdk)
