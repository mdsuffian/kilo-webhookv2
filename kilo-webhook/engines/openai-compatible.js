/**
 * OpenAI-Compatible Engine — Works with any OpenAI-compatible endpoint.
 *
 * Supports: Ollama, LM Studio, vLLM, LocalAI, Jan, OpenAI, and any server
 * that exposes the `/v1/chat/completions` and `/v1/models` endpoints.
 *
 * Features:
 *   - Streaming chat completions with SSE translation
 *   - Tool calling loop (up to 25 iterations)
 *   - In-memory session storage with idle expiry
 *   - Tool execution via the shared tools module (tools.js)
 *
 * Configure via env vars:
 *   ENGINE_TYPE=ollama|lmstudio|openai-compatible|openai|vllm|localai|jan
 *   OPENAI_BASE_URL=http://localhost:11434/v1    (Ollama default)
 *   OPENAI_API_KEY=ollama                         (optional for local servers)
 *   OPENAI_MODEL=qwen2.5-coder:7b                 (default model)
 *   OPENAI_MAX_TOKENS=8192
 *   OPENAI_TEMPERATURE=0
 */

const BaseEngine = require('./base');
const crypto = require('crypto');

// Lazy-load tools module
let _tools = null;
function getTools() {
  if (!_tools) _tools = require('../tools');
  return _tools;
}

// Lazy-load prompt enhancer for Can-Do Directive injection
let _promptEnhancer = null;
function getPromptEnhancer() {
  if (!_promptEnhancer) _promptEnhancer = require('../prompt-enhancement');
  return _promptEnhancer;
}

// ─── Backend defaults ─────────────────────────────────────────────────────────
const BACKEND_DEFAULTS = {
  ollama:   { baseURL: 'http://localhost:11434/v1', model: 'qwen2.5-coder:7b' },
  lmstudio: { baseURL: 'http://localhost:1234/v1', model: 'qwen2.5-coder-7b-instruct' },
  lm:       { baseURL: 'http://localhost:1234/v1', model: 'qwen2.5-coder-7b-instruct' },
  vllm:     { baseURL: 'http://localhost:8000/v1', model: null },
  localai:  { baseURL: 'http://localhost:8080/v1', model: null },
  jan:      { baseURL: 'http://localhost:1337/v1', model: null },
  openai:   { baseURL: 'https://api.openai.com/v1', model: 'gpt-4o' },
};

// ─── Tool definitions (OpenAI function-calling format) ────────────────────────
const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file from the workspace. Returns contents with line numbers.',
      parameters: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: 'Path relative to workspace root' },
          offset:   { type: 'integer', description: 'Line number to start from (1-indexed)' },
          limit:    { type: 'integer', description: 'Max lines to return (default 500)' },
        },
        required: ['filePath'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file. Use for new files only.',
      parameters: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: 'Path relative to workspace root' },
          content:  { type: 'string', description: 'File contents' },
        },
        required: ['filePath', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace oldString with newString in a file. Exact match required.',
      parameters: {
        type: 'object',
        properties: {
          filePath: { type: 'string' },
          oldString: { type: 'string' },
          newString: { type: 'string' },
          replaceAll: { type: 'boolean' },
        },
        required: ['filePath', 'oldString', 'newString'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'List directory contents. Use "." for workspace root.',
      parameters: {
        type: 'object',
        properties: {
          dirPath: { type: 'string' },
        },
        required: ['dirPath'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'glob',
      description: 'Find files by glob pattern. Supports ** for recursive search.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string' },
          searchPath: { type: 'string' },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep',
      description: 'Search file contents with regex. Returns file:line matches.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string' },
          searchPath: { type: 'string' },
          include: { type: 'string', description: 'File pattern filter (e.g. "*.js")' },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'bash',
      description: 'Execute a shell command. Use for git, npm, node, python, tests, build commands.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          workdir: { type: 'string' },
          description: { type: 'string' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'webfetch',
      description: 'Fetch content from a URL. Use for documentation, API docs, or error investigation.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
        },
        required: ['url'],
      },
    },
  },
];

// ─── System prompt (agentic instruction) ──────────────────────────────────────
const SYSTEM_PROMPT = () => {
  const base = `You are a capable AI assistant with access to the user's workspace.
You can read, write, and edit files, search code with glob/grep, run shell commands, and fetch web content.
Adapt to whatever task the user presents — you are not restricted to any single domain.

Guidelines:
- Use the tools provided to accomplish the user's request.
- When editing code, always consider the surrounding context.
- Use read_file first to understand existing code before editing.
- Use edit_file for changes to existing files; use write_file for new files.
- For shell commands, use bash with an appropriate workdir.
- Be precise and efficient — do one thing at a time.
- Report your findings clearly and concisely.`;

  // Append Can-Do Directive dynamically (checks CAN_DO_LEVEL env var)
  const directive = getPromptEnhancer().getSystemDirective();
  return directive ? base + '\n' + directive : base;
};

// ─── Session monitor helpers ──────────────────────────────────────────────────
function formatUptimeOA(ms) {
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

class OpenAICompatibleEngine extends BaseEngine {
  static get engineName() { return 'OpenAI-Compatible'; }
  static get engineType() { return 'openai-compatible'; }

  constructor(config = {}, engineType = 'openai-compatible') {
    super();
    this._engineType = engineType;
    this._workspace  = config.workspace || process.cwd();

    // Resolve backend defaults from engine type
    const backend = BACKEND_DEFAULTS[engineType] || {};
    this._baseURL      = config.baseURL || process.env.OPENAI_BASE_URL || backend.baseURL || 'http://localhost:11434/v1';
    this._apiKey       = config.apiKey || process.env.OPENAI_API_KEY || 'ollama';
    this._model        = config.model || process.env.OPENAI_MODEL || backend.model || 'qwen2.5-coder:7b';
    this._maxTokens    = parseInt(process.env.OPENAI_MAX_TOKENS || '8192', 10);
    this._temperature  = parseFloat(process.env.OPENAI_TEMPERATURE || '0');
    this._maxIterations = 25; // max tool-calling loop iterations

    // Sessions: Map<sessionId, { id, title, messages, createdAt }>
    this._sessions = new Map();
    this._sessionCounter = 0;

    // Active abort controllers for running prompts
    this._abortControllers = new Map();

    this._ready = false;
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  async init(config = {}) {
    if (config) {
      this._workspace = config.workspace || this._workspace;
      this._model     = config.model || this._model;
      if (config.baseURL) this._baseURL = config.baseURL;
      if (config.apiKey) this._apiKey = config.apiKey;
    }

    // Configure tools workspace
    try {
      getTools().setWorkspace(this._workspace);
    } catch {}

    // Verify connectivity
    try {
      await this._fetchModels();
      this._ready = true;
      console.log(`  [openai] Connected to ${this._baseURL}`);
    } catch (e) {
      // Non-fatal — server may not expose /v1/models
      this._ready = true;
      console.warn(`  [openai] Could not verify models endpoint (${e.message}). Chat should still work.`);
    }
    return true;
  }

  async shutdown() {
    this._ready = false;
    for (const [, ctrl] of this._abortControllers) {
      try { ctrl.abort(); } catch {}
    }
    this._abortControllers.clear();
  }

  get isReady() { return this._ready; }

  // ── Config ───────────────────────────────────────────────────────────────

  async getConfig() {
    return {
      engineType: this._engineType,
      baseURL: this._baseURL,
      model: this._model,
      maxTokens: this._maxTokens,
      temperature: this._temperature,
      workspace: this._workspace,
      sessionCount: this._sessions.size,
    };
  }

  async setConfig(updates) {
    if (updates.workspace) {
      this._workspace = updates.workspace;
      try { getTools().setWorkspace(this._workspace); } catch {}
    }
    if (updates.model)           this._model = updates.model;
    if (updates.baseURL)         this._baseURL = updates.baseURL;
    if (updates.apiKey)          this._apiKey = updates.apiKey;
    if (updates.maxTokens)       this._maxTokens = parseInt(updates.maxTokens, 10);
    if (updates.temperature !== undefined) this._temperature = parseFloat(updates.temperature);
  }

  // ── Discovery ─────────────────────────────────────────────────────────────

  async getProviders() {
    try {
      const models = await this._fetchModels();
      return [{
        id: this._engineType,
        name: this._engineType.toUpperCase(),
        source: this._engineType,
        enabled: true,
        env: [],
        models: models.map(m => ({
          id: m.id || m,
          name: m.id || (typeof m === 'string' ? m : 'unknown'),
        })),
      }];
    } catch {
      return [{
        id: this._engineType,
        name: this._engineType.toUpperCase(),
        source: this._engineType,
        enabled: true,
        env: [],
        models: String(this._model).split(',').map(m => ({ id: m.trim(), name: m.trim() })),
      }];
    }
  }

  async getAgents() {
    // OpenAI-compatible engines use a single agent
    return [{ id: 'default', name: 'default', description: 'Default agent', mode: 'primary' }];
  }

  async getVCS() {
    // Basic git info from the workspace
    try {
      const { execSync } = require('child_process');
      const branch = execSync('git rev-parse --abbrev-ref HEAD', { cwd: this._workspace, timeout: 5000 }).toString().trim();
      const commit = execSync('git rev-parse --short HEAD', { cwd: this._workspace, timeout: 5000 }).toString().trim();
      return { branch, commit };
    } catch {
      return { branch: 'unknown', commit: 'unknown' };
    }
  }

  // ── Session CRUD ─────────────────────────────────────────────────────────

  async listSessions() {
    return Array.from(this._sessions.values()).map(s => ({
      id: s.id, title: s.title, createdAt: s.createdAt,
      messageCount: s.messages.length,
    }));
  }

  async createSession(options = {}) {
    const id = `session-${Date.now()}-${++this._sessionCounter}`;
    const session = {
      id,
      title: options.title || 'New session',
      createdAt: new Date().toISOString(),
      messages: [
        { role: 'system', content: SYSTEM_PROMPT() },
      ],
    };
    this._sessions.set(id, session);
    return { id, title: session.title, createdAt: session.createdAt };
  }

  async getSession(id) {
    const s = this._sessions.get(id);
    if (!s) throw new Error('Session not found');
    return { id: s.id, title: s.title, createdAt: s.createdAt, messageCount: s.messages.length };
  }

  async updateSession(id, updates) {
    const s = this._sessions.get(id);
    if (!s) throw new Error('Session not found');
    if (updates.title) s.title = updates.title;
    return { id: s.id, title: s.title, createdAt: s.createdAt };
  }

  async deleteSession(id) {
    this._abortControllers.get(id)?.abort();
    this._abortControllers.delete(id);
    this._sessions.delete(id);
  }

  async abortSession(id) {
    const ctrl = this._abortControllers.get(id);
    if (ctrl) {
      ctrl.abort();
      this._abortControllers.delete(id);
    }
  }

  async revertSession(id, messageId) {
    const s = this._sessions.get(id);
    if (!s) throw new Error('Session not found');
    const idx = s.messages.findIndex(m => m._id === messageId);
    if (idx === -1) throw new Error('Message not found');
    s.messages = s.messages.slice(0, idx + 1);
  }

  async unrevertSession(id) {
    // Not supported with in-memory sessions — no-op
  }

  async forkSession(id, messageId) {
    const s = this._sessions.get(id);
    if (!s) throw new Error('Session not found');
    const idx = s.messages.findIndex(m => m._id === messageId);
    if (idx === -1) throw new Error('Message not found');
    const newId = `session-${Date.now()}-${++this._sessionCounter}`;
    const newS = {
      id: newId,
      title: s.title + ' (fork)',
      createdAt: new Date().toISOString(),
      messages: s.messages.slice(0, idx + 1),
    };
    this._sessions.set(newId, newS);
    return { id: newId, title: newS.title };
  }

  async getSessionDiff(id) {
    return { diff: '', message: 'Diff not supported by this engine' };
  }

  async getSessionTodos(id) {
    return [];
  }

  async getSessionMessages(id) {
    const s = this._sessions.get(id);
    if (!s) throw new Error('Session not found');
    return s.messages.filter(m => m.role !== 'system').map((m, i) => ({
      id: m._id || `${id}-msg-${i}`,
      role: m.role,
      content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
      toolCalls: m.tool_calls?.map(tc => ({
        id: tc.id,
        name: tc.function?.name,
        arguments: tc.function?.arguments,
      })),
    }));
  }

  async getSessionMessage(sessionId, messageId) {
    const s = this._sessions.get(sessionId);
    if (!s) throw new Error('Session not found');
    const m = s.messages.find(msg => msg._id === messageId);
    if (!m) throw new Error('Message not found');
    return {
      id: m._id,
      role: m.role,
      content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
    };
  }

  async respondToPermission(sessionId, permId, response) {
    // No permission system in OpenAI-compatible engine
  }

  // ── Session Monitoring & Batch Ops ───────────────────────────────────────

  async getSessionMonitor(options = {}) {
    const sessions = [];
    const now = Date.now();
    const includeArchived = options.includeArchived === true;
    const RUNNING_THRESHOLD = 2 * 60 * 1000;
    const IDLE_THRESHOLD = 30 * 60 * 1000;
    let running = 0, idle = 0, archived = 0;

    for (const [, s] of this._sessions) {
      const createdAt = s.createdAt ? new Date(s.createdAt).getTime() : null;
      const uptimeMs = createdAt ? (now - createdAt) : null;
      const isRunning = this._abortControllers.has(s.id);

      // Classification
      let status;
      if (isRunning) {
        status = 'running';
      } else if (uptimeMs !== null && uptimeMs < IDLE_THRESHOLD) {
        status = 'idle';
      } else {
        status = 'archived';
      }

      if (status === 'running') running++;
      else if (status === 'idle') idle++;
      else archived++;

      const msgCount = s.messages ? s.messages.filter(m => m.role !== 'system').length : 0;

      sessions.push({
        id: s.id,
        title: s.title || 'Untitled',
        slug: s.id,
        status,
        createdAt: s.createdAt || null,
        updatedAt: s.createdAt || null,
        uptimeMs,
        uptime: uptimeMs ? formatUptimeOA(uptimeMs) : '—',
        idleSec: null,
        messageCount: msgCount,
        agent: '—',
        model: this._model,
        tokens: null,
        cost: null,
        parentID: null,
      });
    }

    sessions.sort((a, b) => {
      const order = { running: 0, idle: 1, archived: 2 };
      if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
      return (b.createdAt ? new Date(b.createdAt).getTime() : 0) -
             (a.createdAt ? new Date(a.createdAt).getTime() : 0);
    });

    const activeSessions = includeArchived
      ? sessions
      : sessions.filter(s => s.status !== 'archived');

    return {
      summary: {
        total: this._sessions.size,
        active: running + idle,
        running,
        idle,
        archived,
        totalTokens: 0,
        totalCost: 0,
        includeArchived,
      },
      sessions: activeSessions,
    };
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
    const startTime = Date.now();
    let sid = sessionId;
    let isNewSession = false;

    // Resolve effective model: per-request override → configured default
    // Strip provider prefix (e.g. "ollama/qwen2.5-coder:7b" → "qwen2.5-coder:7b")
    let effectiveModel = options.model || this._model;
    if (effectiveModel && effectiveModel.includes('/')) {
      effectiveModel = effectiveModel.split('/').slice(1).join('/');
    }

    // Create session if needed
    if (!sid) {
      const s = await this.createSession(options);
      sid = s.id;
      isNewSession = true;
    }

    const session = this._sessions.get(sid);
    if (!session) throw new Error(`Session ${sid} not found`);

    if (sseWrite) {
      if (isNewSession) sseWrite({ type: 'session', sessionId: sid });
      sseWrite({ type: 'server_connected' });
    }

    // Build user message
    const userMsg = { role: 'user', content: promptText };
    session.messages.push(userMsg);

    // Abort controller for this run
    const abortController = new AbortController();
    this._abortControllers.set(sid, abortController);

    const result = {
      success: true,
      sessionId: sid,
      response: '',
      toolCalls: [],
      iterations: 0,
      duration_ms: 0,
      cost: 0,
      tokens: { input: 0, output: 0 },
      model: effectiveModel,
      provider: this._engineType,
      error: null,
    };

    try {
      const MAX_ITER = this._maxIterations;
      let fullText = '';

      for (let iter = 0; iter < MAX_ITER; iter++) {
        if (abortController.signal.aborted) break;

        if (sseWrite && iter > 0) {
          sseWrite({ type: 'step_finish', reason: 'tool_calls', sessionId: sid });
        }

        const responseText = await this._streamChatCompletion(
          session.messages, sseWrite, abortController.signal, sid, effectiveModel
        );

        if (responseText.error) {
          result.error = responseText.error;
          fullText += '\n' + responseText.error;
          break;
        }

        fullText += responseText.text;
        result.tokens.input  += responseText.usage?.prompt_tokens     || 0;
        result.tokens.output += responseText.usage?.completion_tokens || 0;
        result.model = responseText.model || effectiveModel;

        // Check for tool calls
        if (responseText.toolCalls && responseText.toolCalls.length > 0) {
          const assistantMsg = { role: 'assistant', content: responseText.text || null };
          if (responseText.toolCalls.length > 0) {
            assistantMsg.tool_calls = responseText.toolCalls.map(tc => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: tc.arguments },
            }));
          }
          session.messages.push(assistantMsg);

          // Execute each tool call
          for (const tc of responseText.toolCalls) {
            let args = {};
            try { args = JSON.parse(tc.arguments || '{}'); } catch {}

            if (sseWrite) {
              sseWrite({
                type: 'tool_start',
                tool: tc.name,
                callID: tc.id,
                args,
                title: tc.name,
                sessionId: sid,
              });
            }

            let toolResult = '';
            try {
              const tools = getTools();
              toolResult = await tools.executeTool(tc.name, args);
            } catch (e) {
              toolResult = JSON.stringify({ error: e.message });
              if (sseWrite) {
                sseWrite({ type: 'tool_error', tool: tc.name, callID: tc.id, error: e.message, sessionId: sid });
              }
            }

            if (sseWrite) {
              sseWrite({
                type: 'tool_done',
                tool: tc.name,
                callID: tc.id,
                args,
                output: String(toolResult).substring(0, 3000),
                title: tc.name,
                sessionId: sid,
              });
            }

            result.iterations++;
            result.toolCalls.push({
              tool: tc.name,
              callID: tc.id,
              args,
              output: String(toolResult).substring(0, 3000),
            });

            // Add tool result message
            session.messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: String(toolResult).substring(0, 8000),
            });
          }
          // Continue loop — LLM may have more work to do
          continue;
        }

        // No tool calls → final response
        result.response = fullText.trim();
        break;
      }

    } catch (e) {
      if (e.name === 'AbortError') {
        result.error = 'Aborted';
      } else {
        result.error = e.message;
        console.error('  [openai] Prompt error:', e.message);
      }
    } finally {
      this._abortControllers.delete(sid);
    }

    result.duration_ms = Date.now() - startTime;
    if (sseWrite) sseWrite({ type: 'idle', sessionId: sid });

    return result;
  }

  async * getEventStream() {
    // OpenAI-compatible engine doesn't have a global event stream.
    // Per-session events are emitted via the sseWrite callback during runPrompt.
    yield { type: 'server_connected', engineType: this._engineType };
  }

  // ── Internal helpers ────────────────────────────────────────────────────

  /**
   * Stream a chat completion from the OpenAI-compatible endpoint.
   * Parses the SSE stream, accumulating text and tool calls.
   * Returns { text, toolCalls, usage, model } — or { error } on failure.
   */
  async _streamChatCompletion(messages, sseWrite, signal, sessionId, modelOverride = null) {
    // Prepare messages for API (strip internal fields, convert tool role)
    const apiMessages = messages.map(m => {
      const { _id, ...rest } = m;
      return rest;
    });

    const body = {
      model: modelOverride || this._model,
      messages: apiMessages,
      max_tokens: this._maxTokens,
      temperature: this._temperature,
      stream: true,
      tools: TOOL_DEFS,
      tool_choice: 'auto',
    };

    const url = this._baseURL.replace(/\/+$/, '') + '/chat/completions';
    const headers = {
      'Content-Type': 'application/json',
      ...(this._apiKey ? { Authorization: `Bearer ${this._apiKey}` } : {}),
    };

    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      return { error: `Request failed: ${e.message}`, text: '' };
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      let errMsg = `HTTP ${response.status}: ${response.statusText}`;
      try {
        const j = JSON.parse(errText);
        errMsg = j.error?.message || j.message || errMsg;
      } catch {}
      return { error: errMsg, text: '' };
    }

    // Parse SSE stream
    const textParts = [];
    const toolCallAcc = {};  // index → { id, name, arguments }
    const textPartId = `text-${crypto.randomBytes(4).toString('hex')}`;
    let usage = { prompt_tokens: 0, completion_tokens: 0 };
    let model = modelOverride || this._model;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (signal?.aborted) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || ''; // keep incomplete line in buffer

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data:')) continue;
          const data = trimmed.slice(5).trim();
          if (data === '[DONE]') continue;

          let chunk;
          try { chunk = JSON.parse(data); } catch { continue; }

          const choice = chunk.choices?.[0];
          if (!choice) continue;

          const delta = choice.delta || {};

          // Usage / model (may appear in any chunk, typically last)
          if (chunk.usage) usage = chunk.usage;
          if (chunk.model) model = chunk.model;

          // Text content — emit consistent partId for the UI
          if (delta.content) {
            textParts.push(delta.content);
            if (sseWrite) {
              sseWrite({
                type: 'text_delta',
                partId: textPartId,
                delta: delta.content,
                sessionId,
              });
            }
          }

          // Reasoning content (DeepSeek R1, Qwen with thinking, etc.)
          if (delta.reasoning_content || delta.reasoning) {
            const reasoning = delta.reasoning_content || delta.reasoning;
            if (sseWrite) {
              sseWrite({ type: 'thinking', delta: reasoning, sessionId });
            }
          }

          // Tool calls — accumulate across streaming chunks
          if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index;
              if (!toolCallAcc[idx]) {
                toolCallAcc[idx] = { id: tc.id || '', name: '', arguments: '' };
              }
              if (tc.id) toolCallAcc[idx].id = tc.id;
              // Ollama may return function: null initially — guard against it
              if (tc.function) {
                if (tc.function.name) toolCallAcc[idx].name += tc.function.name;
                if (tc.function.arguments) toolCallAcc[idx].arguments += tc.function.arguments;
              }
              // Some servers put name/args at the top level of the tool_call delta
              if (tc.name && !toolCallAcc[idx].name) toolCallAcc[idx].name = tc.name;
              if (tc.arguments && !toolCallAcc[idx].arguments) toolCallAcc[idx].arguments = tc.arguments;
            }
          }
        }
      }
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('  [openai] Stream read error:', e.message);
      }
    }

    // Build result
    const text = textParts.join('');
    const toolCalls = Object.values(toolCallAcc)
      .filter(tc => tc.name)
      .map(tc => ({
        id: tc.id || crypto.randomBytes(8).toString('hex'),
        name: tc.name,
        arguments: tc.arguments || '{}',
      }));

    return { text, toolCalls, usage, model };
  }

  // ── Autocomplete ──────────────────────────────────────────────────────────

  async autoComplete(text, suffix = '', options = {}) {
    if (!this._ready) return { text: '' };
    const startTime = Date.now();

    try {
      const ac = new AbortController();
      const timeout = setTimeout(() => ac.abort(), 6000);

      const body = {
        model: this._model,
        messages: [
          { role: 'system', content: 'You are a code completion engine. Only output the completion, no explanation, no markdown fences. Continue exactly from where the input ends.' },
          { role: 'user', content: text },
        ],
        max_tokens: Math.min(options.maxTokens || 256, 512),
        temperature: 0,
        stream: false,
      };

      const url = this._baseURL.replace(/\/+$/, '') + '/chat/completions';
      const headers = {
        'Content-Type': 'application/json',
        ...(this._apiKey ? { Authorization: `Bearer ${this._apiKey}` } : {}),
      };

      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: ac.signal,
      });

      clearTimeout(timeout);

      if (!res.ok) return { text: '' };

      const data = await res.json();
      const completion = data.choices?.[0]?.message?.content || '';

      return {
        text: completion.trim(),
        model: data.model || this._model,
        provider: this._engineType,
        duration_ms: Date.now() - startTime,
      };
    } catch {
      return { text: '' };
    }
  }

  async _fetchModels() {
    const url = this._baseURL.replace(/\/+$/, '') + '/models';
    const headers = this._apiKey ? { Authorization: `Bearer ${this._apiKey}` } : {};
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    // Normalize response: some servers return { data: [...] }, others { object: 'list', data: [...] }
    return (data.data || data.models || []).map(m => {
      if (typeof m === 'string') return { id: m };
      return { id: m.id || m.name };
    });
  }
}

module.exports = OpenAICompatibleEngine;
