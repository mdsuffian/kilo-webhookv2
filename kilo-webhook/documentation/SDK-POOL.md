# SDK Instance Pool

The SDK pool allows multiple concurrent requests using **different credentials** to run completely independently — each gets its own isolated kilo SDK process.

---

## Motivation

Without a pool, all requests share a single SDK process. This causes two problems:

1. **Credential collision** — changing the API key for one provider requires an environment variable change and a full SDK restart, interrupting all in-progress requests
2. **Model routing** — if Request A needs DeepSeek and Request B needs Groq, the single instance must support both, but switching between them is fragile

The pool solves both by ensuring each unique `(provider, apiKey)` pair gets its own isolated process.

---

## Architecture

```
                               _sdkPool (Map)
                   ┌──────────────────────────────┐
                   │  hash → { server, client,     │
                   │           provider, lastUsed } │
                   │                              │
  getClientFor("groq", "gsk-A")                   │
    hash = sha256("groq:gsk-A")                   │
    ──→ lookup _sdkPool.get(hash)                 │
        │ miss                                    │
        ├─ _entryLocks.set(hash, promise)         │
        ├─ _spawnPoolEntry(provider, key, hash)   │
        │   │                                     │
        │   ├─ Acquire _spawnLocks[envKey] ───────┼── serialises per env-var
        │   ├─ store original process.env[KEY]    │
        │   ├─ set process.env[KEY] = apiKey      │
        │   ├─ createKiloServer({ port, config }) │
        │   ├─ createKiloClient({ auth })         │
        │   ├─ restore process.env[KEY]           │
        │   └─ store entry in _sdkPool            │
        │                                         │
        └─ return client                          │
                         ┌────────────────────────┘
                         │
                         ▼
              ┌─────────────────────┐
              │  kilo server        │
              │  @ 127.0.0.1:42xx   │
              │  Inherited env vars │
              │  (isolated per      │
              │   credential set)   │
              └─────────────────────┘
```

---

## Key Components

### `_credHash(provider, apiKey)` → `string`

SHA-256 hash of `"provider:apiKey"` truncated to 20 hex characters. Used as the pool map key.

```javascript
_credHash("groq", "gsk-abc123") → "a1b2c3d4e5f6a7b8c9d0"
```

### `_sdkPool` — `Map<hash, {server, client, provider, lastUsed}>`

The main pool of spawned SDK instances. Entries are:
- **Created** on first use (cache miss)
- **Reused** on subsequent requests (cache hit)
- **Removed** after 30 minutes of inactivity (idle reclamation)

### `_entryLocks` — `Map<hash, Promise<client>>`

Prevents duplicate creation when multiple requests arrive simultaneously for the same uncached credential set. Only the first caller creates the entry; subsequent callers await the same promise.

### `_spawnLocks` — `Map<envKey, Promise>`

Serialises the critical section where `process.env` is temporarily changed. Keyed by the environment variable name so that:
- Two spawns for different env vars (e.g. `GROQ_API_KEY` and `DEEPSEEK_API_KEY`) run in parallel
- Two spawns for the same env var (e.g. two different Groq keys) run sequentially

---

## Environment Variable Isolation

The kilo binary inherits the parent process's environment **at spawn time**. The pool uses a save-set-spawn-restore pattern:

```javascript
async function _spawnPoolEntry(provider, apiKey, hash) {
  const envKey = PROVIDER_ENV_MAP[provider] || `${provider}_API_KEY`;

  // Acquire mutex for this specific env var
  const lock = _spawnLocks.get(envKey) || Promise.resolve();
  _spawnLocks.set(envKey, lock.then(async () => {

    // Save original
    const saved = process.env[envKey];

    // Set custom key
    process.env[envKey] = apiKey;

    try {
      // Spawn — child inherits current env
      const { createKiloServer } = await loadSDKModule('server');
      const server = await createKiloServer({ port, config });
      // ... create client, store entry ...
    } finally {
      // Restore original — spawned child already captured the key
      if (saved !== undefined) process.env[envKey] = saved;
      else delete process.env[envKey];
    }
  }));
}
```

This guarantees that:
1. The spawned process sees **only** the intended API key
2. Other concurrent spawns for the same provider are serialised
3. The parent's original environment is always restored

---

## Cache Key Distribution

```
Provider        API Key              Hash
─────────────────────────────────────────────
groq            gsk-abc123           a1b2c3d4e5f6a7b8c9d0   → entry A
groq            gsk-xyz789           0f1e2d3c4b5a69788796   → entry B (different key → different process)
deepseek        sk-abc123            fedcba9876543210fedc   → entry C (different provider → different process)
```

---

## Entry Lifecycle

```
Time
│
├─ T+0s     Request A arrives with (groq, gsk-A)
│           _sdkPool miss → spawn entry → store → return client
│           Request runs...
│
├─ T+1s     Request B arrives with same (groq, gsk-A)
│           _sdkPool hit → return cached client → both requests run concurrently
│
├─ T+30min  No further requests for (groq, gsk-A)
│           Cleanup interval fires → close server → delete entry
│
├─ T+31min  Request C arrives with same (groq, gsk-A) again
│           Cache miss → spawn new process
```

---

## Idle Reclamation

```javascript
setInterval(() => {
  const IDLE_MS = 30 * 60_000; // 30 minutes
  for (const [hash, entry] of _sdkPool) {
    if (Date.now() - entry.lastUsed > IDLE_MS) {
      try { entry.server.close(); } catch {}
      _sdkPool.delete(hash);
    }
  }
}, 10 * 60_000).unref(); // Check every 10 minutes
```

- Runs every 10 minutes (process exits if nothing else keeps it alive, due to `.unref()`)
- Closes the kilo server (`entry.server.close()` disconnects the child process)
- Next request for a retired entry creates a fresh process

---

## Concurrency Guarantees

| Scenario | Guarantee |
|---|---|
| Same credentials, N requests | N concurrent sessions on one pool entry |
| Different credentials, N requests | N concurrent sessions on N pool entries |
| Same env var, 2 spawns | Serialised (`_spawnLocks`) — never two at once |
| Different env vars, 2 spawns | Parallel — each locks its own envKey |
| Pool entry spawn + default SDK restart | Independent — different process, different ports |
| `/api/config` restart with pool entries live | Default SDK restarts, pool entries unaffected |

---

## Port Allocation

| Range | Owner |
|---|---|
| `4096`–`4200` | Default SDK instance |
| `4201`–`4500` | Pool entries (dynamic) |

The port scanner finds a free port in the pool range for each spawn:

```javascript
async function findFreePort(start = 4096, end = 4200) {
  for (let p = start; p <= end; p++) {
    if (await isPortFree(p)) return p;
  }
  throw new Error(`No free port in range ${start}-${end}`);
}
```

Pool entries use the range `4201`–`4500` (passed as `start=4201, end=4500`).

---

## Comparison with Alternatives

| Approach | Isolation | Startup Cost | Memory | Complexity |
|---|---|---|---|---|
| **Per-request spawn** | ✅ Perfect | ❌ 5–15 s every request | ❌ Scales with requests | High |
| **Per-credential pool** | ✅ Perfect | ⏳ 5–15 s first use only | ⚠ Scales with unique credentials | Moderate |
| **Single SDK + drain** | ❌ Serialises cred changes | ✅ Zero overhead | ✅ One process | Low |
| **Single SDK (no drain)** | ❌ Breaks in-progress | ✅ Zero overhead | ✅ One process | Lowest |

The per-credential pool hits the sweet spot for a development webhook: predictable isolation without paying the spawn cost on every request.
