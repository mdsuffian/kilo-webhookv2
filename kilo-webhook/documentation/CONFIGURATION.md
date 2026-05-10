# Configuration

Kilo Webhook reads configuration from four layers, in order of precedence (highest wins):

```
Runtime config (POST /api/config)
  ← Project kilo.json
    ← Global kilo.jsonc (~/.config/kilo/kilo.jsonc)
      ← .env file (environment variables)
```

---

## 1. Environment Variables (`.env`)

### Server

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP server listen port |

### Kilo Binary

| Variable | Default | Description |
|---|---|---|
| `KILO_BIN` | Auto-detected | Path to the `kilo` binary. Auto-detected from `~/.antigravity/extensions/kilocode.kilo-code-*/bin/kilo.exe` |
| `KILO_AGENT` | From `kilo.json` | Default agent name override (e.g. `supreme`, `smart`, `ask`) |
| `KILO_MODEL` | From `kilo.json` | Default model override (e.g. `deepseek/deepseek-chat`) |
| `WORKSPACE_DIR` | Parent of `kilo-webhook/` | Directory the agent works in |

### Provider API Keys

| Variable | Provider |
|---|---|
| `DEEPSEEK_API_KEY` | DeepSeek |
| `GROQ_API_KEY` | Groq |
| `OPENAI_API_KEY` | OpenAI |
| `ANTHROPIC_API_KEY` | Anthropic |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Google Generative AI (Gemini) |
| `MISTRAL_API_KEY` | Mistral |
| `OPENROUTER_API_KEY` | OpenRouter |
| `XAI_API_KEY` | xAI (Grok) |
| `TOGETHER_API_KEY` | Together AI |
| `COHERE_API_KEY` | Cohere |
| `FIREWORKS_API_KEY` | Fireworks AI |
| `PERPLEXITY_API_KEY` | Perplexity |
| `AZURE_API_KEY` | Azure OpenAI |
| `OLLAMA_API_KEY` | Ollama |
| `LMSTUDIO_API_KEY` | LM Studio |
| `AWS_ACCESS_KEY_ID` | Amazon Bedrock |

### Internal (auto-managed)

| Variable | Description |
|---|---|
| `KILO_SERVER_PASSWORD` | Randomly generated per startup. Used for kilo server Basic auth |
| `KILO_SERVER_USERNAME` | Always `kilo` |
| `KILO_CLIENT` | Always `vscode` |

---

## 2. Project `kilo.json`

Located at the project root (parent of `kilo-webhook/`). Example:

```json
{
  "$schema": "https://app.kilo.ai/config.json",
  "model": "deepseek-chat",
  "default_agent": "supreme",
  "agent": {
    "supreme": {
      "name": "SUPREME",
      "description": "Unified SUPREME Mode...",
      "file": ".kilo/agent/supreme.md",
      "mode": "primary",
      "color": "#D500F9",
      "permission": {
        "read": "allow",
        "edit": "allow",
        "bash": "allow",
        "glob": "allow",
        "grep": "allow",
        "skill": "allow",
        "task": "allow",
        "webfetch": "allow"
      }
    }
  },
  "permission": {
    "read": "allow",
    "edit": "allow",
    "bash": "allow",
    "glob": "allow",
    "grep": "allow",
    "skill": "allow",
    "task": "allow",
    "webfetch": "allow",
    "external_directory": "allow"
  },
  "snapshot": true,
  "compaction": { "auto": true, "prune": true },
  "plugin": ["@kilocode/plugin"]
}
```

### Key fields

| Field | Purpose |
|---|---|
| `model` | Default model (short name, e.g. `deepseek-chat`) |
| `default_agent` | Default agent mode |
| `agent.<name>.file` | Path to the agent definition markdown |
| `permission` | Tool permissions. The webhook server **overrides** these to `"allow"` for all tools |
| `snapshot` | Whether to snapshot context before tool calls |
| `compaction` | Automatic session compaction settings |

### Permission override

The webhook server **always** applies the following permission overrides, regardless of what is in `kilo.json`:

```javascript
const permissionsAllow = {
  read:              'allow',
  edit:              'allow',
  bash:              'allow',
  glob:              'allow',
  grep:              'allow',
  skill:             'allow',
  task:              'allow',
  webfetch:          'allow',
  external_directory: 'allow',
  write:             'allow',
  list:              'allow',
  lsp:               'allow',
};
```

---

## 3. Global Config (`~/.config/kilo/kilo.jsonc`)

Supports JSONC format (single-line `//` and block `/* */` comments are stripped). Merged into the project config with lower precedence.

**Example:**
```jsonc
{
  "model": "deepseek/deepseek-chat",
  "agent": {
    "smart": {
      "file": ".kilo/agent/smart.md",
      "mode": "primary"
    }
  }
}
```

---

## 4. Runtime Config (`POST /api/config`)

All changes are in-memory only — they do **not** modify `kilo.json` or `.env`.

### Update model / agent / workspace

```bash
curl -X POST http://localhost:3000/api/config \
  -H "Content-Type: application/json" \
  -d '{
    "model": "groq/llama-3.3-70b-versatile",
    "agent": "smart",
    "workspace": "C:\\vscode\\myproject"
  }'
```

### Add / update a provider API key

```bash
curl -X POST http://localhost:3000/api/config \
  -H "Content-Type: application/json" \
  -d '{
    "providerApiKeys": {
      "groq": "gsk_new_key_here",
      "deepseek": "sk_new_key_here"
    },
    "restart": true
  }'
```

When `restart: true`:
1. The server responds immediately with `{ "success": true, "restarting": true }`
2. The default SDK instance restarts to pick up the new keys (5–15 s)
3. Clients should poll `/api/health` until `sdkReady: true`

When `restart` is omitted:
- Provider API keys are injected into `process.env` immediately
- New **pool entries** spawned after this point will pick up the keys automatically
- The default SDK instance still needs a restart to use the new keys

---

## Provider → Environment Variable Map

Used both by the `POST /api/config` handler and the SDK pool spawner:

```javascript
const PROVIDER_ENV_MAP = {
  deepseek:          'DEEPSEEK_API_KEY',
  groq:              'GROQ_API_KEY',
  openai:            'OPENAI_API_KEY',
  anthropic:         'ANTHROPIC_API_KEY',
  google:            'GOOGLE_GENERATIVE_AI_API_KEY',
  mistral:           'MISTRAL_API_KEY',
  openrouter:        'OPENROUTER_API_KEY',
  xai:               'XAI_API_KEY',
  together:          'TOGETHER_API_KEY',
  cohere:            'COHERE_API_KEY',
  fireworks:         'FIREWORKS_API_KEY',
  perplexity:        'PERPLEXITY_API_KEY',
  azure:             'AZURE_API_KEY',
  ollama:            'OLLAMA_API_KEY',
  'lm-studio':       'LMSTUDIO_API_KEY',
  'amazon-bedrock':  'AWS_ACCESS_KEY_ID',
};
```

Unknown provider names follow the convention: `{PROVIDER}_API_KEY` (uppercased, hyphens → underscores).

---

## Model ID Normalisation

The server normalises model IDs to the `provider/model` format that the kilo server expects:

| Short form | Normalised |
|---|---|
| `deepseek-chat` | `deepseek/deepseek-chat` |
| `deepseek-reasoner` | `deepseek/deepseek-reasoner` |
| `deepseek-v4-flash` | `deepseek/deepseek-v4-flash` |
| `gemini-2.5-pro` | `google/gemini-2.5-pro-preview-05-06` |
| `gemini-2.5-flash` | `google/gemini-flash-lite-latest` |
| `gpt-4o` | `openai/gpt-4o` |
| `gpt-4o-mini` | `openai/gpt-4o-mini` |
| `claude-3-5-sonnet` | `anthropic/claude-3-5-sonnet-20241022` |
| `claude-3-5-haiku` | `anthropic/claude-3-5-haiku-20241022` |
| `claude-sonnet-latest` | `anthropic/claude-sonnet-4-5` |

Already-normalised IDs (containing `/`) are passed through untouched.

---

## Binary & SDK Discovery

### Kilo Binary

Search order:
1. `KILO_BIN` env var
2. `~/.antigravity/extensions/kilocode.kilo-code-<version>-<platform>/bin/kilo.exe` (or `kilo` on non-Windows)
3. PATH lookup

### Kilo SDK

Search order:
1. `../.kilo/node_modules/@kilocode/sdk` (workspace-local)
2. `~/.config/kilo/.kilo/node_modules/@kilocode/sdk`
3. `~/.kilo/node_modules/@kilocode/sdk`
4. Extension directory `~/.antigravity/extensions/kilocode.kilo-code-<version>/node_modules/@kilocode/sdk`
