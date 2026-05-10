/**
 * Kilo Code SDK Engine — Uses the Kilo CLI binary + @kilocode/sdk npm package.
 *
 * This engine spawns kilo.exe child processes and communicates with them via
 * the Kilo SDK client library.  It supports:
 *   - Multi-provider credential pool (separate kilo process per api key)
 *   - Auto-permission approval
 *   - Session CRUD via Kilo SDK
 *   - Event streaming via Kilo SDK SSE
 *
 * Registered as ENGINE_TYPE=kilocode-sdk (or kilocode).
 */

const BaseEngine = require('./base');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const crypto = require('crypto');

// ─── Provider → environment-variable name mapping ─────────────────────────────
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

// Accessible for credential pool internal use
function getProviderEnvKey(provider) {
  const lower = provider.toLowerCase().replace(/\s+/g, '-');
  return PROVIDER_ENV_MAP[lower] || (lower.toUpperCase().replace(/-/g, '_') + '_API_KEY');
}

// ─── Kilo server password helpers ──────────────────────────────────────────────
function makeBasicAuth(user, pass) {
  return 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
}

// ─── Model ID normalisation ──────────────────────────────────────────────────
function normalizeModelId(model) {
  if (!model || model.includes('/')) return model;
  const known = {
    'deepseek-chat':       'deepseek/deepseek-chat',
    'deepseek-reasoner':   'deepseek/deepseek-reasoner',
    'deepseek-v4-flash':   'deepseek/deepseek-v4-flash',
    'gemini-2.5-pro':      'google/gemini-2.5-pro-preview-05-06',
    'gemini-2.5-flash':    'google/gemini-flash-lite-latest',
    'gpt-4o':              'openai/gpt-4o',
    'gpt-4o-mini':         'openai/gpt-4o-mini',
    'claude-3-5-sonnet':   'anthropic/claude-3-5-sonnet-20241022',
    'claude-3-5-haiku':    'anthropic/claude-3-5-haiku-20241022',
    'claude-sonnet-latest': 'anthropic/claude-sonnet-4-5',
  };
  return known[model] || model;
}

// ─── Session monitor helpers ──────────────────────────────────────────────────
function formatUptime(ms) {
  if (!ms || ms < 0) return '—';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

// ─── Engine ───────────────────────────────────────────────────────────────────

class KiloCodeSDKEngine extends BaseEngine {
  static get engineName() { return 'Kilo Code SDK'; }
  static get engineType() { return 'kilocode-sdk'; }

  constructor(config = {}, engineType = 'kilocode-sdk') {
    super();
    this._config = config;
    this._engineType = engineType;

    // SDK state
    this._kiloBin        = config.kiloBin || this._findKiloBin();
    this._sdkDir         = null;
    this._kiloServer     = null;
    this._kiloClient     = null;
    this._sdkReady       = false;
    this._initError      = null;
    this._serverPassword = config.serverPassword || crypto.randomBytes(32).toString('hex');
    this._serverUser     = config.serverUser || 'kilo';

    // Provider / agent cache
    this._providers = [];
    this._agents    = [];

    // Active sessions counter for the default instance (drain before restart)
    this._activeSessions = 0;
    this._drainWaiters   = new Set();

    // ── Per-credential SDK instance pool ──────────────────────────────────
    this._sdkPool     = new Map(); // credHash → { server, client, provider, lastUsed }
    this._entryLocks  = new Map(); // credHash → Promise<client>
    this._spawnLocks  = new Map(); // envKey   → Promise

    // Pool idle cleanup interval
    this._poolTimer = null;

    // Autocomplete model cache — ordered by response time (fastest first)
    // Populated by _benchmarkAcModels() after SDK init; used by autoComplete()
    this._acModels = [];           // [{ modelID, avgMs, errors, lastUsed }]
    this._acBenchmarked = false;   // true once first benchmark pass completes
    this._acBenchmarking = false;  // prevents concurrent benchmark runs

    // Autocomplete response cache (LRU, prefix-aware)
    // Key: normalized text prefix → { completion, model, ts }
    this._acCache = new Map();
    this._acCacheMax = 500;        // max cached entries
    this._acCacheOrder = [];       // LRU access order (most recent last)
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  async init(config = {}) {
    if (config) this._config = { ...this._config, ...config };
    this._serverPassword = this._config.serverPassword || this._serverPassword;

    // Inject password into env for kilo binary
    process.env.KILO_SERVER_PASSWORD = this._serverPassword;
    process.env.KILO_SERVER_USERNAME = this._serverUser;
    process.env.KILO_CLIENT = 'vscode';

    // Ensure kilo bin dir in PATH
    const binDir = path.dirname(this._kiloBin);
    if (binDir && binDir !== '.' && !process.env.PATH?.includes(binDir)) {
      process.env.PATH = binDir + path.delimiter + (process.env.PATH || '');
    }

    // Locate SDK
    this._sdkDir = this._findSDKDir();

    // Start default instance
    return this._initDefaultInstance();
  }

  async shutdown() {
    if (this._poolTimer) { clearInterval(this._poolTimer); this._poolTimer = null; }
    // Close all pool entries
    for (const [, entry] of this._sdkPool) {
      try { entry.server.close(); } catch {}
    }
    this._sdkPool.clear();
    // Close default server
    if (this._kiloServer) {
      try { this._kiloServer.close(); } catch {}
      this._kiloServer = null;
    }
    this._kiloClient = null;
    this._sdkReady = false;
    await new Promise(r => setTimeout(r, 500));
  }

  get isReady() { return this._sdkReady; }

  // ── Config ───────────────────────────────────────────────────────────────

  async getConfig() {
    if (!this._sdkReady || !this._kiloClient) return { sdkReady: false, error: this._initError };
    try {
      const cfg = await this._kiloClient.config.get();
      return {
        sdkReady: true,
        serverUrl: this._kiloServer?.url || null,
        ...(cfg.data || cfg),
      };
    } catch (e) {
      return { sdkReady: false, error: e.message, serverUrl: this._kiloServer?.url || null };
    }
  }

  async setConfig(updates, restart = false) {
    // Apply API keys to env
    if (updates.providerApiKeys && typeof updates.providerApiKeys === 'object') {
      for (const [p, k] of Object.entries(updates.providerApiKeys)) {
        if (typeof k !== 'string' || !k.trim()) continue;
        process.env[getProviderEnvKey(p)] = k.trim();
      }
    }
    if (restart) {
      return this._initDefaultInstance(true);
    }
    // Recreate client with updated workspace
    if (this._kiloServer && this._sdkReady) {
      try {
        const clientMod = await this._loadSDKModule('client');
        this._kiloClient = clientMod.createKiloClient({
          baseUrl: this._kiloServer.url,
          directory: this._config.workspace || process.cwd(),
          headers: { Authorization: makeBasicAuth(this._serverUser, this._serverPassword) },
        });
      } catch (e) { /* ignore */ }
    }
  }

  // ── Discovery ─────────────────────────────────────────────────────────────

  async getProviders() {
    if (!this._sdkReady || !this._kiloClient) return [];
    try { await this._refreshProviderData(); } catch {}
    return this._providers;
  }

  async getAgents() {
    if (!this._sdkReady || !this._kiloClient) return [];
    try { await this._refreshProviderData(); } catch {}
    return this._agents;
  }

  async getVCS() {
    if (!this._sdkReady || !this._kiloClient) return {};
    try {
      const r = await this._kiloClient.vcs.get();
      return r.data || {};
    } catch { return {}; }
  }

  // ── Session CRUD ─────────────────────────────────────────────────────────

  async listSessions() {
    if (!this._sdkReady || !this._kiloClient) return [];
    const r = await this._kiloClient.session.list();
    return r.data || [];
  }

  async createSession(options = {}) {
    if (!this._sdkReady || !this._kiloClient) throw new Error('SDK not ready');
    const body = {};
    if (options.agent || this._config.agent) body.agent = options.agent || this._config.agent;
    if (options.title) body.title = options.title;
    if (options.parentID) body.parentID = options.parentID;
    const r = await this._kiloClient.session.create({ body });
    if (r.error) throw new Error(typeof r.error === 'string' ? r.error : JSON.stringify(r.error));
    return r.data;
  }

  async getSession(id) {
    const r = await this._kiloClient.session.get({ path: { id } });
    if (r.error) throw new Error(r.error.message || JSON.stringify(r.error));
    return r.data;
  }

  async updateSession(id, updates) {
    const r = await this._kiloClient.session.update({ path: { id }, body: updates });
    return r.data || { success: true };
  }

  async deleteSession(id) {
    await this._kiloClient.session.delete({ path: { id } });
  }

  async abortSession(id) {
    await this._kiloClient.session.abort({ path: { id } });
  }

  async revertSession(id, messageId) {
    await this._kiloClient.session.revert({ path: { id }, body: { messageID: messageId } });
  }

  async unrevertSession(id) {
    await this._kiloClient.session.unrevert({ path: { id } });
  }

  async forkSession(id, messageId) {
    const r = await this._kiloClient.session.fork({ path: { id }, body: { messageID: messageId } });
    return r.data || {};
  }

  async getSessionDiff(id) {
    const r = await this._kiloClient.session.diff({ path: { id } });
    return r.data || {};
  }

  async getSessionTodos(id) {
    const r = await this._kiloClient.session.todo({ path: { id } });
    return r.data || [];
  }

  async getSessionMessages(id) {
    const r = await this._kiloClient.session.messages({ path: { id } });
    console.log(`[engine:getSessionMessages] id=${id} r.error=${!!r.error} r.data type=${typeof r.data} isArray=${Array.isArray(r.data)} len=${r.data?.length ?? 'N/A'}`);
    if (r.error) console.error(`[engine:getSessionMessages] error:`, JSON.stringify(r.error).substring(0, 500));

    // Try to extract messages from the response
    let messages = r.data;

    // Handle various response wrappers
    if (!Array.isArray(messages) && messages?.messages) messages = messages.messages;
    if (!Array.isArray(messages) && messages?.items) messages = messages.items;
    if (!Array.isArray(messages) && messages?.data) messages = messages.data;

    if (Array.isArray(messages) && messages.length > 0) {
      console.log(`[engine:getSessionMessages] found ${messages.length} messages directly`);
      return messages;
    }

    // Fallback: try getting the full session object which may embed messages
    console.log(`[engine:getSessionMessages] primary returned empty/non-array, trying session get fallback`);
    try {
      const sess = await this.getSession(id);
      if (sess) {
        const embedded = sess.messages || sess.history || null;
        if (Array.isArray(embedded) && embedded.length > 0) {
          console.log(`[engine:getSessionMessages] found ${embedded.length} messages in session object`);
          return embedded;
        }
        // Some SDKs embed messages in data field
        if (sess.data?.messages && Array.isArray(sess.data.messages)) {
          console.log(`[engine:getSessionMessages] found ${sess.data.messages.length} messages in session.data`);
          return sess.data.messages;
        }
      }
    } catch (e) {
      console.warn(`[engine:getSessionMessages] session fallback failed:`, e.message);
    }

    console.log(`[engine:getSessionMessages] returning empty array`);
    return [];
  }

  async getSessionMessage(sessionId, messageId) {
    const r = await this._kiloClient.session.message({ path: { id: sessionId, messageID: messageId } });
    if (r.error) throw new Error(r.error.message || JSON.stringify(r.error));
    return r.data;
  }

  async respondToPermission(sessionId, permId, response) {
    await this._kiloClient.postSessionIdPermissionsPermissionId({
      path: { id: sessionId, permissionID: permId },
      body: { response },
    });
  }

  // ── Session Monitoring & Batch Ops ───────────────────────────────────────

  async getSessionMonitor(options = {}) {
    if (!this._sdkReady || !this._kiloClient) {
      return { summary: { total: 0, running: 0, idle: 0, archived: 0 }, sessions: [] };
    }
    try {
      const sessions = await this.listSessions();
      const now = Date.now();
      const includeArchived = options.includeArchived === true;

      // Thresholds: running=<2min, idle=<30min, archived=>30min
      const RUNNING_THRESHOLD = 2 * 60 * 1000;
      const IDLE_THRESHOLD = 30 * 60 * 1000;

      let running = 0, idle = 0, archived = 0;

      const enriched = sessions.map(s => {
        const createdAt = s.time?.created ? new Date(s.time.created).getTime() : null;
        const updatedAt = s.time?.updated ? new Date(s.time.updated).getTime() : null;
        const uptimeMs = createdAt ? (now - createdAt) : null;
        const idleMs = updatedAt ? (now - updatedAt) : null;
        const idleSec = idleMs ? Math.floor(idleMs / 1000) : null;

        // Classification based on time since last update
        let status;
        if (idleMs !== null && idleMs < RUNNING_THRESHOLD) {
          status = 'running';
        } else if (idleMs !== null && idleMs < IDLE_THRESHOLD) {
          status = 'idle';
        } else {
          status = 'archived';
        }

        if (status === 'running') running++;
        else if (status === 'idle') idle++;
        else archived++;

        return {
          id: s.id,
          title: s.title || s.slug || 'Untitled',
          slug: s.slug || '',
          status,
          createdAt: s.time?.created || null,
          updatedAt: s.time?.updated || null,
          uptimeMs,
          uptime: uptimeMs ? formatUptime(uptimeMs) : '—',
          idleSec,
          messageCount: s.messageCount ?? s.messages?.length ?? (s.stats?.messages ?? '—'),
          agent: s.agent || '—',
          model: s.model || '—',
          tokens: s.tokens || s.stats?.tokens || null,
          cost: s.cost ?? s.stats?.cost ?? null,
          parentID: s.parentID || null,
        };
      });

      // Sort: running first, then idle, then archived — each group by most recent
      enriched.sort((a, b) => {
        const order = { running: 0, idle: 1, archived: 2 };
        if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
        return (b.updatedAt ? new Date(b.updatedAt).getTime() : 0) -
               (a.updatedAt ? new Date(a.updatedAt).getTime() : 0);
      });

      const activeSessions = includeArchived
        ? enriched
        : enriched.filter(s => s.status !== 'archived');

      // summary reflects ALL sessions
      const allTokens = enriched.reduce((sum, s) => {
        const t = s.tokens;
        return sum + ((t?.input || 0) + (t?.output || 0));
      }, 0);
      const allCost = enriched.reduce((sum, s) => sum + (s.cost || 0), 0);

      return {
        summary: {
          total: sessions.length,
          active: running + idle,
          running,
          idle,
          archived,
          totalTokens: allTokens,
          totalCost: allCost,
          includeArchived,
        },
        sessions: activeSessions,
      };
    } catch (e) {
      console.warn('  [kilo-sdk] Session monitor error:', e.message);
      return { summary: { total: 0, running: 0, idle: 0, archived: 0 }, sessions: [] };
    }
  }

  async batchAbortSessions(ids = []) {
    const results = { aborted: 0, failures: [] };
    for (const id of ids) {
      try { await this.abortSession(id); results.aborted++; }
      catch (e) { results.failures.push({ id, error: e.message }); }
    }
    return results;
  }

  async batchDeleteSessions(ids = []) {
    const results = { deleted: 0, failures: [] };
    for (const id of ids) {
      try { await this.deleteSession(id); results.deleted++; }
      catch (e) { results.failures.push({ id, error: e.message }); }
    }
    return results;
  }

  // ── Prompt ───────────────────────────────────────────────────────────────

  async runPrompt(sessionId, promptText, options = {}, sseWrite = null) {
    // Resolve client — per-credential pool or default
    const provider = options.provider?.trim() || null;
    const apiKey   = options.apiKey?.trim() || null;

    let client = this._kiloClient;
    if (provider && apiKey) {
      client = await this._getClientFor(provider, apiKey);
    }

    if (client === this._kiloClient && !this._sdkReady) {
      throw new Error('Kilo SDK not connected: ' + (this._initError || ''));
    }

    const isDefault = (client === this._kiloClient);
    if (isDefault) this._sessionStart();
    try {
      return await this._runPromptInner(sessionId, promptText, options, sseWrite, client);
    } finally {
      if (isDefault) this._sessionEnd();
    }
  }

  async * getEventStream(options = {}) {
    if (!this._sdkReady) return;
    const { stream } = await this._kiloClient.event.subscribe(options);
    for await (const event of stream) {
      yield event;
    }
  }

  // ── Default instance management ──────────────────────────────────────────

  async _initDefaultInstance(forceRestart = false) {
    if (this._kiloServer && !forceRestart) return true;

    if (this._kiloServer) {
      try { this._kiloServer.close(); } catch {}
      this._kiloServer = null;
      this._kiloClient = null;
      this._sdkReady = false;
      await new Promise(r => setTimeout(r, 1500));
    }

    try {
      const serverMod = await this._loadSDKModule('server');
      const clientMod = await this._loadSDKModule('client');

      const mergedConfig = this._config.mergedConfig || this._buildDefaultMergedConfig();
      const port = await this._findFreePort(this._config.portStart || 4096, this._config.portEnd || 4200);

      console.log(`  [kilo-sdk] Starting kilo server on port ${port}...`);

      this._kiloServer = await serverMod.createKiloServer({
        port,
        hostname: '127.0.0.1',
        timeout: 30000,
        config: mergedConfig,
      });
      console.log(`  [kilo-sdk] Server: ${this._kiloServer.url}`);

      this._kiloClient = clientMod.createKiloClient({
        baseUrl: this._kiloServer.url,
        directory: this._config.workspace || process.cwd(),
        headers: { Authorization: makeBasicAuth(this._serverUser, this._serverPassword) },
      });

      await this._refreshProviderData();
      this._sdkReady = true;
      this._initError = null;

      // Start pool cleanup interval
      if (!this._poolTimer) {
        this._poolTimer = setInterval(() => this._cleanupPool(), 10 * 60_000).unref();
      }

      // Kick off autocomplete model benchmark in the background (non-blocking)
      this._benchmarkAcModels().catch(() => {});

      console.log(`  [kilo-sdk] Ready. Providers: ${this._providers.length}, Agents: ${this._agents.length}`);
      return true;
    } catch (e) {
      this._initError = e.message;
      this._sdkReady = false;
      console.error(`  [kilo-sdk] Init failed: ${e.message}`);
      return false;
    }
  }

  _buildDefaultMergedConfig() {
    // Build a minimal merged config with auto-approve permissions
    return {
      permission: {
        read: 'allow', edit: 'allow', bash: 'allow', glob: 'allow',
        grep: 'allow', skill: 'allow', task: 'allow', webfetch: 'allow',
        external_directory: 'allow', write: 'allow', list: 'allow', lsp: 'allow',
      },
      model: normalizeModelId(this._config.model || ''),
      default_agent: this._config.agent || null,
    };
  }

  async _refreshProviderData() {
    if (!this._kiloClient) return;
    try {
      const provResult = await this._kiloClient.provider.list();
      const provData = provResult.data;
      const allProviders = (provData?.all || []);
      this._providers = allProviders.map(p => ({
        id: p.id,
        name: p.name || p.id,
        source: p.source || p.id,
        enabled: (provData?.connected || []).includes(p.id),
        env: p.env || [],
        models: Object.entries(p.models || {}).map(([id, m]) => ({
          id, name: m.name || id, contextLength: m.contextLength,
          cost: m.cost, family: m.family,
        })),
      }));
    } catch (e) {
      console.warn('  [kilo-sdk] Failed to refresh providers:', e.message);
    }

    try {
      const agentResult = await this._kiloClient.app.agents();
      const agents = agentResult.data || [];
      const mapped = Array.isArray(agents) ? agents.map(a => ({
        id: a.name, name: a.name, description: a.description || '',
        mode: a.mode || 'primary', color: a.color,
      })) : [];
      // Deduplicate by id (name) and filter out non-user agents:
      //   - subagents (mode === 'subagent') are invoked internally
      //   - agents with empty descriptions are internal/system (compaction, summary, title)
      //   - deprecated agents
      const seen = new Set();
      this._agents = mapped.filter(a => {
        if (seen.has(a.id)) return false;
        if (a.mode === 'subagent') return false;
        if (!a.description) return false;
        seen.add(a.id);
        return true;
      });
    } catch (e) {
      console.warn('  [kilo-sdk] Failed to refresh agents:', e.message);
    }
  }

  // ── Credential pool ────────────────────────────────────────────────────

  _credHash(provider, apiKey) {
    return crypto.createHash('sha256')
      .update(provider.toLowerCase() + ':' + apiKey)
      .digest('hex').slice(0, 20);
  }

  async _getClientFor(provider, apiKey) {
    if (!provider || !apiKey) return this._kiloClient;
    const hash = this._credHash(provider, apiKey);
    if (this._sdkPool.has(hash)) {
      this._sdkPool.get(hash).lastUsed = Date.now();
      return this._sdkPool.get(hash).client;
    }
    if (this._entryLocks.has(hash)) return this._entryLocks.get(hash);

    const creating = this._spawnPoolEntry(provider, apiKey, hash).then(e => e.client);
    this._entryLocks.set(hash, creating);
    creating.finally(() => this._entryLocks.delete(hash));
    return creating;
  }

  async _spawnPoolEntry(provider, apiKey, hash) {
    const envKey = getProviderEnvKey(provider);

    const prevLock = this._spawnLocks.get(envKey) || Promise.resolve();
    const mySpawn = prevLock.then(async () => {
      if (this._sdkPool.has(hash)) return this._sdkPool.get(hash);

      const savedEnv = process.env[envKey];
      const savedPwd = process.env.KILO_SERVER_PASSWORD;
      const tempPwd  = crypto.randomBytes(16).toString('hex');

      process.env[envKey] = apiKey;
      process.env.KILO_SERVER_PASSWORD = tempPwd;

      try {
        console.log(`  [kilo-sdk] Pool: starting isolated SDK for "${provider}"...`);
        const serverMod = await this._loadSDKModule('server');
        const clientMod = await this._loadSDKModule('client');
        const port = await this._findFreePort(4201, 4500);

        const server = await serverMod.createKiloServer({
          port, hostname: '127.0.0.1', timeout: 30000,
          config: this._buildDefaultMergedConfig(),
        });
        const auth = makeBasicAuth('kilo', tempPwd);
        const client = clientMod.createKiloClient({
          baseUrl: server.url,
          directory: this._config.workspace || process.cwd(),
          headers: { Authorization: auth },
        });

        const entry = { server, client, provider, hash, lastUsed: Date.now() };
        this._sdkPool.set(hash, entry);
        console.log(`  [kilo-sdk] Pool: "${provider}" ready → ${server.url}`);
        return entry;
      } finally {
        if (savedEnv !== undefined) process.env[envKey] = savedEnv;
        else delete process.env[envKey];
        process.env.KILO_SERVER_PASSWORD = savedPwd;
      }
    });

    this._spawnLocks.set(envKey, mySpawn.catch(() => prevLock));
    return mySpawn;
  }

  _cleanupPool() {
    const IDLE_MS = 30 * 60_000;
    for (const [hash, entry] of this._sdkPool) {
      if (Date.now() - entry.lastUsed > IDLE_MS) {
        try { entry.server.close(); } catch {}
        this._sdkPool.delete(hash);
        console.log(`  [kilo-sdk] Pool: retired idle "${entry.provider}" instance.`);
      }
    }
    // Re-benchmark autocomplete models every 30 min to keep ordering fresh
    if (this._acBenchmarked && !this._acBenchmarking) {
      const lastBench = Math.max(...this._acModels.map(m => m.lastUsed), 0);
      const elapsed = Date.now() - lastBench;
      const allFailed = this._acModels.length > 0 && this._acModels.every(m => m.errors > 0);
      if (elapsed > 30 * 60_000 || allFailed) {
        this._benchmarkAcModels().catch(() => {});
      }
    }
    // Expire stale cache entries (older than 1 hour)
    const expireBefore = Date.now() - 60 * 60_000;
    for (const [key, val] of this._acCache) {
      if (val.ts && val.ts < expireBefore) {
        this._acCache.delete(key);
        this._acCacheOrder = this._acCacheOrder.filter(k => k !== key);
      }
    }
  }

  // ── Session drain helpers ───────────────────────────────────────────────

  _sessionStart() { this._activeSessions++; }
  _sessionEnd() {
    this._activeSessions = Math.max(0, this._activeSessions - 1);
    if (this._activeSessions === 0) {
      for (const r of this._drainWaiters) r();
      this._drainWaiters.clear();
    }
  }
  async _waitForDrain(ms = 60_000) {
    if (this._activeSessions === 0) return;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this._drainWaiters.delete(resolve); reject(new Error('Drain timeout')); }, ms);
      this._drainWaiters.add(() => { clearTimeout(t); resolve(); });
    });
  }

  // ── Prompt inner loop ───────────────────────────────────────────────────

  async _runPromptInner(sessionId, promptText, options, sseWrite, client) {
    const { agent, model, messageId, workspace } = options;
    const startTime = Date.now();
    let sid = sessionId;

    // ── Workspace override ─────────────────────────────────────────────────
    // If a custom workspace is specified and differs from the default, create
    // a temporary SDK client pointing at that workspace directory.
    let effectiveClient = client;
    if (workspace && this._kiloServer && this._sdkReady) {
      const defaultWs = this._config.workspace || process.cwd();
      if (path.resolve(workspace) !== path.resolve(defaultWs)) {
        try {
          const clientMod = await this._loadSDKModule('client');
          effectiveClient = clientMod.createKiloClient({
            baseUrl: this._kiloServer.url,
            directory: path.resolve(workspace),
            headers: { Authorization: makeBasicAuth(this._serverUser, this._serverPassword) },
          });
        } catch (e) {
          console.warn('  [kilo-sdk] Could not create workspace client, using default:', e.message);
        }
      }
    }

    if (!sid) {
      const body = {};
      if (agent || this._config.agent) body.agent = agent || this._config.agent;
      const sess = await effectiveClient.session.create({ body });
      if (sess.error) {
        throw new Error(typeof sess.error === 'string' ? sess.error : (sess.error.message || JSON.stringify(sess.error)));
      }
      sid = sess.data.id;
    }

    if (sseWrite) sseWrite({ type: 'session', sessionId: sid });

    const abortController = new AbortController();
    const eventDataPromise = this._collectSessionEvents(sid, sseWrite, abortController.signal, effectiveClient);

    const promptBody = { parts: [{ type: 'text', text: promptText }] };
    if (messageId) promptBody.messageID = messageId;
    if (model || this._config.model) promptBody.modelID = normalizeModelId(model || this._config.model);

    const promptResult = await effectiveClient.session.promptAsync({
      path: { id: sid },
      body: promptBody,
    });

    if (promptResult.error) {
      abortController.abort();
      const errMsg = promptResult.error?.message || (typeof promptResult.error === 'string' ? promptResult.error : JSON.stringify(promptResult.error));
      throw new Error(errMsg);
    }

    const eventData = await eventDataPromise;
    abortController.abort();

    return {
      success: true,
      sessionId: sid,
      response: eventData.responseText,
      toolCalls: eventData.toolCalls,
      iterations: eventData.iterations,
      duration_ms: Date.now() - startTime,
      cost: eventData.cost,
      tokens: eventData.tokens,
      model: eventData.model || model,
      provider: eventData.provider,
      error: eventData.error,
    };
  }

  _collectSessionEvents(sessionId, sseWrite, signal, client) {
    return new Promise(async (resolve) => {
      const result = {
        responseText: '', toolCalls: [], iterations: 0, cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0 },
        model: null, provider: null, error: null,
      };
      const textParts = {};
      const partTypes = {};
      let settled = false;

      const finish = () => {
        if (settled) return;
        settled = true;
        result.responseText = Object.values(textParts).join('').trim();
        resolve(result);
      };

      const timeout = setTimeout(() => {
        if (!settled) { result.error = 'Timeout (15 minutes)'; finish(); }
      }, 15 * 60 * 1000);

      signal?.addEventListener('abort', () => {
        clearTimeout(timeout);
        if (!settled) finish();
      });

      try {
        // Subscribe to events — filter for our session in the loop
        const { stream } = await client.event.subscribe({ signal });

        for await (const event of stream) {
          if (settled) break;
          if (!event || typeof event.type !== 'string') continue;

          const props = event.properties || {};
          const evtSessionId = props.sessionID || props.info?.sessionID;
          if (evtSessionId && evtSessionId !== sessionId) continue;

          switch (event.type) {
            case 'message.part.delta': {
              const field = props.field;
              const delta = props.delta;
              const partID = props.partID;
              const messageID = props.messageID;
              const pType = partTypes[partID];

              if (field === 'text' && delta && pType === 'text') {
                if (!textParts[partID]) textParts[partID] = '';
                textParts[partID] += delta;
                if (sseWrite) sseWrite({ type: 'text_delta', partId: partID, messageId: messageID, delta, sessionId });
              } else if (field === 'reasoning' && delta) {
                if (sseWrite) sseWrite({ type: 'thinking', partId: partID, messageId: messageID, delta, sessionId });
              }
              break;
            }
            case 'message.updated': {
              const msg = props.info || props;
              if (msg.role === 'assistant') {
                if (msg.modelID) result.model = msg.modelID;
                if (msg.providerID) result.provider = msg.providerID;
                if (msg.cost) result.cost = (result.cost || 0) + Number(msg.cost);
                if (msg.tokens) {
                  result.tokens.input  += msg.tokens.input     || 0;
                  result.tokens.output += msg.tokens.output    || 0;
                  result.tokens.reasoning += msg.tokens.reasoning || 0;
                }
                if (msg.error) {
                  result.error = msg.error?.data?.message || msg.error?.message || JSON.stringify(msg.error);
                  if (sseWrite) sseWrite({ type: 'error', error: result.error, sessionId });
                }
                if (sseWrite) sseWrite({ type: 'message_updated', message: msg, sessionId });
              }
              break;
            }
            case 'message.removed':
              if (sseWrite) sseWrite({ type: 'message_removed', messageId: props.id, sessionId });
              break;
            case 'message.part.updated': {
              const part = props.part || props;
              if (!part) break;
              if (part.id && part.type) partTypes[part.id] = part.type;

              switch (part.type) {
                case 'text': break;
                case 'reasoning': {
                  if (part.reasoning && !props.delta) {
                    if (sseWrite) sseWrite({ type: 'thinking_snapshot', partId: part.id, messageId: part.messageID, content: part.reasoning, sessionId });
                  }
                  break;
                }
                case 'tool': {
                  const toolState = part.state || {};
                  const toolEntry = { id: part.id, callID: part.callID, tool: part.tool, state: toolState, messageId: part.messageID };
                  if (toolState.status === 'running') {
                    if (sseWrite) sseWrite({ type: 'tool_start', partId: part.id, tool: part.tool, callID: part.callID, args: toolState.input, title: toolState.title || part.tool, messageId: part.messageID, sessionId });
                  } else if (toolState.status === 'completed') {
                    result.iterations++;
                    const existing = result.toolCalls.find(t => t.callID === part.callID);
                    if (existing) Object.assign(existing, toolEntry);
                    else result.toolCalls.push(toolEntry);
                    if (sseWrite) sseWrite({ type: 'tool_done', partId: part.id, tool: part.tool, callID: part.callID, args: toolState.input, output: typeof toolState.output === 'string' ? toolState.output.substring(0, 3000) : JSON.stringify(toolState.output || '').substring(0, 3000), title: toolState.title, duration_ms: toolState.time ? (toolState.time.end - toolState.time.start) : null, messageId: part.messageID, sessionId });
                  } else if (toolState.status === 'error') {
                    if (sseWrite) sseWrite({ type: 'tool_error', partId: part.id, tool: part.tool, callID: part.callID, error: toolState.error, messageId: part.messageID, sessionId });
                  }
                  break;
                }
                case 'step-finish':
                  if (sseWrite) sseWrite({ type: 'step_finish', reason: part.finishReason || part.reason, messageId: part.messageID, sessionId });
                  break;
                case 'agent':
                  if (sseWrite) sseWrite({ type: 'agent_switch', name: part.name || part.agent, messageId: part.messageID, sessionId });
                  break;
              }
              break;
            }
            case 'message.part.removed':
              if (sseWrite) sseWrite({ type: 'part_removed', partId: props.id, sessionId });
              break;
            case 'permission.updated': {
              const perm = props;
              if (sseWrite) sseWrite({ type: 'permission', permissionId: perm.id, title: perm.title, permType: perm.type, metadata: perm.metadata, sessionId: perm.sessionID || sessionId });
              try {
                await client.postSessionIdPermissionsPermissionId({
                  path: { id: perm.sessionID || sessionId, permissionID: perm.id },
                  body: { response: 'allow' },
                });
                if (sseWrite) sseWrite({ type: 'permission_approved', permissionId: perm.id, sessionId });
              } catch (e) { console.warn('  [kilo-sdk] Auto-approve permission failed:', e.message); }
              break;
            }
            case 'permission.replied':
              if (sseWrite) sseWrite({ type: 'permission_replied', permissionId: props.permissionID, response: props.response, sessionId: props.sessionID || sessionId });
              break;
            case 'session.status': {
              const status = props.status || props;
              if (sseWrite) sseWrite({ type: 'status', status: status?.type || status, sessionId });
              break;
            }
            case 'session.idle':
              if (sseWrite) sseWrite({ type: 'idle', sessionId });
              clearTimeout(timeout);
              finish();
              break;
            case 'session.updated':
              if (sseWrite) sseWrite({ type: 'session_updated', session: props.info, sessionId: props.info?.id || sessionId });
              break;
            case 'session.created':
              if (sseWrite) sseWrite({ type: 'session_created', session: props.info });
              break;
            case 'session.deleted':
              if (sseWrite) sseWrite({ type: 'session_deleted', sessionId: props.id || props.info?.id });
              break;
            case 'session.error': {
              const errMsg = props.error?.message || JSON.stringify(props.error || props);
              result.error = errMsg;
              if (sseWrite) sseWrite({ type: 'session_error', error: errMsg, sessionId });
              clearTimeout(timeout);
              finish();
              break;
            }
            case 'session.compacted':
              if (sseWrite) sseWrite({ type: 'session_compacted', sessionId });
              break;
            case 'session.turn.open':
              if (sseWrite) sseWrite({ type: 'turn_open', sessionId });
              break;
            case 'session.diff':
              if (sseWrite) sseWrite({ type: 'session_diff', diff: props, sessionId });
              break;
            case 'todo.updated':
              if (sseWrite) sseWrite({ type: 'todo', todos: props.todos || props, sessionId });
              break;
            case 'file.edited':
              if (sseWrite) sseWrite({ type: 'file_edited', path: props.path, sessionId });
              break;
            case 'vcs.branch.updated':
              if (sseWrite) sseWrite({ type: 'vcs_branch', branch: props.branch });
              break;
            case 'server.connected':
              if (sseWrite) sseWrite({ type: 'server_connected' });
              break;
          }
        }
        clearTimeout(timeout);
        if (!settled) finish();
      } catch (e) {
        clearTimeout(timeout);
        if (!settled) {
          if (e.name !== 'AbortError' && !e.message?.includes('abort')) {
            result.error = e.message;
            console.error('  [kilo-sdk] Event stream error:', e.message);
          }
          finish();
        }
      }
    });
  }

  // ── Discovery helpers ────────────────────────────────────────────────────

  _findKiloBin() {
    const candidates = [];
    if (process.env.KILO_BIN) candidates.push(process.env.KILO_BIN);
    const extDir = path.join(os.homedir(), '.antigravity', 'extensions');
    if (fs.existsSync(extDir)) {
      const dirs = fs.readdirSync(extDir)
        .filter(d => d.startsWith('kilocode.kilo-code'))
        .sort().reverse();
      for (const d of dirs) {
        candidates.push(path.join(extDir, d, 'bin', 'kilo.exe'));
        candidates.push(path.join(extDir, d, 'bin', 'kilo'));
      }
    }
    candidates.push('kilo');
    for (const c of candidates) {
      if (!c) continue;
      if (c === 'kilo') return c;
      if (fs.existsSync(c)) return c;
    }
    return 'kilo';
  }

  _findSDKDir() {
    // __dirname is kilo-webhook/engines/ — go up two levels for workspace root
    const candidates = [
      path.resolve(__dirname, '..', '..', '.kilo', 'node_modules', '@kilocode', 'sdk'),
      path.resolve(__dirname, '..', '.kilo', 'node_modules', '@kilocode', 'sdk'), // fallback
      path.join(os.homedir(), '.config', 'kilo', '.kilo', 'node_modules', '@kilocode', 'sdk'),
      path.join(os.homedir(), '.kilo', 'node_modules', '@kilocode', 'sdk'),
      ...(() => {
        const extDir = path.join(os.homedir(), '.antigravity', 'extensions');
        if (!fs.existsSync(extDir)) return [];
        return fs.readdirSync(extDir)
          .filter(d => d.startsWith('kilocode.kilo-code'))
          .sort().reverse()
          .map(d => path.join(extDir, d, 'node_modules', '@kilocode', 'sdk'));
      })(),
    ];
    for (const c of candidates) {
      if (fs.existsSync(path.join(c, 'dist', 'server.js'))) return c;
    }
    throw new Error('Cannot find @kilocode/sdk. Expected at: ' + candidates[0]);
  }

  async _loadSDKModule(name) {
    const p = path.join(this._sdkDir, 'dist', name + '.js');
    if (!fs.existsSync(p)) throw new Error(`SDK module not found: ${p}`);
    return import('file://' + p.replace(/\\/g, '/'));
  }

  // ── Port utilities ──────────────────────────────────────────────────────

  _isPortFree(port) {
    return new Promise(resolve => {
      const s = net.createServer();
      s.once('error', () => resolve(false));
      s.once('listening', () => { s.close(); resolve(true); });
      s.listen(port, '127.0.0.1');
    });
  }

  async _findFreePort(start, end) {
    for (let p = start; p <= end; p++) {
      if (await this._isPortFree(p)) return p;
    }
    throw new Error(`No free port in range ${start}-${end}`);
  }

  // ── Autocomplete ──────────────────────────────────────────────────────────

  /**
   * Free-only fast models available through Kilo gateway.
   * Ordered by preference — benchmark re-orders by measured TTFT on startup.
   */
  _acCandidates = [
    'groq/llama-3.1-8b-instant',         // free tier, extremely fast (ideal for autocomplete)
    'groq/llama-3.3-70b-versatile',      // free tier, fast, more capable
  ];

  /**
   * Benchmark autocomplete models by measuring time-to-first-token (TTFT).
   * Sends a minimal prompt and records how long until the first text delta arrives.
   * Runs in the background — does not block server startup.
   */
  async _benchmarkAcModels() {
    if (this._acBenchmarking || !this._sdkReady || !this._kiloClient) return;
    this._acBenchmarking = true;

    const client = this._kiloClient;
    const results = [];
    const existing = new Map(this._acModels.map(e => [e.modelID, e]));

    for (const modelID of this._acCandidates) {
      let ttft = -1;
      let errCount = 0;
      try {
        const sess = await Promise.race([
          client.session.create({ body: {} }),
          new Promise((_, rj) => setTimeout(() => rj(new Error('timeout')), 6000)),
        ]);
        if (sess.error) { errCount = 1; continue; }

        const sid = sess.data.id;
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), 5000);
        try {
          const { stream } = await client.event.subscribe({ signal: ac.signal });
          const benchStart = Date.now();
          let gotFirst = false;

          const promptBody = {
            parts: [{ type: 'text', text: 'x' }],  // minimal prompt — just enough for a response
            modelID,
          };
          const pr = await client.session.promptAsync({ path: { id: sid }, body: promptBody });
          if (pr.error) { errCount = 1; clearTimeout(t); continue; }

          for await (const event of stream) {
            if (event.type === 'message.part.delta' && (event.properties?.field === 'text') && !gotFirst) {
              ttft = Date.now() - benchStart;
              gotFirst = true;
              // Don't break — let the stream drain naturally
            } else if (event.type === 'session.idle') break;
            else if (event.type === 'session.error') { errCount = 1; break; }
          }
          if (!gotFirst) errCount = 1;
        } catch { errCount = 1; } finally {
          clearTimeout(t);
          client.session.delete({ path: { id: sid } }).catch(() => {});
        }
      } catch { errCount = 1; }

      const ms = ttft > 0 ? ttft : 99999;
      const prev = existing.get(modelID);
      const avgMs = prev ? Math.round(prev.avgMs * 0.6 + ms * 0.4) : ms;
      results.push({ modelID, avgMs, errors: errCount, lastUsed: prev?.lastUsed || 0 });
      console.log(`  [kilo-sdk] AC benchmark: ${modelID} → ${avgMs}ms TTFT${errCount ? ' (failed)' : ''}`);
    }

    // Sort by speed, failures last
    const ok = results.filter(r => !(r.errors || 0));
    const fail = results.filter(r => !!(r.errors || 0));
    ok.sort((a, b) => (a.avgMs || 99999) - (b.avgMs || 99999));
    const sorted = [...ok, ...fail];

    this._acModels = sorted;
    this._acBenchmarked = true;
    this._acBenchmarking = false;
    console.log(`  [kilo-sdk] AC benchmark: ${ok.length} free models, fastest ${sorted[0]?.modelID} @ ${sorted[0]?.avgMs}ms TTFT`);
  }

  /**
   * Next-few-tokens autocomplete with LRU prefix cache.
   *  1. Exact-match cache → return instantly (0ms).
   *  2. Prefix-match cache → return closest cached completion instantly.
   *  3. Cache miss → API call, cache result for future use.
   * Only free models (Groq) are used; cache fills naturally from API responses.
   */
  async autoComplete(text, suffix = '', options = {}) {
    if (!this._sdkReady || !this._kiloClient) return { text: '' };

    const key = text.trim();
    if (!key) return { text: '' };

    // ── Cache: exact match ───────────────────────────────────────────────
    const exact = this._acCache.get(key);
    if (exact && exact.completion) {
      this._touchCacheKey(key);
      return { text: exact.completion, model: exact.model, provider: exact.model.split('/')[0], duration_ms: 0, cached: true };
    }

    // ── Cache: longest prefix match (cached key starts with user input) ──
    let bestKey = null;
    let bestVal = null;
    for (const [ckey, cval] of this._acCache) {
      if (!cval.completion) continue;
      if (ckey.startsWith(key) && ckey.length > (bestKey?.length || 0)) {
        bestKey = ckey;
        bestVal = cval;
      }
    }
    if (bestVal && bestKey && bestKey.length >= 3) {
      this._touchCacheKey(bestKey);
      return { text: bestVal.completion, model: bestVal.model, provider: bestVal.model.split('/')[0], duration_ms: 0, cached: true };
    }

    // ── Cache miss — call API ────────────────────────────────────────────
    const ranked = (this._acModels.length > 0)
      ? this._acModels.filter(m => m.errors === 0).map(m => m.modelID)
      : this._acCandidates;

    if (ranked.length === 0) return { text: '' };

    const client = this._kiloClient;
    const startTime = Date.now();

    const acPrompt = `Continue this code with ONLY the next 3-8 words. Do NOT explain or expand:\n\n${text}`;

    for (const modelID of ranked) {
      try {
        const sess = await Promise.race([
          client.session.create({ body: {} }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000)),
        ]);
        if (sess.error) continue;

        const sid = sess.data.id;
        try {
          const eventPromise = (async () => {
            let responseText = '';
            const ac = new AbortController();
            const t = setTimeout(() => ac.abort(), 6000);
            try {
              const { stream } = await client.event.subscribe({ signal: ac.signal });
              for await (const event of stream) {
                const props = event.properties || {};
                if ((props.sessionID || props.info?.sessionID) && (props.sessionID || props.info?.sessionID) !== sid) continue;
                if (event.type === 'message.part.delta' && props.field === 'text') {
                  responseText += props.delta || '';
                } else if (event.type === 'session.idle') {
                  return responseText.trim();
                } else if (event.type === 'session.error') {
                  return responseText.trim();
                }
              }
            } finally { clearTimeout(t); }
            return responseText.trim();
          })();

          const promptBody = {
            parts: [{ type: 'text', text: acPrompt }],
            modelID,
          };

          const promptResult = await client.session.promptAsync({ path: { id: sid }, body: promptBody });
          if (promptResult.error) continue;

          const completion = (await eventPromise) || '';
          client.session.delete({ path: { id: sid } }).catch(() => {});

          // Update last-used for this model
          const entry = this._acModels.find(m => m.modelID === modelID);
          if (entry) entry.lastUsed = Date.now();

          // ── Cache the result ─────────────────────────────────────────
          if (completion) {
            this._acCache.set(key, { completion, model: modelID, ts: Date.now() });
            this._acCacheOrder.push(key);
            // Evict oldest if over max
            while (this._acCacheOrder.length > this._acCacheMax) {
              const oldest = this._acCacheOrder.shift();
              this._acCache.delete(oldest);
            }
          }

          return {
            text: completion,
            model: modelID,
            provider: modelID.split('/')[0],
            duration_ms: Date.now() - startTime,
          };
        } catch {
          client.session.delete({ path: { id: sid } }).catch(() => {});
        }
      } catch { /* fall through */ }
    }

    return { text: '' };
  }

  /** Bump a cache key to the front of the LRU order. */
  _touchCacheKey(key) {
    this._acCacheOrder = this._acCacheOrder.filter(k => k !== key);
    this._acCacheOrder.push(key);
  }
}

module.exports = KiloCodeSDKEngine;
module.exports.PROVIDER_ENV_MAP = PROVIDER_ENV_MAP;
module.exports.getProviderEnvKey = getProviderEnvKey;
module.exports.normalizeModelId = normalizeModelId;
