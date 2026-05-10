#!/usr/bin/env node

/**
 * Kilo Webhook Scheduler CLI
 * ============================
 * Command-line interface for managing scheduled AI agent tasks.
 * All commands communicate with the Kilo Webhook REST API.
 *
 * Usage:
 *   node scheduler-cli.js list                              List all tasks
 *   node scheduler-cli.js get <id>                          Get task details
 *   node scheduler-cli.js create <file.json>                Create task from JSON file
 *   node scheduler-cli.js update <id> <file.json>           Update task from JSON file
 *   node scheduler-cli.js delete <id>                       Delete a task
 *   node scheduler-cli.js trigger <id>                      Manually trigger a task
 *   node scheduler-cli.js enable <id>                       Enable a task
 *   node scheduler-cli.js disable <id>                      Disable a task
 *   node scheduler-cli.js history [taskId]                  Show execution history
 *   node scheduler-cli.js status                            Scheduler status
 *   node scheduler-cli.js webhook <id>                      Show webhook URL for a task
 *
 * Options:
 *   --base <url>    Base URL (default: http://localhost:3000)
 *   --json          Output raw JSON
 *   --pretty        Pretty-print JSON (default for --json)
 *
 * Examples:
 *   node scheduler-cli.js list --pretty
 *   node scheduler-cli.js create my-task.json
 *   node scheduler-cli.js trigger abc-123
 *   node scheduler-cli.js history --json
 *   node scheduler-cli.js status
 */

const BASE_URL = process.env.KILO_WEBHOOK_URL || 'http://localhost:3000';

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function api(path, method = 'GET', body = null) {
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
  if (body) opts.body = JSON.stringify(body);
  const url = `${BASE_URL}/api/scheduler${path}`;
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}: ${res.statusText}`);
  }
  return data;
}

function print(data, rawJson, pretty) {
  if (rawJson) {
    console.log(JSON.stringify(data, null, pretty ? 2 : undefined));
    return;
  }
  // Let the command handler print formatted output
  return 'formatted';
}

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString();
}

function formatDuration(ms) {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3600000) return `${Math.floor(ms / 60000)}m ${Math.floor((ms % 60000) / 1000)}s`;
  return `${(ms / 3600000).toFixed(1)}h`;
}

function formatTrigger(trigger) {
  switch (trigger.type) {
    case 'cron': return `cron: ${trigger.cron}`;
    case 'interval': return `every ${formatDuration(trigger.intervalMs)}`;
    case 'at': return `at ${formatDate(trigger.at)}`;
    case 'webhook': return 'webhook';
    default: return trigger.type;
  }
}

// ─── Command handlers ─────────────────────────────────────────────────────────

async function cmdList(rawJson) {
  const data = await api('/tasks');
  if (rawJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  if (data.tasks.length === 0) {
    console.log('No scheduled tasks.');
    return;
  }
  console.log(`\n  ${'ID'.padEnd(38)} ${'NAME'.padEnd(30)} ${'TRIGGER'.padEnd(25)} ${'ENABLED'.padEnd(8)} ${'RUNS'.padEnd(6)} ${'LAST RUN'}`);
  console.log('  ' + '─'.repeat(130));
  for (const t of data.tasks) {
    const id = t.id.substring(0, 8) + '…';
    const name = t.name.length > 28 ? t.name.substring(0, 25) + '…' : t.name;
    const trigger = formatTrigger(t.trigger).padEnd(25);
    const enabled = t.enabled ? '✓' : '✗';
    const runs = String(t.stats.runCount || 0).padEnd(6);
    const lastRun = t.stats.lastRunAt ? formatDate(t.stats.lastRunAt) : '—';
    console.log(`  ${id.padEnd(38)} ${name.padEnd(30)} ${trigger} ${enabled.padEnd(8)} ${runs} ${lastRun}`);
  }
  console.log(`\n  Total: ${data.count} tasks\n`);
}

async function cmdGet(id, rawJson) {
  const data = await api(`/tasks/${id}`);
  if (rawJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log('');
  console.log(`  ID:          ${data.id}`);
  console.log(`  Name:        ${data.name}`);
  console.log(`  Description: ${data.description || '—'}`);
  console.log(`  Enabled:     ${data.enabled ? 'Yes' : 'No'}`);
  console.log(`  Created:     ${formatDate(data.createdAt)}`);
  console.log(`  Updated:     ${formatDate(data.updatedAt)}`);
  console.log('');
  console.log('  ── Trigger ──');
  console.log(`  Type:        ${data.trigger.type}`);
  if (data.trigger.cron) console.log(`  Cron:        ${data.trigger.cron}`);
  if (data.trigger.intervalMs) console.log(`  Interval:    ${formatDuration(data.trigger.intervalMs)}`);
  if (data.trigger.at) console.log(`  At:          ${formatDate(data.trigger.at)}`);
  if (data.trigger.webhookToken) console.log(`  Webhook:     POST /api/scheduler/hook/${data.trigger.webhookToken}`);
  console.log('');
  console.log('  ── Action ──');
  console.log(`  Type:        ${data.action.type}`);
  console.log(`  Prompt:      ${data.action.prompt.substring(0, 100)}${data.action.prompt.length > 100 ? '…' : ''}`);
  if (data.action.agent) console.log(`  Agent:       ${data.action.agent}`);
  if (data.action.model) console.log(`  Model:       ${data.action.model}`);
  if (data.action.provider) console.log(`  Provider:    ${data.action.provider}`);
  if (data.action.workspace) console.log(`  Workspace:   ${data.action.workspace}`);
  if (data.action.sessionId) console.log(`  Session:     ${data.action.sessionId}`);
  console.log('');
  console.log('  ── Options ──');
  console.log(`  Max Retries: ${data.options.maxRetries}`);
  console.log(`  Timeout:     ${formatDuration(data.options.timeoutMs)}`);
  console.log(`  Concurrency: ${data.options.concurrency}`);
  console.log(`  Tags:        ${(data.options.tags || []).join(', ') || '—'}`);
  console.log('');
  console.log('  ── Stats ──');
  console.log(`  Runs:        ${data.stats.runCount} (${data.stats.successCount} ok, ${data.stats.failureCount} failed)`);
  console.log(`  Last Run:    ${formatDate(data.stats.lastRunAt)}`);
  console.log(`  Last Result: ${data.stats.lastResult || '—'}`);
  console.log(`  Last Error:  ${data.stats.lastError || '—'}`);
  console.log(`  Duration:    ${data.stats.lastDurationMs ? formatDuration(data.stats.lastDurationMs) : '—'}`);
  console.log('');
}

async function cmdCreate(jsonFile, rawJson) {
  const fs = require('fs');
  let spec;
  try {
    const content = fs.readFileSync(jsonFile, 'utf-8');
    spec = JSON.parse(content);
  } catch (e) {
    console.error(`Error reading ${jsonFile}: ${e.message}`);
    process.exit(1);
  }

  const data = await api('/tasks', 'POST', spec);
  if (rawJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(`\n  ✓ Task created: ${data.name} (${data.id})`);
  if (data.trigger.type === 'webhook') {
    console.log(`  Webhook URL:  POST ${BASE_URL}/api/scheduler/hook/${data.trigger.webhookToken}`);
  }
  console.log('');
}

async function cmdUpdate(id, jsonFile, rawJson) {
  const fs = require('fs');
  let spec;
  try {
    const content = fs.readFileSync(jsonFile, 'utf-8');
    spec = JSON.parse(content);
  } catch (e) {
    console.error(`Error reading ${jsonFile}: ${e.message}`);
    process.exit(1);
  }
  const data = await api(`/tasks/${id}`, 'PATCH', spec);
  if (rawJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(`\n  ✓ Task updated: ${data.name} (${data.id})\n`);
}

async function cmdDelete(id, rawJson) {
  const data = await api(`/tasks/${id}`, 'DELETE');
  if (rawJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(`\n  ✓ Task deleted: ${id}\n`);
}

async function cmdTrigger(id, rawJson) {
  const data = await api(`/tasks/${id}/trigger`, 'POST');
  if (rawJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(`\n  ✓ Task triggered: ${id}`);
  console.log(`  Result: ${data.result}`);
  if (data.durationMs) console.log(`  Duration: ${formatDuration(data.durationMs)}`);
  if (data.error) console.log(`  Error: ${data.error}`);
  if (data.response) console.log(`  Response: ${data.response.substring(0, 200)}${data.response.length > 200 ? '…' : ''}`);
  console.log('');
}

async function cmdEnable(id, rawJson) {
  const data = await api(`/tasks/${id}/enable`, 'POST');
  if (rawJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(`\n  ✓ Task enabled: ${data.name}\n`);
}

async function cmdDisable(id, rawJson) {
  const data = await api(`/tasks/${id}/disable`, 'POST');
  if (rawJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(`\n  ✓ Task disabled: ${data.name}\n`);
}

async function cmdHistory(taskId, rawJson) {
  const path = taskId ? `/history/${taskId}` : '/history';
  const data = await api(path);
  if (rawJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  if (data.history.length === 0) {
    console.log('No execution history.');
    return;
  }
  console.log(`\n  ${'TIME'.padEnd(22)} ${'TASK'.padEnd(30)} ${'RESULT'.padEnd(10)} ${'DURATION'.padEnd(10)} ${'TRIGGER'.padEnd(12)}`);
  console.log('  ' + '─'.repeat(90));
  for (const h of data.history) {
    const time = formatDate(h.startedAt).padEnd(22);
    const name = (h.taskName || '').length > 27 ? (h.taskName || '').substring(0, 24) + '…' : (h.taskName || '');
    const result = (h.result || '—').padEnd(10);
    const dur = formatDuration(h.durationMs).padEnd(10);
    const trigger = (h.triggerType || '—').padEnd(12);
    console.log(`  ${time} ${name.padEnd(30)} ${result} ${dur} ${trigger}`);
  }
  console.log(`\n  Total: ${data.count} entries\n`);
}

async function cmdStatus(rawJson) {
  const data = await api('/status');
  if (rawJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log('');
  console.log(`  Scheduler:   ${data.running ? '✓ Running' : '✗ Stopped'}`);
  console.log(`  Tick Rate:   ${formatDuration(data.tickMs)}`);
  console.log(`  Total Tasks: ${data.totalTasks} (${data.enabledTasks} enabled, ${data.disabledTasks} disabled)`);
  console.log(`  In Flight:   ${data.inFlight}`);
  console.log(`  Uptime:      ${formatDuration(data.uptime)}`);
  console.log('');
  if (data.nextRuns.length > 0) {
    console.log('  ── Upcoming Runs ──');
    console.log(`  ${'NAME'.padEnd(30)} ${'TRIGGER'.padEnd(20)} ${'NEXT RUN'.padEnd(22)} ${'LAST'.padEnd(8)}`);
    console.log('  ' + '─'.repeat(80));
    for (const r of data.nextRuns) {
      const name = r.name.length > 27 ? r.name.substring(0, 24) + '…' : r.name;
      const trigger = r.triggerType.padEnd(20);
      const next = r.nextRunEstimate ? formatDate(r.nextRunEstimate) : '—';
      const last = r.lastResult || '—';
      console.log(`  ${name.padEnd(30)} ${trigger} ${next.padEnd(22)} ${last.padEnd(8)}`);
    }
    console.log('');
  }
}

async function cmdWebhook(id, rawJson) {
  const data = await api(`/tasks/${id}`);
  if (data.trigger.type !== 'webhook') {
    console.log(`\n  ✗ Task "${data.name}" is not a webhook-triggered task.\n`);
    return;
  }
  const url = `${BASE_URL}/api/scheduler/hook/${data.trigger.webhookToken}`;
  if (rawJson) {
    console.log(JSON.stringify({ id: data.id, name: data.name, webhookUrl: url, token: data.trigger.webhookToken }, null, 2));
    return;
  }
  console.log('');
  console.log(`  Task:        ${data.name}`);
  console.log(`  Webhook URL: POST ${url}`);
  console.log(`  Token:       ${data.trigger.webhookToken}`);
  console.log('');
  console.log('  To trigger this task from anywhere:');
  console.log('');
  console.log(`    curl -X POST ${url} -H "Content-Type: application/json" -d '{}'`);
  console.log('');
}

// ─── Help ─────────────────────────────────────────────────────────────────────

function showHelp() {
  console.log(`
Kilo Webhook Scheduler CLI — Manage AI agent scheduled tasks.

Usage:
  node scheduler-cli.js <command> [args] [options]

Commands:
  list                          List all scheduled tasks
  get <id>                      Get task details
  create <file.json>            Create a task from a JSON file
  update <id> <file.json>       Update a task from a JSON file
  delete <id>                   Delete a task
  trigger <id>                  Manually trigger a task now
  enable <id>                   Enable a task
  disable <id>                  Disable a task
  history [taskId]              Show execution history
  status                        Show scheduler status
  webhook <id>                  Show webhook URL for a task
  help                          Show this help

Options:
  --base <url>      Kilo Webhook base URL (default: http://localhost:3000)
  --json            Output raw JSON
  --pretty          Pretty-print JSON output (implied by --json)

Environment:
  KILO_WEBHOOK_URL  Base URL override (default: http://localhost:3000)

Examples:
  node scheduler-cli.js list
  node scheduler-cli.js get abc-123 --json
  node scheduler-cli.js create examples/daily-review.json
  node scheduler-cli.js status
`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  let rawJson = false;
  let pretty = false;
  let baseOverride = null;

  // Parse global options
  const filtered = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') { rawJson = true; continue; }
    if (args[i] === '--pretty') { pretty = true; continue; }
    if (args[i] === '--base' && i + 1 < args.length) {
      baseOverride = args[++i];
      process.env.KILO_WEBHOOK_URL = baseOverride;
      continue;
    }
    filtered.push(args[i]);
  }

  const cmd = filtered[0];

  try {
    switch (cmd) {
      case 'list':
      case 'ls':
        await cmdList(rawJson);
        break;

      case 'get':
        if (!filtered[1]) { console.error('Usage: scheduler-cli.js get <id>'); process.exit(1); }
        await cmdGet(filtered[1], rawJson);
        break;

      case 'create':
        if (!filtered[1]) { console.error('Usage: scheduler-cli.js create <file.json>'); process.exit(1); }
        await cmdCreate(filtered[1], rawJson);
        break;

      case 'update':
        if (!filtered[1] || !filtered[2]) { console.error('Usage: scheduler-cli.js update <id> <file.json>'); process.exit(1); }
        await cmdUpdate(filtered[1], filtered[2], rawJson);
        break;

      case 'delete':
      case 'rm':
        if (!filtered[1]) { console.error('Usage: scheduler-cli.js delete <id>'); process.exit(1); }
        await cmdDelete(filtered[1], rawJson);
        break;

      case 'trigger':
        if (!filtered[1]) { console.error('Usage: scheduler-cli.js trigger <id>'); process.exit(1); }
        await cmdTrigger(filtered[1], rawJson);
        break;

      case 'enable':
        if (!filtered[1]) { console.error('Usage: scheduler-cli.js enable <id>'); process.exit(1); }
        await cmdEnable(filtered[1], rawJson);
        break;

      case 'disable':
        if (!filtered[1]) { console.error('Usage: scheduler-cli.js disable <id>'); process.exit(1); }
        await cmdDisable(filtered[1], rawJson);
        break;

      case 'history':
      case 'log':
        await cmdHistory(filtered[1] || null, rawJson);
        break;

      case 'status':
      case 'info':
        await cmdStatus(rawJson);
        break;

      case 'webhook':
      case 'hook':
        if (!filtered[1]) { console.error('Usage: scheduler-cli.js webhook <id>'); process.exit(1); }
        await cmdWebhook(filtered[1], rawJson);
        break;

      case 'help':
      case '--help':
      default:
        showHelp();
        break;
    }
  } catch (e) {
    console.error(`\n  ✗ Error: ${e.message}\n`);
    if (rawJson) {
      console.error(JSON.stringify({ error: e.message }, null, 2));
    }
    process.exit(1);
  }
}

main();
