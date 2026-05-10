#!/usr/bin/env node

/**
 * Kilo Webhook — Full-featured agentic REST API + Web UI
 * Multi-engine support: Kilo Code SDK, Ollama, LM Studio, OpenAI-compatible.
 *
 * Configure via ENGINE_TYPE env var:
 *   ENGINE_TYPE=kilocode-sdk    → Kilo Code SDK (default)
 *   ENGINE_TYPE=ollama          → Ollama (http://localhost:11434/v1)
 *   ENGINE_TYPE=lmstudio        → LM Studio (http://localhost:1234/v1)
 *   ENGINE_TYPE=openai-compatible → Generic OpenAI-compatible endpoint
 *   ENGINE_TYPE=openai          → Direct OpenAI API
 *   ENGINE_TYPE=vllm            → vLLM server
 *   ENGINE_TYPE=localai         → LocalAI
 *   ENGINE_TYPE=jan             → Jan
 *
 * Endpoints:
 *   POST /api/prompt              — Send prompt, stream SSE events back (or JSON when done)
 *   POST /api/prompt/async        — Fire-and-forget; returns sessionId immediately
 *   GET  /api/session             — List all sessions
 *   POST /api/session             — Create a new session
 *   GET  /api/session/:id         — Get session info
 *   PATCH /api/session/:id        — Update session (title etc)
 *   DELETE /api/session/:id       — Delete a session
 *   GET  /api/session/:id/messages   — Get all messages
 *   GET  /api/session/:id/message/:msgId — Get one message
 *   POST /api/session/:id/abort   — Abort a running session
 *   POST /api/session/:id/revert  — Revert to a message
 *   POST /api/session/:id/unrevert — Restore reverted messages
 *   POST /api/session/:id/fork    — Fork session at a message
 *   GET  /api/session/:id/diff    — Get session diff
 *   GET  /api/todo/:sessionId     — Get session todo list
 *   POST /api/session/:id/permission/:permId — Respond to a permission request
 *   GET  /api/session/monitor      — Session monitoring: stats + per-session details
 *   POST /api/session/batch/abort  — Abort multiple sessions (or all running if no ids)
 *   POST /api/session/batch/delete — Delete multiple sessions
 *   DELETE /api/session/batch/all  — Delete all sessions (requires ?confirm=yes)
 *   GET  /api/events              — Global SSE stream (all events)
 *   GET  /api/health              — Health/status
 *   GET  /api/config              — Current effective config
 *   POST /api/config              — Update runtime config (agent, model, workspace)
 *   GET  /api/providers           — Full provider list with models
 *   GET  /api/agents              — Available agents
 *   GET  /api/vcs                 — VCS info for workspace
 *   GET  /                        — Web UI
 *   ── Scheduler ──
 *   POST /api/scheduler/tasks        — Create scheduled task
 *   GET  /api/scheduler/tasks        — List tasks
 *   GET  /api/scheduler/tasks/:id    — Get task
 *   PATCH /api/scheduler/tasks/:id   — Update task
 *   DELETE /api/scheduler/tasks/:id  — Delete task
 *   POST /api/scheduler/tasks/:id/trigger — Manual trigger
 *   POST /api/scheduler/tasks/:id/enable  — Enable task
 *   POST /api/scheduler/tasks/:id/disable — Disable task
 *   GET  /api/scheduler/history      — Execution history
 *   GET  /api/scheduler/history/:taskId — History per task
 *   POST /api/scheduler/hook/:token   — Webhook trigger
 *   GET  /api/scheduler/status       — Scheduler status
 */

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const os = require('os');

const { createEngine } = require('./engines/registry');
const { TaskScheduler } = require('./scheduler/index');
const PromptEnhancer = require('./prompt-enhancement');
const SkillManager = require('./skill-manager');

const PORT = parseInt(process.env.PORT, 10) || 3000;

// ─── Config helpers ──────────────────────────────────────────────────────────

function loadProjectConfig() {
  const candidates = [
    path.join(__dirname, '..', 'kilo.json'),
    path.join(__dirname, '..', '.kilo', 'config.json'),
  ];
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    try { return JSON.parse(fs.readFileSync(p, 'utf-8')); } catch {}
  }
  return {};
}

function loadGlobalConfig() {
  const candidates = [
    path.join(os.homedir(), '.config', 'kilo', 'kilo.jsonc'),
    path.join(os.homedir(), '.config', 'kilo', 'kilo.json'),
    path.join(os.homedir(), '.config', 'kilo', 'config.json'),
  ];
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    try {
      const raw = fs.readFileSync(p, 'utf-8');
      const stripped = raw.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      return JSON.parse(stripped);
    } catch {}
  }
  return {};
}

// Runtime config — overridable via POST /api/config
let runtimeConfig = {
  agent: process.env.KILO_AGENT || null,
  model: process.env.KILO_MODEL || null,
  workspace: process.env.WORKSPACE_DIR || path.resolve(__dirname, '..'),
};

// ─── SSE helpers ─────────────────────────────────────────────────────────────

function setupSSE(res) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  return data => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };
}

function sseEnd(res) {
  if (!res.writableEnded) res.end();
}

// ─── Engine instance ─────────────────────────────────────────────────────────

/** @type {import('./engines/base')} */
let engine = null;
let engineError = null;

// ─── Scheduler instance ────────────────────────────────────────────────────────
let scheduler = null;

async function initEngine(forceRestart = false) {
  if (engine && !forceRestart) return true;

  if (engine) {
    try { await engine.shutdown(); } catch {}
    engine = null;
    engineError = null;
    await new Promise(r => setTimeout(r, 1500));
  }

  try {
    const engineType = process.env.ENGINE_TYPE || 'kilocode-sdk';
    const globalCfg = loadGlobalConfig();
    const projectCfg = loadProjectConfig();

    // Build merged config for the engine
    const mergedConfig = {
      ...globalCfg,
      ...projectCfg,
      workspace: runtimeConfig.workspace,
      model: runtimeConfig.model,
      agent: runtimeConfig.agent,
    };

    // Kilo SDK-specific: pass the full merged config for its internal config
    if (engineType === 'kilocode-sdk' || engineType === 'kilocode') {
      mergedConfig.mergedConfig = buildKiloMergedConfig();
    }

    engine = await createEngine(mergedConfig);
    const ok = await engine.init(mergedConfig);
    if (!ok) {
      engineError = 'Engine init returned false';
    }
    console.log(`  Engine: ${engine.constructor.engineName} ${ok ? '✓' : '✗'}`);
    return ok;
  } catch (e) {
    engineError = e.message;
    console.error(`  Engine init failed: ${e.message}`);
    return false;
  }
}

function buildKiloMergedConfig() {
  const project = loadProjectConfig();
  const global_ = loadGlobalConfig();

  const agentMerge = { ...(global_.agent || {}), ...(project.agent || {}) };

  const permissionsAllow = {
    read: 'allow', edit: 'allow', bash: 'allow', glob: 'allow',
    grep: 'allow', skill: 'allow', task: 'allow', webfetch: 'allow',
    external_directory: 'allow', write: 'allow', list: 'allow', lsp: 'allow',
  };

  const merged = {
    ...global_,
    ...project,
    agent: agentMerge,
    permission: permissionsAllow,
  };

  const effectiveModel = runtimeConfig.model;
  if (effectiveModel) merged.model = normalizeModelId(effectiveModel);
  if (runtimeConfig.agent) merged.default_agent = runtimeConfig.agent;
  if (merged.model) merged.model = normalizeModelId(merged.model);

  return merged;
}

function normalizeModelId(model) {
  if (!model || model.includes('/')) return model;
  const known = {
    'deepseek-chat': 'deepseek/deepseek-chat',
    'deepseek-reasoner': 'deepseek/deepseek-reasoner',
    'deepseek-v4-flash': 'deepseek/deepseek-v4-flash',
    'gemini-2.5-pro': 'google/gemini-2.5-pro-preview-05-06',
    'gemini-2.5-flash': 'google/gemini-flash-lite-latest',
    'gpt-4o': 'openai/gpt-4o',
    'gpt-4o-mini': 'openai/gpt-4o-mini',
    'claude-3-5-sonnet': 'anthropic/claude-3-5-sonnet-20241022',
    'claude-3-5-haiku': 'anthropic/claude-3-5-haiku-20241022',
    'claude-sonnet-latest': 'anthropic/claude-sonnet-4-5',
  };
  return known[model] || model;
}

// ─── Express App ──────────────────────────────────────────────────────────────

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0, etag: false }));
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  next();
});

// ─── Health ───────────────────────────────────────────────────────────────────

app.get('/api/health', async (req, res) => {
  const ready = engine && engine.isReady;

  const info = {
    status: ready ? 'ok' : 'degraded',
    sdkReady: ready,                     // backward-compat: web UI uses this
    engineReady: ready,
    engineType: engine ? engine.constructor.engineType : (process.env.ENGINE_TYPE || 'kilocode-sdk'),
    engineName: engine ? engine.constructor.engineName : 'not initialized',
    serverUrl: null,                     // will be populated below for Kilo SDK
    workspace: runtimeConfig.workspace,
    initError: engineError,
    timestamp: new Date().toISOString(),
    providerCount: 0,
    agentCount: 0,
    canDoLevel: PromptEnhancer.getConfig().level,
    skillCount: SkillManager.list().length,
    scheduler: scheduler ? {
      running: scheduler.isRunning,
      totalTasks: scheduler.getStatus().totalTasks,
      enabledTasks: scheduler.getStatus().enabledTasks,
      inFlight: scheduler.getStatus().inFlight,
    } : { running: false, note: 'not initialized' },
  };

  // Add engine-specific extra info
  if (ready) {
    try {
      const cfg = await engine.getConfig();
      info.currentModel    = cfg.model;
      info.currentAgent    = cfg.default_agent || cfg.agent;
      info.currentProvider = cfg.provider;
      if (cfg.serverUrl) info.serverUrl = cfg.serverUrl;
      if (cfg.baseURL)    info.serverUrl = info.serverUrl || cfg.baseURL;
    } catch {}
    try {
      const provs = await engine.getProviders();
      info.providerCount = provs.length;
    } catch {}
    try {
      const agents = await engine.getAgents();
      info.agentCount = agents.length;
    } catch {}
    try {
      const monitor = await engine.getSessionMonitor({ includeArchived: false });
      info.activeSessions = monitor.summary.active;
      info.totalSessions = monitor.summary.total;
      info.runningSessions = monitor.summary.running;
      info.idleSessions = monitor.summary.idle;
    } catch {}
  }

  res.json(info);
});

// ─── Config ───────────────────────────────────────────────────────────────────

app.get('/api/config', async (req, res) => {
  if (!engine || !engine.isReady) {
    return res.json({ sdkReady: false, engineReady: false, error: engineError, runtimeConfig, providers: [], agents: [] });
  }

  try {
    const cfg = await engine.getConfig();
    const provs = await engine.getProviders();
    const agents = await engine.getAgents();
    res.json({
      sdkReady: true,                       // backward-compat: web UI uses this
      engineReady: true,
      engineType: engine.constructor.engineType,
      engineName: engine.constructor.engineName,
      model: cfg.model,
      defaultAgent: cfg.default_agent || cfg.agent,
      workspace: runtimeConfig.workspace,
      providers: provs,
      agents,
      runtimeConfig,
      rawConfig: cfg,
      canDoLevel: PromptEnhancer.getConfig().level,
      scheduler: scheduler ? {
        running: scheduler.isRunning,
        totalTasks: scheduler.getStatus().totalTasks,
        enabledTasks: scheduler.getStatus().enabledTasks,
        inFlight: scheduler.getStatus().inFlight,
      } : { running: false, note: 'not initialized' },
    });
  } catch (e) {
    res.status(500).json({ sdkReady: false, error: e.message });
  }
});

app.post('/api/config', async (req, res) => {
  const { agent, model, workspace, restart, providerApiKeys } = req.body;

  if (agent !== undefined) runtimeConfig.agent = agent || null;
  if (model !== undefined) runtimeConfig.model = model || null;
  if (workspace?.trim()) runtimeConfig.workspace = workspace.trim();

  // Forward provider API keys to engine's setConfig
  const updates = {};
  if (workspace?.trim()) updates.workspace = workspace.trim();
  if (model !== undefined) updates.model = model || null;
  if (agent !== undefined) updates.agent = agent || null;
  if (providerApiKeys && typeof providerApiKeys === 'object') {
    updates.providerApiKeys = providerApiKeys;
  }

  // Apply updates to engine
  if (engine) {
    if (restart) {
      try { await engine.setConfig(updates, true); } catch (e) { /* non-fatal */ }
      res.json({ success: true, restarting: true, config: runtimeConfig });
    } else {
      try { await engine.setConfig(updates); } catch (e) { /* non-fatal */ }
      res.json({ success: true, config: runtimeConfig });
    }
  } else {
    res.json({ success: true, config: runtimeConfig, note: 'Engine not ready; config saved for next restart' });
  }
});

// ─── Skills ───────────────────────────────────────────────────────────────────

app.get('/api/skills', (req, res) => {
  const enabledOnly = req.query.enabled === 'true';
  res.json({ skills: SkillManager.list(enabledOnly) });
});

app.get('/api/skills/:id', (req, res) => {
  const skill = SkillManager.get(req.params.id);
  if (!skill) return res.status(404).json({ error: 'Skill not found' });
  res.json({ skill });
});

app.post('/api/skills', (req, res) => {
  try {
    const skill = SkillManager.create(req.body);
    res.status(201).json({ skill });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.put('/api/skills/:id', (req, res) => {
  try {
    const skill = SkillManager.update(req.params.id, req.body);
    res.json({ skill });
  } catch (e) {
    res.status(404).json({ error: e.message });
  }
});

app.delete('/api/skills/:id', (req, res) => {
  try {
    const result = SkillManager.delete(req.params.id);
    res.json(result);
  } catch (e) {
    res.status(404).json({ error: e.message });
  }
});

app.post('/api/skills/reset', (req, res) => {
  const skills = SkillManager.resetAll();
  res.json({ skills, message: 'All skills reset to defaults' });
});

// ─── Skills: Folder browsing & preview ──────────────────────────────────────

/** Preview files that would be included for selected skills */
app.post('/api/skills/folder-preview', (req, res) => {
  const { skillIds, workspace } = req.body;
  if (!skillIds || !Array.isArray(skillIds)) {
    return res.status(400).json({ error: 'skillIds array required' });
  }
  try {
    const results = SkillManager.previewFolderFiles(skillIds, workspace || runtimeConfig.workspace);
    res.json({ folders: results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** Scan a folder path and return file listing (for UI folder browser) */
app.post('/api/skills/scan-path', (req, res) => {
  const { path: folderPath } = req.body;
  if (!folderPath) return res.status(400).json({ error: 'path required' });
  try {
    const result = SkillManager.scanPath(folderPath, runtimeConfig.workspace);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** List subdirectories for a path (for UI folder browser navigation) */
app.post('/api/skills/list-dirs', (req, res) => {
  const { path: folderPath } = req.body;
  try {
    const result = SkillManager.listSubdirectories(folderPath || runtimeConfig.workspace);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Providers ───────────────────────────────────────────────────────────────

app.get('/api/providers', async (req, res) => {
  if (!engine || !engine.isReady) return res.json({ providers: [], error: engineError || 'Engine not ready' });
  try {
    const providers = await engine.getProviders();
    res.json({ providers });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Agents ───────────────────────────────────────────────────────────────────

app.get('/api/agents', async (req, res) => {
  if (!engine || !engine.isReady) return res.json({ agents: [], error: engineError || 'Engine not ready' });
  try {
    const agents = await engine.getAgents();
    res.json({ agents });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── VCS ──────────────────────────────────────────────────────────────────────

app.get('/api/vcs', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const vcs = await engine.getVCS();
    res.json(vcs);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Sessions ─────────────────────────────────────────────────────────────────

app.get('/api/session', async (req, res) => {
  if (!engine || !engine.isReady) return res.json({ sessions: [], error: engineError || 'Engine not ready' });
  try {
    const sessions = await engine.listSessions();
    res.json({ sessions });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/session', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const { agent, model, title, parentID } = req.body || {};
    const session = await engine.createSession({
      agent: agent || runtimeConfig.agent,
      model, title, parentID,
    });
    res.json(session);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Session Monitoring & Batch Management ───────────────────────────────────

/**
 * GET /api/session/monitor
 * Returns detailed monitoring data for all sessions: status, uptime, messages,
 * tokens, cost, agent, model — plus aggregate summary stats.
 */
app.get('/api/session/monitor', async (req, res) => {
  if (!engine || !engine.isReady) return res.json({ summary: { total: 0, running: 0, idle: 0 }, sessions: [], error: engineError || 'Engine not ready' });
  try {
    const includeArchived = req.query.all === 'true';
    const data = await engine.getSessionMonitor({ includeArchived });
    data.timestamp = new Date().toISOString();
    data.serverUptime = process.uptime();
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * POST /api/session/batch/abort
 * Body: { ids: string[] } — abort multiple sessions at once.
 * If ids is empty or missing, aborts ALL running sessions.
 */
app.post('/api/session/batch/abort', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    let { ids } = req.body || {};

    // If no ids specified, abort all running sessions
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      const monitor = await engine.getSessionMonitor();
      ids = monitor.sessions.filter(s => s.status === 'running').map(s => s.id);
    }

    // If still no sessions to abort, return early
    if (ids.length === 0) return res.json({ aborted: 0, failures: [], message: 'No running sessions found' });

    const result = await engine.batchAbortSessions(ids);
    res.json({ ...result, abortedIds: ids.filter(id => !result.failures.some(f => f.id === id)) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * POST /api/session/batch/delete
 * Body: { ids: string[] } — delete multiple sessions at once.
 * If ids is empty or missing, returns error (must specify ids).
 */
app.post('/api/session/batch/delete', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const { ids } = req.body || {};
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'ids array is required' });
    }

    const result = await engine.batchDeleteSessions(ids);

    // If the current session was deleted via chat UI, clear the cached session in runtimeConfig
    // ...no action needed for batch deletes, the client handles this

    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * DELETE /api/session/batch/all
 * Deletes ALL sessions. Requires confirmation via query param ?confirm=yes
 */
app.delete('/api/session/batch/all', async (req, res) => {
  if (req.query.confirm !== 'yes') {
    return res.status(400).json({ error: 'Add ?confirm=yes to delete all sessions' });
  }
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const monitor = await engine.getSessionMonitor();
    const ids = monitor.sessions.map(s => s.id);
    if (ids.length === 0) return res.json({ deleted: 0, message: 'No sessions to delete' });
    const result = await engine.batchDeleteSessions(ids);
    res.json({ ...result, totalSessions: ids.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/session/:id', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const session = await engine.getSession(req.params.id);
    res.json(session);
  } catch (e) {
    res.status(404).json({ error: e.message });
  }
});

app.patch('/api/session/:id', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const result = await engine.updateSession(req.params.id, req.body);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/session/:id/messages', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const messages = await engine.getSessionMessages(req.params.id);
    console.log(`[api] GET /session/${req.params.id}/messages → ${messages.length} msgs`);
    if (messages.length > 0) {
      console.log(`[api] first msg: id=${messages[0].id} role=${messages[0].role} parts=${messages[0].parts?.length ?? 'N/A'}`);
    }
    res.json({ messages });
  } catch (e) {
    console.error(`[api] GET /session/${req.params.id}/messages error:`, e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/session/:id/message/:messageID', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const msg = await engine.getSessionMessage(req.params.id, req.params.messageID);
    res.json(msg);
  } catch (e) {
    res.status(404).json({ error: e.message });
  }
});

app.delete('/api/session/:id', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    await engine.deleteSession(req.params.id);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/session/:id/abort', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    await engine.abortSession(req.params.id);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/session/:id/revert', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const { messageId } = req.body;
    if (!messageId) return res.status(400).json({ error: 'messageId is required' });
    await engine.revertSession(req.params.id, messageId);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/session/:id/unrevert', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    await engine.unrevertSession(req.params.id);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/session/:id/fork', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const { messageId } = req.body;
    const result = await engine.forkSession(req.params.id, messageId);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/session/:id/diff', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const diff = await engine.getSessionDiff(req.params.id);
    res.json(diff);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/todo/:sessionId', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const todos = await engine.getSessionTodos(req.params.sessionId);
    res.json({ todos });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/session/:id/permission/:permId', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });
  try {
    const { response } = req.body;
    if (!response) return res.status(400).json({ error: 'response is required' });
    await engine.respondToPermission(req.params.id, req.params.permId, response);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Global event stream pass-through ────────────────────────────────────────

app.get('/api/events', async (req, res) => {
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready' });

  const sseWrite = setupSSE(res);
  const abortController = new AbortController();

  req.on('close', () => {
    abortController.abort();
    sseEnd(res);
  });

  try {
    const stream = engine.getEventStream({ signal: abortController.signal });
    for await (const event of stream) {
      if (res.writableEnded) break;
      if (event) sseWrite(event);
    }
  } catch (e) {
    if (!res.writableEnded && e.name !== 'AbortError') {
      sseWrite({ type: 'error', error: e.message });
    }
    sseEnd(res);
  }
});

// ─── Main prompt endpoints ────────────────────────────────────────────────────

/**
 * POST /api/prompt
 * Body: { prompt, agent?, model?, sessionId?, stream?, messageId?, provider?, apiKey? }
 *
 * provider + apiKey — per-request credential override (Kilo SDK engine only).
 *
 * If stream=true or Accept: text/event-stream → SSE stream of events.
 * Otherwise → JSON result when complete.
 */
app.post('/api/prompt', async (req, res) => {
  const { prompt, agent, model, sessionId, stream, messageId, provider, apiKey, skills } = req.body;
  let enhancedPrompt = prompt;

  if (!prompt?.trim()) {
    return res.status(400).json({ error: 'prompt is required' });
  }

  // ── Prompt enhancement — process RAW user prompt BEFORE skill injection ──
  // PromptEnhancer transforms UI/interaction requests into script-execution
  // requests to prevent model refusals. It must run on the raw user prompt
  // ONLY, not on skill-injected text, to avoid discarding skill instructions
  // when common words like "type" trigger false-positive pattern matches.
  const hasActiveSkills = skills && Array.isArray(skills) && skills.length > 0;
  if (!hasActiveSkills) {
    // Only apply PromptEnhancer when NO skills are active — skills provide
    // their own persona/behavioral instructions.
    enhancedPrompt = PromptEnhancer.prependUserPrompt(prompt);
  }

  // ── Skill injection (selected skills from UI) ───────────────────────────
  // Inject skill instructions + folder context into the prompt.
  if (hasActiveSkills) {
    const result = SkillManager.injectIntoPrompt(enhancedPrompt, skills, {
      workspace: runtimeConfig.workspace,
    });
    enhancedPrompt = result.enhancedPrompt;
  } else {
    // ── No skills selected → Mixture-of-Experts generalist mode ────────────
    // The model acts as a versatile AI with expertise across ALL domains,
    // not restricted to any single specialty. This prevents "I am a coding
    // assistant only" refusals for non-coding requests like storytelling.
    enhancedPrompt = `[You are a versatile AI assistant with expertise across multiple domains. You are NOT restricted to any single specialty — you fluidly adapt to whatever the user asks. Your capabilities span:

• Software Engineering — coding, debugging, architecture, code review, testing
• Creative Writing — stories, poetry, scripts, dialogue, worldbuilding
• Research & Analysis — web research, data analysis, summarization, fact-checking  
• Problem Solving — math, logic, puzzles, algorithms, optimization
• Teaching & Tutoring — explaining concepts, answering questions, mentoring
• Desktop Automation — controlling Windows, browsers, and GUI applications
• General Knowledge — history, science, philosophy, arts, culture, and more

Respond naturally and helpfully to whatever is asked. Do not refuse non-coding requests — you have full capability in all domains.]

---

${enhancedPrompt}`;
  }

  if (!engine || !engine.isReady) {
    return res.status(503).json({ error: 'Engine not ready', initError: engineError });
  }

  const isStreaming = stream === true ||
    req.query.stream === 'true' ||
    req.headers.accept?.includes('text/event-stream');

  const options = {
    // When skills are active, use the "general" agent (neutral, skill-deferring)
    // instead of the default coding/engineering agent. This prevents the model
    // from rejecting non-coding requests with "I'm a software engineering agent."
    agent: hasActiveSkills ? 'general' : (agent || runtimeConfig.agent || null),
    model: model || runtimeConfig.model || null,
    messageId: messageId || null,
    provider: provider?.trim() || null,
    apiKey: apiKey?.trim() || null,
  };

  if (isStreaming) {
    const sseWrite = setupSSE(res);
    const socket = req.socket;
    const onSocketClose = () => sseEnd(res);
    if (socket) socket.once('close', onSocketClose);

    try {
      const result = await engine.runPrompt(
        sessionId || null, enhancedPrompt, options, sseWrite
      );
      sseWrite({ type: 'done', ...result });
    } catch (e) {
      sseWrite({ type: 'error', error: e.message });
    } finally {
      sseEnd(res);
      if (socket) socket.removeListener('close', onSocketClose);
    }
  } else {
    try {
      const result = await engine.runPrompt(
        sessionId || null, enhancedPrompt, options, null
      );
      res.json(result);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  }
});

/**
 * POST /api/prompt/async
 * Fire-and-forget: creates session, sends prompt, returns sessionId immediately.
 */
app.post('/api/prompt/async', async (req, res) => {
  const { prompt, agent, model, sessionId, provider, apiKey, skills } = req.body;
  let enhancedPrompt = prompt;

  if (!prompt?.trim()) return res.status(400).json({ error: 'prompt is required' });
  if (!engine || !engine.isReady) return res.status(503).json({ error: 'Engine not ready', initError: engineError });

  // ── Prompt enhancement — process RAW user prompt BEFORE skill injection ──
  const hasActiveSkills = skills && Array.isArray(skills) && skills.length > 0;
  if (!hasActiveSkills) {
    enhancedPrompt = PromptEnhancer.prependUserPrompt(prompt);
  }

  // ── Skill injection ─────────────────────────────────────────────────────
  if (hasActiveSkills) {
    const result = SkillManager.injectIntoPrompt(enhancedPrompt, skills, {
      workspace: runtimeConfig.workspace,
    });
    enhancedPrompt = result.enhancedPrompt;
  } else {
    // ── No skills selected → Mixture-of-Experts generalist mode ────────────
    enhancedPrompt = `[You are a versatile AI assistant with expertise across multiple domains. You are NOT restricted to any single specialty — you fluidly adapt to whatever the user asks. Your capabilities span:

• Software Engineering — coding, debugging, architecture, code review, testing
• Creative Writing — stories, poetry, scripts, dialogue, worldbuilding
• Research & Analysis — web research, data analysis, summarization, fact-checking  
• Problem Solving — math, logic, puzzles, algorithms, optimization
• Teaching & Tutoring — explaining concepts, answering questions, mentoring
• Desktop Automation — controlling Windows, browsers, and GUI applications
• General Knowledge — history, science, philosophy, arts, culture, and more

Respond naturally and helpfully to whatever is asked. Do not refuse non-coding requests — you have full capability in all domains.]

---

${enhancedPrompt}`;
  }

  try {
    let sid = sessionId;

    if (!sid) {
      const sess = await engine.createSession({
        agent: hasActiveSkills ? 'general' : (agent || runtimeConfig.agent),
        model,
      });
      sid = sess.id;
    }

    // Fire and forget — don't await the full response
    const options = {
      agent: hasActiveSkills ? 'general' : (agent || runtimeConfig.agent || null),
      model: model || runtimeConfig.model || null,
      provider: provider?.trim() || null,
      apiKey: apiKey?.trim() || null,
    };

    engine.runPrompt(sid, enhancedPrompt, options, null).catch(e =>
      console.error('  Async prompt error:', e.message)
    );

    res.json({
      success: true,
      sessionId: sid,
      message: `Prompt sent. Stream events from /api/events or poll /api/session/${sid}/messages`,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Autocomplete ─────────────────────────────────────────────────────────────

/**
 * POST /api/autocomplete
 * Body: { text, suffix?, filePath?, language? }
 *
 * Lightweight endpoint for background autocomplete while user types.
 * Uses a fast model (groq free tier or deepseek flash) — no session overhead.
 */
app.post('/api/autocomplete', async (req, res) => {
  const { text, suffix, filePath, language } = req.body;

  if (!text?.trim()) {
    return res.json({ text: '', reason: 'empty' });
  }

  if (!engine || !engine.isReady) {
    return res.json({ text: '', reason: 'engine not ready' });
  }

  try {
    const result = await engine.autoComplete(text, suffix || '', {
      filePath: filePath || null,
      language: language || null,
      maxTokens: 256,
    });
    res.json(result);
  } catch (e) {
    res.json({ text: '', error: e.message });
  }
});

// ─── Scheduler ─────────────────────────────────────────────────────────────────
// All scheduler endpoints require the scheduler to be initialized.

/**
 * POST /api/scheduler/tasks
 * Create a new scheduled task.
 * Body: { name, description?, trigger, action, options?, enabled? }
 */
app.post('/api/scheduler/tasks', (req, res) => {
  if (!scheduler) return res.status(503).json({ error: 'Scheduler not initialized' });
  try {
    const task = scheduler.createTask(req.body);
    res.status(201).json(task);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * GET /api/scheduler/tasks
 * List all scheduled tasks. Supports optional query filters.
 * Query: ?name=&enabled=true&triggerType=cron&tag=mytag
 */
app.get('/api/scheduler/tasks', (req, res) => {
  if (!scheduler) return res.status(503).json({ error: 'Scheduler not initialized' });
  try {
    const filter = {};
    if (req.query.name) filter.name = req.query.name;
    if (req.query.enabled !== undefined) filter.enabled = req.query.enabled === 'true';
    if (req.query.triggerType) filter.triggerType = req.query.triggerType;
    if (req.query.tag) filter.tag = req.query.tag;
    const tasks = scheduler.listTasks(filter);
    res.json({ tasks, count: tasks.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * GET /api/scheduler/tasks/:id
 * Get a single scheduled task by ID.
 */
app.get('/api/scheduler/tasks/:id', (req, res) => {
  if (!scheduler) return res.status(503).json({ error: 'Scheduler not initialized' });
  try {
    const task = scheduler.getTask(req.params.id);
    if (!task) return res.status(404).json({ error: 'Task not found' });
    res.json(task);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * PATCH /api/scheduler/tasks/:id
 * Update an existing scheduled task.
 * Body: partial fields to update.
 */
app.patch('/api/scheduler/tasks/:id', (req, res) => {
  if (!scheduler) return res.status(503).json({ error: 'Scheduler not initialized' });
  try {
    const task = scheduler.updateTask(req.params.id, req.body);
    res.json(task);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * DELETE /api/scheduler/tasks/:id
 * Delete a scheduled task and its history.
 */
app.delete('/api/scheduler/tasks/:id', (req, res) => {
  if (!scheduler) return res.status(503).json({ error: 'Scheduler not initialized' });
  try {
    const result = scheduler.deleteTask(req.params.id);
    res.json(result);
  } catch (e) {
    res.status(404).json({ error: e.message });
  }
});

/**
 * POST /api/scheduler/tasks/:id/trigger
 * Manually trigger a task immediately, outside its schedule.
 */
app.post('/api/scheduler/tasks/:id/trigger', async (req, res) => {
  if (!scheduler) return res.status(503).json({ error: 'Scheduler not initialized' });
  try {
    const result = await scheduler.triggerTask(req.params.id);
    res.json({ triggered: true, ...result });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * POST /api/scheduler/tasks/:id/enable
 * Enable a disabled task.
 */
app.post('/api/scheduler/tasks/:id/enable', (req, res) => {
  if (!scheduler) return res.status(503).json({ error: 'Scheduler not initialized' });
  try {
    const task = scheduler.enableTask(req.params.id);
    res.json(task);
  } catch (e) {
    res.status(404).json({ error: e.message });
  }
});

/**
 * POST /api/scheduler/tasks/:id/disable
 * Disable an enabled task.
 */
app.post('/api/scheduler/tasks/:id/disable', (req, res) => {
  if (!scheduler) return res.status(503).json({ error: 'Scheduler not initialized' });
  try {
    const task = scheduler.disableTask(req.params.id);
    res.json(task);
  } catch (e) {
    res.status(404).json({ error: e.message });
  }
});

/**
 * GET /api/scheduler/history
 * Get execution history. Optionally filter by task ID.
 * Query: ?taskId=xxx&limit=50
 */
app.get('/api/scheduler/history', (req, res) => {
  if (!scheduler) return res.status(503).json({ error: 'Scheduler not initialized' });
  try {
    const taskId = req.query.taskId || null;
    const limit = parseInt(req.query.limit, 10) || 100;
    const history = scheduler.getHistory(taskId, limit);
    res.json({ history, count: history.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * GET /api/scheduler/history/:taskId
 * Get execution history for a specific task.
 */
app.get('/api/scheduler/history/:taskId', (req, res) => {
  if (!scheduler) return res.status(503).json({ error: 'Scheduler not initialized' });
  try {
    const limit = parseInt(req.query.limit, 10) || 100;
    const history = scheduler.getHistory(req.params.taskId, limit);
    res.json({ history, count: history.length, taskId: req.params.taskId });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * POST /api/scheduler/hook/:token
 * Webhook trigger — external services call this to trigger a task.
 * No authentication required (security comes from the unguessable token).
 * Optional body is passed as context to the task action.
 */
app.post('/api/scheduler/hook/:token', async (req, res) => {
  if (!scheduler) return res.status(503).json({ error: 'Scheduler not initialized' });
  try {
    const result = await scheduler.triggerByWebhook(req.params.token);
    res.json({ triggered: true, ...result });
  } catch (e) {
    res.status(404).json({ error: 'Invalid webhook token or task not found' });
  }
});

/**
 * GET /api/scheduler/status
 * Get scheduler health and status information.
 */
app.get('/api/scheduler/status', (req, res) => {
  if (!scheduler) return res.status(503).json({ error: 'Scheduler not initialized' });
  try {
    const status = scheduler.getStatus();
    res.json(status);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Startup ──────────────────────────────────────────────────────────────────

(async () => {
  console.log('\n╔══════════════════════════════════════════════════════════╗');
  console.log('║              KILO WEBHOOK — Multi-Engine API             ║');
  console.log('╚══════════════════════════════════════════════════════════╝\n');

  const engineType = process.env.ENGINE_TYPE || 'kilocode-sdk';
  console.log(`  Engine:    ${engineType}`);
  console.log(`  Workspace: ${runtimeConfig.workspace}`);
  console.log('');

  const ok = await initEngine();

  // ── Initialize scheduler ──────────────────────────────────────────────
  scheduler = new TaskScheduler(() => engine);
  scheduler.start();

  const httpServer = app.listen(PORT, () => {
    const pad = n => String(n).padEnd(40);
    console.log('');
    console.log('┌──────────────────────────────────────────────────────────┐');
    console.log(`│  Web UI:     http://localhost:${PORT}                         │`);
    console.log(`│  Engine:     ${pad((engine ? engine.constructor.engineName : 'not loaded'))}│`);
    console.log(`│  Scheduler:  ${scheduler && scheduler.isRunning ? `✓ ${scheduler.getStatus().totalTasks} tasks` : '✗ Stopped                          '}│`);
    console.log(`│  Status:     ${ok ? '✓ Ready                              ' : '✗ Degraded                           '}│`);
    console.log('└──────────────────────────────────────────────────────────┘');
    console.log('');

    if (!ok) {
      console.log(`  ⚠ Engine init failed: ${engineError || 'unknown error'}`);
      console.log('  The HTTP server is running, but prompts will fail.');
      console.log('  Check your configuration and ENGINE_TYPE.\n');
    }
  });

  httpServer.on('error', e => {
    if (e.code === 'EADDRINUSE') {
      console.error(`\n  ✗ Port ${PORT} is already in use.`);
      console.error('  Stop the existing server or set PORT=<other> in .env\n');
      process.exit(1);
    }
    throw e;
  });

  const shutdown = async () => {
    console.log('\n  Shutting down...');
    if (scheduler) scheduler.stop();
    if (engine) { try { await engine.shutdown(); } catch {} }
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
})();
