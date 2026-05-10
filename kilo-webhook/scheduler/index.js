#!/usr/bin/env node

/**
 * Kilo Webhook — AI Task Scheduler
 * ==================================
 *
 * A flexible, persistent scheduler that runs AI prompts at specified times,
 * intervals, via cron expressions, or by webhook triggers. Designed to be the
 * "task scheduler for AI agents" — you define WHAT to run, WHICH agent/model
 * to use, WHERE to work, and WHEN/HOW to trigger it.
 *
 * Trigger types:
 *   ├─ cron      — Standard 5-field cron expressions (e.g. "0 9 * * 1-5")
 *   ├─ interval  — Fixed millisecond interval (e.g. every 3600000ms = 1h)
 *   ├─ at        — One-time absolute datetime (ISO 8601)
 *   └─ webhook   — External HTTP POST to a unique URL (auto-generated token)
 *
 * Action types:
 *   └─ prompt    — Send a prompt to the Kilo engine (agent + model + workspace)
 *
 * Persistence:
 *   Tasks and execution history are stored as JSON in `data/scheduler/`.
 *   Survives server restarts. History is capped at 200 entries per task.
 *
 * API (mounted at /api/scheduler by server.js):
 *   POST   /api/scheduler/tasks              — Create a scheduled task
 *   GET    /api/scheduler/tasks              — List all tasks
 *   GET    /api/scheduler/tasks/:id          — Get a single task
 *   PATCH  /api/scheduler/tasks/:id          — Update a task
 *   DELETE /api/scheduler/tasks/:id          — Delete a task
 *   POST   /api/scheduler/tasks/:id/trigger  — Manually trigger a task now
 *   POST   /api/scheduler/tasks/:id/enable   — Enable a disabled task
 *   POST   /api/scheduler/tasks/:id/disable  — Disable an enabled task
 *   GET    /api/scheduler/history            — Get execution history
 *   GET    /api/scheduler/history/:taskId    — Get history for a specific task
 *   POST   /api/scheduler/hook/:token        — Webhook trigger (no auth)
 *   GET    /api/scheduler/status             — Scheduler status overview
 */

const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ─── Constants ────────────────────────────────────────────────────────────────

const DATA_DIR = path.join(__dirname, '..', 'data', 'scheduler');
const TASKS_FILE = path.join(DATA_DIR, 'tasks.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const DEFAULT_TICK_MS = 30000;           // scheduler heart-beat interval
const MAX_HISTORY_PER_TASK = 200;         // trim to this many per task
const DEFAULT_TIMEOUT_MS = 600000;        // 10 minutes
const MAX_CONCURRENT_TASKS = 10;          // safety limit
const WEBHOOK_TOKEN_BYTES = 24;           // randomness

// ─── Cron field parser ───────────────────────────────────────────────────────
// Standard 5-field cron: minute hour day-of-month month day-of-week

/**
 * Parse a single cron field into a Set of matching integer values.
 * @param {string} field  -- raw field string (e.g. "star/5", "1-10/2", "1,3,5")
 * @param {number} min    -- minimum valid value (inclusive)
 * @param {number} max    -- maximum valid value (inclusive)
 * @returns {Set<number>}
 */
function parseCronField(field, min, max) {
  const values = new Set();
  if (field === '*' || field === '*/1') {
    for (let i = min; i <= max; i++) values.add(i);
    return values;
  }

  const parts = field.split(',');
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    if (trimmed.includes('/')) {
      const [rangeOrStar, stepStr] = trimmed.split('/');
      const step = parseInt(stepStr, 10);
      if (isNaN(step) || step < 1) continue;
      if (rangeOrStar === '*') {
        for (let i = min; i <= max; i += step) values.add(i);
      } else if (rangeOrStar.includes('-')) {
        const [rmin, rmax] = rangeOrStar.split('-').map(Number);
        const start = isNaN(rmin) ? min : Math.max(min, rmin);
        const end = isNaN(rmax) ? max : Math.min(max, rmax);
        for (let i = start; i <= end; i += step) values.add(i);
      } else {
        // just a number with step — treat as starting from that number
        const start = parseInt(rangeOrStar, 10);
        if (!isNaN(start)) {
          for (let i = start; i <= max; i += step) values.add(i);
        }
      }
    } else if (trimmed.includes('-')) {
      const [rmin, rmax] = trimmed.split('-').map(Number);
      const start = isNaN(rmin) ? min : Math.max(min, rmin);
      const end = isNaN(rmax) ? max : Math.min(max, rmax);
      for (let i = start; i <= end; i++) values.add(i);
    } else if (trimmed === '*') {
      for (let i = min; i <= max; i++) values.add(i);
    } else {
      const val = parseInt(trimmed, 10);
      if (!isNaN(val) && val >= min && val <= max) values.add(val);
    }
  }
  return values;
}

/**
 * Match a cron expression against a given Date.
 * Standard 5-field: minute hour day-of-month month day-of-week.
 * Supports: numbers, ranges (1-5), step values, lists (1,3,5), wildcard.
 *
 * @param {string} cron -- standard 5-field cron expression
 * @param {Date}   now  — the date to test against
 * @returns {boolean}
 */
function matchCron(cron, now = new Date()) {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Invalid cron expression: "${cron}" — expected 5 fields, got ${fields.length}`);
  }

  const [minF, hourF, domF, monF, dowF] = fields;

  const minutes = parseCronField(minF, 0, 59);
  const hours = parseCronField(hourF, 0, 23);
  const daysOfMonth = parseCronField(domF, 1, 31);
  const months = parseCronField(monF, 1, 12);
  const daysOfWeek = parseCronField(dowF, 0, 6);

  const min = now.getMinutes();
  const hour = now.getHours();
  const dom = now.getDate();
  const mon = now.getMonth() + 1; // JS months are 0-indexed
  const dow = now.getDay();       // 0=Sunday, matches cron

  if (!minutes.has(min)) return false;
  if (!hours.has(hour)) return false;
  if (!months.has(mon))  return false;

  // Day-of-month AND day-of-week are OR'd (if either matches, it runs)
  const domMatch = daysOfMonth.has(dom);
  const dowMatch = daysOfWeek.has(dow);

  // If either has '*', use the other's constraint
  // If both are non-wildcard, either one matching suffices
  const domWild = domF.trim() === '*';
  const dowWild = dowF.trim() === '*';

  if (domWild && dowWild) {
    // both wildcard — always matches (already validated month/minute/hour)
    return true;
  }
  if (domWild) return dowMatch;
  if (dowWild) return domMatch;
  return domMatch || dowMatch;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function generateId() {
  return crypto.randomUUID();
}

function generateWebhookToken() {
  return 'whk_' + crypto.randomBytes(WEBHOOK_TOKEN_BYTES).toString('base64url');
}

function nowISO() {
  return new Date().toISOString();
}

function safeString(v) { return typeof v === 'string' ? v.trim() : ''; }
function safeNum(v, def = 0) { const n = Number(v); return isFinite(n) ? n : def; }
function safeObj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }

function defaultTrigger(type = 'cron') {
  const base = { type };
  switch (type) {
    case 'cron':    base.cron = '0 * * * *'; break;
    case 'interval': base.intervalMs = 3600000; break;
    case 'at':      base.at = new Date(Date.now() + 86400000).toISOString(); break;
    case 'webhook': base.webhookToken = generateWebhookToken(); break;
    default:        base.type = 'cron'; base.cron = '0 * * * *'; break;
  }
  return base;
}

function defaultAction() {
  return {
    type: 'prompt',
    prompt: '',
    agent: null,
    model: null,
    provider: null,
    apiKey: null,
    workspace: null,
    sessionId: null,
  };
}

function defaultOptions() {
  return {
    maxRetries: 0,
    retryDelayMs: 10000,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    continueOnError: false,
    concurrency: 'skip',  // skip | allow | queue
    tags: [],
  };
}

function defaultStats() {
  return {
    runCount: 0,
    successCount: 0,
    failureCount: 0,
    lastRunAt: null,
    lastResult: null,
    lastError: null,
    lastDurationMs: null,
  };
}

// ─── Task Scheduler ──────────────────────────────────────────────────────────

class TaskScheduler extends EventEmitter {
  /**
   * @param {Function} getEngine — () => returns the current engine instance
   * @param {object}   [options]
   * @param {number}   [options.tickMs=30000]  — how often to check for due tasks
   */
  constructor(getEngine, options = {}) {
    super();
    this._getEngine = getEngine;
    this._tickMs = safeNum(options.tickMs, DEFAULT_TICK_MS);
    this._running = false;
    this._timer = null;
    this._tasks = [];         // in-memory task array
    this._history = [];       // in-memory history array
    this._inFlight = new Map();    // taskId -> Promise (currently executing)
    this._nextTickTasks = new Set(); // task IDs queued for the next tick

    // Ensure data directory exists
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    } catch (e) {
      console.error('  [scheduler] Cannot create data directory:', e.message);
    }
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  /** Start the scheduler heart-beat. */
  start() {
    if (this._running) return;
    this._running = true;
    this._load();
    this._scheduleTick();
    console.log(`  [scheduler] Started — ${this._tasks.length} tasks loaded, tick every ${this._tickMs}ms`);
    this.emit('started', { taskCount: this._tasks.length });
  }

  /** Stop the scheduler heart-beat gracefully. */
  stop() {
    this._running = false;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    console.log('  [scheduler] Stopped');
    this.emit('stopped');
  }

  /** Restart the scheduler (e.g. after a config change). */
  restart() {
    this.stop();
    this.start();
  }

  /** Whether the scheduler is actively ticking. */
  get isRunning() { return this._running; }

  // ── Task CRUD ─────────────────────────────────────────────────────────────

  /**
   * Create a new scheduled task.
   * @param {object} spec
   * @param {string} spec.name — required, human-readable name
   * @param {string} [spec.description]
   * @param {object} spec.trigger — { type, cron?, intervalMs?, at?, webhookToken? }
   * @param {object} spec.action — { type: 'prompt', prompt, agent?, model?, provider?, apiKey?, workspace?, sessionId? }
   * @param {object} [spec.options] — { maxRetries?, retryDelayMs?, timeoutMs?, continueOnError?, concurrency?, tags? }
   * @returns {object} the created task
   */
  createTask(spec = {}) {
    this._validateCreate(spec);

    const now = nowISO();
    const task = {
      id: generateId(),
      name: safeString(spec.name) || 'Unnamed Task',
      description: safeString(spec.description) || '',
      enabled: spec.enabled !== false, // default true
      trigger: this._normalizeTrigger(spec.trigger || {}),
      action: this._normalizeAction(spec.action || {}),
      options: { ...defaultOptions(), ...safeObj(spec.options) },
      stats: { ...defaultStats() },
      createdAt: now,
      updatedAt: now,
    };

    // Validate required action fields
    if (!task.action.prompt) throw new Error('action.prompt is required');

    if (task.trigger.type === 'webhook' && !task.trigger.webhookToken) {
      task.trigger.webhookToken = generateWebhookToken();
    }

    this._tasks.push(task);
    this._save();
    this.emit('task:created', { id: task.id, name: task.name });

    return this._cloneTask(task);
  }

  /**
   * Update an existing task. Merges with existing data.
   * @param {string} id
   * @param {object} updates — partial fields to update
   * @returns {object} updated task
   */
  updateTask(id, updates = {}) {
    const idx = this._tasks.findIndex(t => t.id === id);
    if (idx === -1) throw new Error(`Task not found: ${id}`);

    const task = this._tasks[idx];

    if (updates.name !== undefined) task.name = safeString(updates.name) || task.name;
    if (updates.description !== undefined) task.description = safeString(updates.description);
    if (updates.enabled !== undefined) task.enabled = !!updates.enabled;

    if (updates.trigger) {
      task.trigger = this._normalizeTrigger({ ...task.trigger, ...updates.trigger });
    }
    if (updates.action) {
      task.action = this._normalizeAction({ ...task.action, ...updates.action });
    }
    if (updates.options) {
      task.options = { ...task.options, ...safeObj(updates.options) };
    }

    task.updatedAt = nowISO();
    this._tasks[idx] = task;
    this._save();
    this.emit('task:updated', { id: task.id, name: task.name });

    return this._cloneTask(task);
  }

  /**
   * Delete a task and its history.
   * @param {string} id
   */
  deleteTask(id) {
    const idx = this._tasks.findIndex(t => t.id === id);
    if (idx === -1) throw new Error(`Task not found: ${id}`);

    const [task] = this._tasks.splice(idx, 1);

    // Remove history for this task
    this._history = this._history.filter(e => e.taskId !== id);

    this._save();
    this.emit('task:deleted', { id: task.id, name: task.name });
    return { success: true, id };
  }

  /**
   * Get a single task by ID.
   * @param {string} id
   * @returns {object|null}
   */
  getTask(id) {
    const task = this._tasks.find(t => t.id === id);
    return task ? this._cloneTask(task) : null;
  }

  /**
   * Get a task by its webhook token.
   * @param {string} token
   * @returns {object|null}
   */
  getTaskByWebhookToken(token) {
    const task = this._tasks.find(
      t => t.enabled && t.trigger.type === 'webhook' && t.trigger.webhookToken === token
    );
    return task ? this._cloneTask(task) : null;
  }

  /**
   * List all tasks, with optional filters.
   * @param {object} [filter]
   * @param {string} [filter.name] — substring match on name
   * @param {boolean} [filter.enabled]
   * @param {string} [filter.triggerType] — 'cron' | 'interval' | 'at' | 'webhook'
   * @param {string} [filter.tag] — filter by tag (exact match)
   * @returns {object[]} — cloned task list
   */
  listTasks(filter = {}) {
    let tasks = this._tasks;

    if (filter.name) {
      const q = filter.name.toLowerCase();
      tasks = tasks.filter(t => t.name.toLowerCase().includes(q));
    }
    if (filter.enabled !== undefined) {
      tasks = tasks.filter(t => t.enabled === !!filter.enabled);
    }
    if (filter.triggerType) {
      tasks = tasks.filter(t => t.trigger.type === filter.triggerType);
    }
    if (filter.tag) {
      tasks = tasks.filter(t => (t.options.tags || []).includes(filter.tag));
    }

    return tasks.map(t => this._cloneTask(t));
  }

  // ── Task control ─────────────────────────────────────────────────────────

  /** Enable a disabled task. */
  enableTask(id) {
    return this.updateTask(id, { enabled: true });
  }

  /** Disable an enabled task. */
  disableTask(id) {
    return this.updateTask(id, { enabled: false });
  }

  /**
   * Manually trigger a task immediately, regardless of schedule.
   * @param {string} id
   * @returns {Promise<object>} execution result
   */
  async triggerTask(id) {
    const task = this._tasks.find(t => t.id === id);
    if (!task) throw new Error(`Task not found: ${id}`);
    return this._executeTask(task, 'manual');
  }

  /**
   * Trigger a task by webhook token (no auth required).
   * @param {string} token
   * @returns {Promise<object>} execution result
   */
  async triggerByWebhook(token) {
    const task = this._tasks.find(
      t => t.enabled && t.trigger.type === 'webhook' && t.trigger.webhookToken === token
    );
    if (!task) throw new Error('Invalid or expired webhook token');
    return this._executeTask(task, 'webhook');
  }

  // ── History ───────────────────────────────────────────────────────────────

  /**
   * Get execution history, most recent first.
   * @param {string}  [taskId]  — filter by task if provided
   * @param {number}  [limit=100]
   * @returns {object[]}
   */
  getHistory(taskId = null, limit = 100) {
    let entries = this._history;
    if (taskId) entries = entries.filter(e => e.taskId === taskId);
    return entries
      .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())
      .slice(0, Math.max(1, limit));
  }

  // ── Status ────────────────────────────────────────────────────────────────

  /** Get a status snapshot of the scheduler. */
  getStatus() {
    const running = this._tasks.filter(t => t.enabled);
    const disabled = this._tasks.filter(t => !t.enabled);
    const inFlight = this._inFlight.size;
    const nextRuns = running
      .map(t => ({
        id: t.id,
        name: t.name,
        triggerType: t.trigger.type,
        nextRunEstimate: this._estimateNextRun(t),
        lastRunAt: t.stats.lastRunAt,
        lastResult: t.stats.lastResult,
        runCount: t.stats.runCount,
        inFlight: this._inFlight.has(t.id),
      }))
      .sort((a, b) => {
        const aTime = a.nextRunEstimate ? new Date(a.nextRunEstimate).getTime() : Infinity;
        const bTime = b.nextRunEstimate ? new Date(b.nextRunEstimate).getTime() : Infinity;
        return aTime - bTime;
      });

    return {
      running: this._running,
      tickMs: this._tickMs,
      totalTasks: this._tasks.length,
      enabledTasks: running.length,
      disabledTasks: disabled.length,
      inFlight,
      historyCount: this._history.length,
      uptime: this._uptime ? Date.now() - this._uptime : 0,
      nextRuns: nextRuns.slice(0, 20),
    };
  }

  // ── Persistence ───────────────────────────────────────────────────────────

  _load() {
    try {
      if (fs.existsSync(TASKS_FILE)) {
        const raw = fs.readFileSync(TASKS_FILE, 'utf-8');
        this._tasks = JSON.parse(raw);
        if (!Array.isArray(this._tasks)) this._tasks = [];
        // Ensure all tasks have required fields
        this._tasks = this._tasks.map(t => ({
          ...t,
          options: { ...defaultOptions(), ...safeObj(t.options) },
          stats: { ...defaultStats(), ...safeObj(t.stats) },
          action: { ...defaultAction(), ...safeObj(t.action) },
          trigger: { ...defaultTrigger('cron'), ...safeObj(t.trigger) },
        }));
      }
    } catch (e) {
      console.error('  [scheduler] Failed to load tasks:', e.message);
      this._tasks = [];
    }

    try {
      if (fs.existsSync(HISTORY_FILE)) {
        const raw = fs.readFileSync(HISTORY_FILE, 'utf-8');
        this._history = JSON.parse(raw);
        if (!Array.isArray(this._history)) this._history = [];
      }
    } catch (e) {
      console.error('  [scheduler] Failed to load history:', e.message);
      this._history = [];
    }
  }

  _save() {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(TASKS_FILE, JSON.stringify(this._tasks, null, 2), 'utf-8');
    } catch (e) {
      console.error('  [scheduler] Failed to save tasks:', e.message);
    }

    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      // Trim history before saving
      this._trimHistory();
      fs.writeFileSync(HISTORY_FILE, JSON.stringify(this._history, null, 2), 'utf-8');
    } catch (e) {
      console.error('  [scheduler] Failed to save history:', e.message);
    }
  }

  _trimHistory() {
    // Keep at most MAX_HISTORY_PER_TASK entries per task
    const grouped = {};
    for (const entry of this._history) {
      if (!grouped[entry.taskId]) grouped[entry.taskId] = [];
      grouped[entry.taskId].push(entry);
    }
    const kept = [];
    for (const [taskId, entries] of Object.entries(grouped)) {
      entries.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
      kept.push(...entries.slice(0, MAX_HISTORY_PER_TASK));
    }
    this._history = kept;
  }

  // ── Tick / Scheduling loop ───────────────────────────────────────────────

  _scheduleTick() {
    if (!this._running) return;
    this._timer = setTimeout(() => this._tick(), this._tickMs);
    if (this._timer && typeof this._timer.unref === 'function') this._timer.unref();
  }

  _tick() {
    if (!this._running) return;

    const now = new Date();
    const tickStart = Date.now();

    // Find due tasks
    const due = this._tasks.filter(t => this._isTaskDue(t, now));

    for (const task of due) {
      // Check concurrency policy
      if (this._inFlight.has(task.id)) {
        if (task.options.concurrency === 'skip') {
          this._addHistory({
            taskId: task.id,
            taskName: task.name,
            triggerType: task.trigger.type,
            startedAt: nowISO(),
            completedAt: nowISO(),
            durationMs: 0,
            result: 'skipped',
            response: null,
            error: 'Already running (concurrency=skip)',
            tokens: null,
            cost: null,
            model: null,
            provider: null,
            sessionId: null,
          });
          continue;
        }
        if (task.options.concurrency === 'queue') {
          this._nextTickTasks.add(task.id);
          continue;
        }
        // 'allow': just run anyway (not recommended but permitted)
      }

      // Launch task execution (async, do not await — fire and track)
      this._executeTask(task, 'scheduled').catch(err => {
        console.error(`  [scheduler] Task "${task.name}" execution error:`, err.message);
      });
    }

    // Process queued tasks from previous tick
    for (const taskId of this._nextTickTasks) {
      if (!this._inFlight.has(taskId)) {
        const task = this._tasks.find(t => t.id === taskId);
        if (task) {
          this._executeTask(task, 'scheduled').catch(err => {
            console.error(`  [scheduler] Queued task "${task.name}" error:`, err.message);
          });
        }
      }
    }
    this._nextTickTasks.clear();

    // Schedule next tick — compensate for tick processing time
    const elapsed = Date.now() - tickStart;
    const nextDelay = Math.max(1000, this._tickMs - elapsed);
    this._timer = setTimeout(() => this._tick(), nextDelay);
    if (this._timer && typeof this._timer.unref === 'function') this._timer.unref();
  }

  /**
   * Check if a task is due to run at the given time.
   */
  _isTaskDue(task, now = new Date()) {
    if (!task.enabled) return false;
    const { trigger } = task;

    switch (trigger.type) {
      case 'cron': {
        if (!trigger.cron) return false;
        try {
          return matchCron(trigger.cron, now);
        } catch (e) {
          console.warn(`  [scheduler] Invalid cron for task "${task.name}": ${e.message}`);
          return false;
        }
      }

      case 'interval': {
        if (!trigger.intervalMs || trigger.intervalMs < 1000) return false;
        if (!task.stats.lastRunAt) return true; // never run — due now
        const lastRun = new Date(task.stats.lastRunAt).getTime();
        return (now.getTime() - lastRun) >= trigger.intervalMs;
      }

      case 'at': {
        if (!trigger.at) return false;
        const target = new Date(trigger.at).getTime();
        // Has the target time passed AND we haven't run yet (or it's a recurring at)
        if (now.getTime() < target) return false;
        // Only run once: after first run, disable
        if (task.stats.lastRunAt) return false; // already ran
        return true;
      }

      case 'webhook':
        // Webhook tasks only trigger via HTTP, never by tick
        return false;

      default:
        return false;
    }
  }

  /**
   * Estimate the next run time for display purposes.
   * Returns an ISO string or null if not determinable.
   */
  _estimateNextRun(task) {
    if (!task.enabled) return null;
    const now = Date.now();

    switch (task.trigger.type) {
      case 'cron': {
        if (!task.trigger.cron) return null;
        // Check the next 525600 minutes (1 year) for a match
        const start = new Date(now);
        // Start checking from the next minute
        start.setSeconds(0, 0);
        start.setMinutes(start.getMinutes() + 1);
        for (let i = 0; i < 525600; i++) {
          const check = new Date(start.getTime() + i * 60000);
          try {
            if (matchCron(task.trigger.cron, check)) {
              return check.toISOString();
            }
          } catch { return null; }
        }
        return null;
      }
      case 'interval': {
        if (!task.trigger.intervalMs) return null;
        if (!task.stats.lastRunAt) return nowISO(); // due now
        return new Date(new Date(task.stats.lastRunAt).getTime() + task.trigger.intervalMs).toISOString();
      }
      case 'at': {
        if (!task.trigger.at) return null;
        if (task.stats.lastRunAt) return null; // already ran
        return task.trigger.at;
      }
      default:
        return null;
    }
  }

  // ── Task execution ───────────────────────────────────────────────────────

  /**
   * Execute a task's action through the engine.
   * @param {object} task
   * @param {string} triggerType — 'scheduled' | 'manual' | 'webhook'
   * @returns {Promise<object>} execution result
   */
  async _executeTask(task, triggerType = 'scheduled') {
    if (this._inFlight.size >= MAX_CONCURRENT_TASKS) {
      console.warn(`  [scheduler] Max concurrent tasks (${MAX_CONCURRENT_TASKS}) reached, skipping "${task.name}"`);
      return { result: 'skipped', error: 'Too many concurrent tasks' };
    }

    // Do not allow re-execution if already in flight (concurrency check)
    if (this._inFlight.has(task.id)) {
      if (task.options.concurrency === 'skip' || task.options.concurrency === 'queue') {
        if (triggerType !== 'manual') {
          return { result: 'skipped', error: `Task already running (concurrency=${task.options.concurrency})` };
        }
        // manual trigger overrides skip/queue concurrency
      }
    }

    const startedAt = nowISO();
    const startMs = Date.now();
    let result = 'failure';
    let errorMessage = null;
    let responseText = null;
    let sessionId = null;
    let usedModel = null;
    let usedProvider = null;
    let tokens = null;
    let cost = null;

    this.emit('task:executing', { id: task.id, name: task.name, triggerType });

    // Mark in-flight
    const execPromise = this._doExecute(task, startedAt, startMs);
    this._inFlight.set(task.id, execPromise);

    try {
      const output = await execPromise;
      result = output.result;
      errorMessage = output.error;
      responseText = output.response;
      sessionId = output.sessionId;
      usedModel = output.model;
      usedProvider = output.provider;
      tokens = output.tokens;
      cost = output.cost;
    } catch (e) {
      result = 'failure';
      errorMessage = e.message;
    } finally {
      this._inFlight.delete(task.id);
    }

    const durationMs = Date.now() - startMs;

    // Update task stats
    const taskRef = this._tasks.find(t => t.id === task.id);
    if (taskRef) {
      taskRef.stats.runCount++;
      taskRef.stats.lastRunAt = startedAt;
      taskRef.stats.lastResult = result;
      taskRef.stats.lastDurationMs = durationMs;
      if (result === 'success') {
        taskRef.stats.successCount++;
        taskRef.stats.lastError = null;
      } else {
        taskRef.stats.failureCount++;
        taskRef.stats.lastError = errorMessage;
      }

      // For 'at' tasks that completed successfully, auto-disable
      if (taskRef.trigger.type === 'at') {
        taskRef.enabled = false;
      }

      taskRef.updatedAt = nowISO();
      this._save();
    }

    // Save history
    const historyEntry = {
      id: generateId(),
      taskId: task.id,
      taskName: task.name,
      triggerType,
      startedAt,
      completedAt: nowISO(),
      durationMs,
      result,
      response: responseText ? responseText.substring(0, 5000) : null,
      error: errorMessage,
      tokens,
      cost,
      model: usedModel,
      provider: usedProvider,
      sessionId,
    };
    this._addHistory(historyEntry);

    if (result === 'success') {
      this.emit('task:completed', { id: task.id, name: task.name, durationMs, sessionId });
    } else {
      this.emit('task:failed', { id: task.id, name: task.name, error: errorMessage });
    }

    return { result, error: errorMessage, response: responseText, sessionId, durationMs };
  }

  /**
   * Actually execute the prompt against the engine.
   * Separated so retry logic can wrap it.
   */
  async _doExecute(task, startedAt, startMs) {
    const engine = this._getEngine();
    if (!engine || !engine.isReady) {
      throw new Error('Engine not ready — cannot execute task');
    }

    const { action } = task;
    const timeoutMs = task.options.timeoutMs || DEFAULT_TIMEOUT_MS;

    const options = {
      agent: action.agent || null,
      model: action.model || null,
      provider: action.provider || null,
      apiKey: action.apiKey || null,
    };

    // Workspace handling: if task has custom workspace, pass it through
    if (action.workspace) {
      options.workspace = action.workspace;
    }

    // Session: use existing or let engine create new
    const sessionId = action.sessionId || null;

    // Attempt execution with retries
    let lastError = null;
    const maxAttempts = Math.max(1, (task.options.maxRetries || 0) + 1);
    const retryDelay = task.options.retryDelayMs || 10000;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (attempt > 1) {
        console.log(`  [scheduler] Retry ${attempt - 1}/${task.options.maxRetries} for "${task.name}"...`);
        await new Promise(r => setTimeout(r, retryDelay));
      }

      try {
        // Timeout wrapper
        const result = await this._runWithTimeout(
          () => engine.runPrompt(sessionId, action.prompt, options, null),
          timeoutMs
        );

        return {
          result: result.success ? 'success' : 'failure',
          error: result.error || null,
          response: result.response || null,
          sessionId: result.sessionId || null,
          model: result.model || null,
          provider: result.provider || null,
          tokens: result.tokens || null,
          cost: result.cost || null,
        };
      } catch (e) {
        lastError = e.message || String(e);
        if (e.name === 'TimeoutError' || e.message?.includes('timeout')) {
          lastError = `Execution timed out after ${timeoutMs}ms`;
          break; // don't retry timeouts
        }
        console.warn(`  [scheduler] Attempt ${attempt}/${maxAttempts} for "${task.name}" failed: ${lastError}`);
      }
    }

    throw new Error(lastError || 'Execution failed after all retries');
  }

  /**
   * Run a promise with a timeout.
   */
  _runWithTimeout(fn, ms) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Error(`Task execution timed out after ${ms}ms`);
        err.name = 'TimeoutError';
        reject(err);
      }, ms);

      fn().then(
        (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  // ── History helper ───────────────────────────────────────────────────────

  _addHistory(entry) {
    this._history.push(entry);
    this._trimHistory();
    // Persist history to disk — save every entry for reliability
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(HISTORY_FILE, JSON.stringify(this._history, null, 2), 'utf-8');
    } catch (e) {
      console.error('  [scheduler] Failed to save history:', e.message);
    }
  }

  // ── Validation & normalization ───────────────────────────────────────────

  _validateCreate(spec) {
    if (!spec || typeof spec !== 'object') {
      throw new Error('Task specification is required');
    }
    if (!spec.name || !safeString(spec.name)) {
      throw new Error('Task name is required');
    }
    if (!spec.action || typeof spec.action !== 'object') {
      throw new Error('Task action is required');
    }
    if (!spec.action.prompt || !safeString(spec.action.prompt)) {
      throw new Error('Task action.prompt is required');
    }
  }

  _normalizeTrigger(trigger) {
    const base = { ...trigger };

    // Type inference from available fields
    if (!base.type) {
      if (base.cron) base.type = 'cron';
      else if (base.intervalMs) base.type = 'interval';
      else if (base.at) base.type = 'at';
      else if (base.webhookToken) base.type = 'webhook';
      else base.type = 'cron';
    }

    // Validate known types
    const validTypes = ['cron', 'interval', 'at', 'webhook'];
    if (!validTypes.includes(base.type)) {
      throw new Error(`Invalid trigger type "${base.type}". Valid: ${validTypes.join(', ')}`);
    }

    // Type-specific validation
    switch (base.type) {
      case 'cron':
        if (!base.cron) base.cron = '0 * * * *';
        // Validate the cron expression is syntactically valid
        try {
          const fields = base.cron.trim().split(/\s+/);
          if (fields.length !== 5) {
            throw new Error(`Expected 5 fields, got ${fields.length}`);
          }
          // Try parsing each field — validate each produces at least one value
          const fieldRanges = [
            { name: 'minute', field: fields[0], min: 0, max: 59 },
            { name: 'hour', field: fields[1], min: 0, max: 23 },
            { name: 'day-of-month', field: fields[2], min: 1, max: 31 },
            { name: 'month', field: fields[3], min: 1, max: 12 },
            { name: 'day-of-week', field: fields[4], min: 0, max: 6 },
          ];
          for (const { name, field, min, max } of fieldRanges) {
            if (field.trim() === '*') continue;
            const result = parseCronField(field, min, max);
            if (result.size === 0) {
              throw new Error(`"${name}" field "${field}" produced no matching values (range: ${min}-${max})`);
            }
          }
        } catch (e) {
          throw new Error(`Invalid cron expression "${base.cron}": ${e.message}`);
        }
        break;

      case 'interval':
        if (!base.intervalMs || base.intervalMs < 1000) {
          base.intervalMs = 3600000; // default 1h
        }
        break;

      case 'at':
        if (!base.at) {
          base.at = new Date(Date.now() + 86400000).toISOString(); // default tomorrow
        } else {
          const ts = new Date(base.at).getTime();
          if (isNaN(ts)) {
            throw new Error(`Invalid "at" datetime: "${base.at}"`);
          }
        }
        break;

      case 'webhook':
        if (!base.webhookToken) {
          base.webhookToken = generateWebhookToken();
        }
        break;
    }

    return base;
  }

  _normalizeAction(action) {
    const base = { ...defaultAction(), ...action };
    base.type = base.type || 'prompt';
    base.prompt = safeString(base.prompt);
    base.agent = base.agent || null;
    base.model = base.model || null;
    base.provider = base.provider || null;
    base.apiKey = base.apiKey || null;
    base.workspace = base.workspace || null;
    base.sessionId = base.sessionId || null;
    return base;
  }

  // ── Clone helper (prevents external mutation) ────────────────────────────

  _cloneTask(task) {
    return JSON.parse(JSON.stringify(task));
  }
}

// ─── Exports ──────────────────────────────────────────────────────────────────

module.exports = {
  TaskScheduler,
  matchCron,
  parseCronField,
  generateId,
  generateWebhookToken,
};
