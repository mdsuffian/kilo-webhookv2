/**
 * Tool System — Agentic file ops, search, and shell execution.
 * All paths are resolved relative to the configured workspace directory.
 */

const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

let workspaceDir = process.cwd();

function setWorkspace(dir) {
  if (dir && fs.existsSync(dir)) {
    workspaceDir = path.resolve(dir);
  }
}

function getWorkspace() {
  return workspaceDir;
}

function resolvePath(filePath) {
  const resolved = path.resolve(workspaceDir, filePath);
  // Security: ensure the resolved path is within the workspace
  if (!resolved.startsWith(workspaceDir + path.sep) && resolved !== workspaceDir) {
    throw new Error(`Access denied: path escapes workspace (${filePath})`);
  }
  return resolved;
}

// ─── Tool Definitions (OpenAI function calling format) ────────────────────────

const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read file from workspace. Returns contents with line numbers.',
      parameters: {
        type: 'object',
        properties: {
          filePath: { type: 'string' },
          offset:   { type: 'integer' },
          limit:    { type: 'integer' },
        },
        required: ['filePath'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file. Use for new files; use edit_file for changes to existing files.',
      parameters: {
        type: 'object',
        properties: {
          filePath: { type: 'string' },
          content:  { type: 'string' },
        },
        required: ['filePath', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace oldString with newString in a file. Exact match required (whitespace/indentation). Set replaceAll=true for all occurrences.',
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
      description: 'Find files by glob pattern. Supports ** for recursive.',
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
          include: { type: 'string' },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'bash',
      description: 'Execute shell command. For git, npm, node, python, tests, build commands.',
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
      description: 'Fetch content from a URL. Use for API documentation, package version checks, or error message investigation.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'playwright',
      description: 'Run Playwright browser automation scripts using the existing Chrome/Edge browser session via CDP (Chrome DevTools Protocol). Connects to YOUR browser at http://localhost:9222 — shares your cookies, logins, extensions, and open tabs. Use for: fill forms, click elements, extract data, navigate pages, take screenshots, automate web apps. The code runs as a Node.js ES module with playwright already imported. The browser must be running with --remote-debugging-port=9222 flag.',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'JavaScript code to execute. Runs inside an async function. Has access to: chromium (from playwright), and a pre-connected browser instance (or connect yourself). Example: "const browser = await chromium.connectOverCDP(\'http://localhost:9222\'); const page = browser.contexts()[0].pages()[0]; await page.goto(\'https://example.com\'); console.log(await page.title()); await browser.close();"' },
          cdpUrl: { type: 'string', description: 'CDP endpoint URL. Default: http://localhost:9222' },
        },
        required: ['code'],
      },
    },
  },
];

// ─── Tool Implementations ─────────────────────────────────────────────────────

async function read_file({ filePath, offset = 1, limit = 500 }) {
  const fullPath = resolvePath(filePath);
  if (!fs.existsSync(fullPath)) return { error: `File not found: ${filePath}` };
  if (fs.statSync(fullPath).isDirectory()) {
    // List directory instead
    const entries = fs.readdirSync(fullPath, { withFileTypes: true });
    return {
      type: 'directory',
      path: filePath,
      entries: entries.map(e => ({
        name: e.name,
        type: e.isDirectory() ? 'dir' : 'file',
      })),
    };
  }
  const content = fs.readFileSync(fullPath, 'utf-8');
  const lines = content.split('\n');
  const totalLines = lines.length;
  const start = Math.max(0, offset - 1);
  const end = Math.min(start + limit, totalLines);
  const selected = lines.slice(start, end);
  return {
    type: 'file',
    path: filePath,
    totalLines,
    offset: start + 1,
    limit: selected.length,
    content: selected.map((line, i) => `${start + i + 1}: ${line}`).join('\n'),
  };
}

async function write_file({ filePath, content }) {
  const fullPath = resolvePath(filePath);
  const dir = path.dirname(fullPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf-8');
  return {
    success: true,
    path: filePath,
    size: Buffer.byteLength(content, 'utf-8'),
    message: `File written: ${filePath} (${Buffer.byteLength(content, 'utf-8')} bytes)`,
  };
}

async function edit_file({ filePath, oldString, newString, replaceAll = false }) {
  const fullPath = resolvePath(filePath);
  if (!fs.existsSync(fullPath)) return { error: `File not found: ${filePath}` };
  let content = fs.readFileSync(fullPath, 'utf-8');
  const count = (content.match(new RegExp(oldString.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
  if (count === 0) return { error: `oldString not found in ${filePath}. Check exact whitespace/indentation.` };
  if (count > 1 && !replaceAll) return { error: `Found ${count} occurrences of oldString in ${filePath}. Set replaceAll=true to replace all, or provide more surrounding context to make it unique.` };
  if (replaceAll) {
    content = content.split(oldString).join(newString);
  } else {
    content = content.replace(oldString, newString);
  }
  fs.writeFileSync(fullPath, content, 'utf-8');
  return {
    success: true,
    path: filePath,
    occurrences: replaceAll ? count : 1,
    message: `Replaced ${replaceAll ? count : 1} occurrence(s) in ${filePath}`,
  };
}

async function list_dir({ dirPath }) {
  const fullPath = resolvePath(dirPath || '.');
  if (!fs.existsSync(fullPath)) return { error: `Directory not found: ${dirPath}` };
  if (!fs.statSync(fullPath).isDirectory()) return { error: `Not a directory: ${dirPath}` };
  const entries = fs.readdirSync(fullPath, { withFileTypes: true });
  const items = entries
    .filter(e => !e.name.startsWith('.') || e.name === '.kilo' || e.name === '.env' || e.name === '.gitignore')
    .map(e => ({
      name: e.name,
      type: e.isDirectory() ? 'dir' : 'file',
      size: e.isFile() ? fs.statSync(path.join(fullPath, e.name)).size : undefined,
    }));
  return {
    path: dirPath || '.',
    entries: items,
  };
}

async function glob_fn({ pattern, searchPath }) {
  const cwd = searchPath ? resolvePath(searchPath) : workspaceDir;
  const results = [];
  try {
    walkSync(cwd, pattern, results, cwd);
  } catch (e) {
    return { error: `Search failed: ${e.message}`, pattern, searchPath };
  }
  return {
    pattern,
    searchPath: searchPath || '.',
    matches: results.slice(0, 200).map(r => path.relative(workspaceDir, r)),
    count: results.length,
  };
}

function walkSync(dir, pattern, results, baseDir) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSync(fullPath, pattern, results, baseDir);
    } else {
      const relPath = path.relative(baseDir, fullPath);
      if (matchGlob(relPath, pattern)) {
        results.push(fullPath);
      }
    }
  }
}

function matchGlob(filePath, pattern) {
  // Convert glob to regex
  let regexStr = '^';
  let i = 0;
  while (i < pattern.length) {
    if (pattern[i] === '*' && pattern[i + 1] === '*') {
      // ** matches anything including /
      if (pattern[i + 2] === '/' || i + 2 >= pattern.length) {
        regexStr += '.*';
        i += (pattern[i + 2] === '/' ? 3 : 2);
      } else {
        regexStr += '[^/]*';
        i++;
      }
    } else if (pattern[i] === '*') {
      regexStr += '[^/]*';
      i++;
    } else if (pattern[i] === '?') {
      regexStr += '[^/]';
      i++;
    } else {
      regexStr += pattern[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i++;
    }
  }
  regexStr += '$';
  return new RegExp(regexStr).test(filePath);
}

async function grep_fn({ pattern, searchPath, include }) {
  const cwd = searchPath ? resolvePath(searchPath) : workspaceDir;
  const results = [];
  try {
    grepWalk(cwd, pattern, include, results, workspaceDir);
  } catch (e) {
    return { error: `Search failed: ${e.message}`, pattern, searchPath };
  }
  return {
    pattern,
    searchPath: searchPath || '.',
    include: include || '*',
    matches: results.slice(0, 100),
    count: results.length,
  };
}

function grepWalk(dir, pattern, include, results, baseDir) {
  if (!fs.existsSync(dir)) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      grepWalk(fullPath, pattern, include, results, baseDir);
    } else {
      const relPath = path.relative(baseDir, fullPath);
      if (include && !matchGlob(entry.name, include)) continue;
      try {
        const content = fs.readFileSync(fullPath, 'utf-8');
        const lines = content.split('\n');
        const regex = new RegExp(pattern, 'g');
        for (let i = 0; i < lines.length; i++) {
          if (regex.test(lines[i])) {
            results.push({ file: relPath, line: i + 1, content: lines[i].trim().substring(0, 200) });
          }
        }
      } catch {
        // skip binary files
      }
    }
  }
}

async function bash_fn({ command, workdir, description }) {
  const cwd = workdir ? resolvePath(workdir) : workspaceDir;
  return new Promise((resolve) => {
    const timeout = 60000; // 60 second timeout
    const child = exec(command, { cwd, maxBuffer: 1024 * 1024, timeout }, (error, stdout, stderr) => {
      resolve({
        success: !error,
        command,
        workdir: workdir || '.',
        description: description || '',
        stdout: stdout || '',
        stderr: stderr || '',
        exitCode: error ? (error.code || 1) : 0,
        killed: error?.killed || false,
        message: error ? error.message : 'Command completed',
      });
    });
    setTimeout(() => {
      if (child.exitCode === null) child.kill();
    }, timeout);
  });
}

async function webfetch_fn({ url }) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    const text = await res.text();
    return {
      url,
      status: res.status,
      content: text.substring(0, 50000), // truncate
      length: text.length,
    };
  } catch (e) {
    return { url, error: `Fetch failed: ${e.message}` };
  }
}

async function playwright_fn({ code, cdpUrl }) {
  const endpoint = cdpUrl || 'http://localhost:9222';
  const tmpFile = path.join(require('os').tmpdir(), `kilo-playwright-${Date.now()}.mjs`);

  // Wrap user code in a full ESM script with pre-imported chromium
  const script = `import { chromium } from 'playwright';

async function main() {
${code.split('\n').map(line => '  ' + line).join('\n')}
}

main().catch(e => {
  console.error('PLAYWRIGHT_ERROR:', e.message);
  process.exit(1);
});
`;

  try {
    fs.writeFileSync(tmpFile, script, 'utf-8');
  } catch (e) {
    return { error: `Failed to write temp script: ${e.message}`, cdpUrl: endpoint };
  }

  return new Promise((resolve) => {
    const child = exec(`node "${tmpFile}"`, {
      cwd: workspaceDir,
      maxBuffer: 1024 * 1024,
      timeout: 60000,
    }, (error, stdout, stderr) => {
      // Clean up temp file
      try { fs.unlinkSync(tmpFile); } catch {}

      const hasPlaywrightError = stderr.includes('PLAYWRIGHT_ERROR:') || stdout.includes('PLAYWRIGHT_ERROR:');
      resolve({
        success: !error && !hasPlaywrightError,
        cdpUrl: endpoint,
        stdout: stdout || '',
        stderr: stderr || '',
        exitCode: error ? (error.code || 1) : (hasPlaywrightError ? 1 : 0),
        message: error ? error.message : (hasPlaywrightError ? 'Script execution error' : 'Playwright script completed'),
      });
    });

    setTimeout(() => {
      if (child.exitCode === null) {
        child.kill();
        try { fs.unlinkSync(tmpFile); } catch {}
      }
    }, 60000);
  });
}

// ─── Tool Executor ────────────────────────────────────────────────────────────

const TOOL_EXECUTORS = {
  read_file,
  write_file,
  edit_file,
  list_dir,
  glob: glob_fn,
  grep: grep_fn,
  bash: bash_fn,
  webfetch: webfetch_fn,
  playwright: playwright_fn,
};

async function executeTool(toolName, args) {
  const executor = TOOL_EXECUTORS[toolName];
  if (!executor) return { error: `Unknown tool: ${toolName}` };
  try {
    const result = await executor(args);
    return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  } catch (e) {
    return JSON.stringify({ error: e.message, tool: toolName });
  }
}

module.exports = {
  setWorkspace,
  getWorkspace,
  TOOL_DEFINITIONS,
  executeTool,
};
