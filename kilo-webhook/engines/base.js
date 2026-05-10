/**
 * Engine Interface — Abstract base for all LLM backends.
 *
 * Every engine implementation must satisfy this contract. The webhook server
 * (server.js) only calls methods defined here — never reaches into engine
 * internals.  To add a new engine, implement this interface and register it
 * in registry.js.
 *
 * Methods are categorised by concern:
 *   Lifecycle  – init / shutdown / isReady
 *   Config     – getConfig / setConfig
 *   Discovery  – getProviders / getAgents / getVCS
 *   Session    – CRUD + abort / revert / fork / diff / todos
 *   Prompt     – runPrompt (the core loop) + getEventStream
 *
 * All methods returning data should return plain objects/arrays (no SDK refs).
 */

class BaseEngine {
  /**
   * Human-readable name shown in health checks and logs.
   * @returns {string}
   */
  static get engineName() { return 'base'; }

  /**
   * Engine type identifier used in config (ENGINE_TYPE env var).
   * @returns {string}
   */
  static get engineType() { return 'base'; }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /**
   * Initialise the engine. Called once on startup (or restart via /api/config).
   * @param {object} config  - Merged server config (workspace, model, agent, env)
   * @returns {Promise<boolean>}  true on success
   */
  async init(config = {}) { return true; }

  /**
   * Gracefully shut down the engine and release resources.
   * @returns {Promise<void>}
   */
  async shutdown() {}

  /**
   * Whether the engine is currently operational.
   * @returns {boolean}
   */
  get isReady() { return false; }

  // ── Config ─────────────────────────────────────────────────────────────────

  /**
   * Return the engine's current effective configuration.
   * @returns {Promise<object>}
   */
  async getConfig() { return {}; }

  /**
   * Update runtime configuration (model, agent, workspace, api keys, …).
   * @param {object} updates
   * @param {boolean} restart  - if true, fully restart the engine
   * @returns {Promise<void>}
   */
  async setConfig(updates, restart = false) {}

  // ── Discovery ──────────────────────────────────────────────────────────────

  /**
   * List all available providers with their models.
   * @returns {Promise<Array<{id, name, source, enabled, env, models}>>}
   */
  async getProviders() { return []; }

  /**
   * List available agents (if the engine supports multi-agent routing).
   * @returns {Promise<Array<{id, name, description, mode, color}>>}
   */
  async getAgents() { return []; }

  /**
   * Get VCS / git information for the workspace.
   * @returns {Promise<object>}
   */
  async getVCS() { return {}; }

  // ── Session CRUD ───────────────────────────────────────────────────────────

  /** List all sessions. @returns {Promise<Array>} */
  async listSessions() { return []; }

  /** Create a new session. @returns {Promise<{id, title, ...}>} */
  async createSession(options = {}) { return {}; }

  /** Get session metadata. @returns {Promise<object>} */
  async getSession(id) { return {}; }

  /** Update session (e.g. title). @returns {Promise<object>} */
  async updateSession(id, updates) { return {}; }

  /** Delete a session. @returns {Promise<void>} */
  async deleteSession(id) {}

  /** Abort a running session. @returns {Promise<void>} */
  async abortSession(id) {}

  /**
   * Get detailed monitoring info for all sessions.
   * @param {object} options - { includeArchived: boolean }
   * @returns {Promise<{summary: object, sessions: Array}>}
   */
  async getSessionMonitor(options = {}) {
    return { summary: { total: 0, running: 0, idle: 0, archived: 0 }, sessions: [] };
  }

  /**
   * Abort multiple sessions in batch.
   * @param {string[]} ids - Session IDs to abort
   * @returns {Promise<{aborted: number, failures: Array}>}
   */
  async batchAbortSessions(ids = []) {
    return { aborted: 0, failures: [] };
  }

  /**
   * Delete multiple sessions in batch.
   * @param {string[]} ids - Session IDs to delete
   * @returns {Promise<{deleted: number, failures: Array}>}
   */
  async batchDeleteSessions(ids = []) {
    return { deleted: 0, failures: [] };
  }

  /** Revert session to a specific message. @returns {Promise<void>} */
  async revertSession(id, messageId) {}

  /** Restore reverted messages. @returns {Promise<void>} */
  async unrevertSession(id) {}

  /** Fork a session at a message. @returns {Promise<object>} */
  async forkSession(id, messageId) { return {}; }

  /** Get file diff for a session. @returns {Promise<object>} */
  async getSessionDiff(id) { return {}; }

  /** Get todo list for a session. @returns {Promise<Array>} */
  async getSessionTodos(id) { return []; }

  /** Get messages for a session. @returns {Promise<Array>} */
  async getSessionMessages(id) { return []; }

  /**
   * Get a single message from a session.
   * @returns {Promise<object>}
   */
  async getSessionMessage(sessionId, messageId) { return {}; }

  /**
   * Respond to a permission request.
   * @returns {Promise<void>}
   */
  async respondToPermission(sessionId, permId, response) {}

  // ── Prompt ─────────────────────────────────────────────────────────────────

  /**
   * Send a prompt and collect the response (streaming or batch).
   *
   * @param {string}   sessionId  - existing session id (or null to create new)
   * @param {string}   promptText - user's prompt
   * @param {object}   options    - { agent, model, messageId, workspace? }
   *   The `workspace` option, if set, overrides the engine's default workspace
   *   directory for this single prompt execution.
   * @param {function} sseWrite   - (event) => void  SSE emit callback (null = batch)
   * @returns {Promise<{ success, sessionId, response, toolCalls,
   *                     iterations, duration_ms, cost, tokens, model, provider, error }>}
   */
  async runPrompt(sessionId, promptText, options = {}, sseWrite = null) {
    return { success: false, error: 'Not implemented' };
  }

  /**
   * Subscribe to the global event stream.
   * @param {object} options  - { signal: AbortSignal }
   * @returns {AsyncGenerator<object>}
   */
  async * getEventStream(options = {}) {
    // no-op – override in engines that support global event streams
  }

  // ── Autocomplete ────────────────────────────────────────────────────────────

  /**
   * Lightweight autocomplete — runs in the background while the user types.
   * Uses a fast model, no session overhead, no tool execution.
   *
   * @param {string}   text     - current text in the input, up to cursor
   * @param {string}   suffix   - text after the cursor (for fill-in-middle)
   * @param {object}   options  - { filePath, language, maxTokens }
   * @returns {Promise<{ text: string, model: string, provider: string, duration_ms: number }>}
   */
  async autoComplete(text, suffix = '', options = {}) {
    return { text: '' };
  }
}

module.exports = BaseEngine;
