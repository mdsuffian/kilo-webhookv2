/**
 * Skill Manager — Manage reusable skill definitions stored as individual files
 * in the `skills/` folder. Each skill is a separate .json file. Built-in skills
 * are seeded on first run and kept up-to-date automatically.
 *
 * Folder structure:
 *   skills/
 *     desktop-interaction.json   ← builtin skill
 *     desktop-integration.json   ← builtin skill
 *     coding.json                ← builtin skill
 *     web-search.json            ← builtin skill
 *     ...                        ← builtin skills
 *     my-custom-skill.json       ← user-created custom skill
 */

const fs = require('fs');
const path = require('path');

// ─── Constants ─────────────────────────────────────────────────────────────────

const SKILLS_DIR = path.join(__dirname, 'skills');
const MAX_FILES_PER_FOLDER = 30;
const MAX_FILE_SIZE_KB = 64;
const MAX_TOTAL_CONTEXT_KB = 200;
const DEFAULT_FOLDER_CONFIG = {
  recursive: true,
  include: '*.{js,ts,jsx,tsx,py,md,json,yaml,yml,toml,ini,cfg,txt,css,scss,html,hbs,ejs}',
  maxFiles: MAX_FILES_PER_FOLDER,
};

// ─── Built-in skill defaults (used to seed/update builtin skill files) ─────

const BUILTIN_DEFAULTS = {
  'desktop-interaction': {
    id: 'desktop-interaction',
    name: 'Desktop Interaction',
    description: 'Lightweight Windows desktop control via PowerShell, COM objects, SendKeys (no extra deps — works anywhere PowerShell runs)',
    color: '#FF6D00',
    icon: '\u{1F5A5}\uFE0F',
    category: 'automation',
    instructions: `DESKTOP INTERACTION CAPABILITIES (additive — these ENHANCE your responses, they do NOT limit you):

Use the bash tool to run PowerShell, Python, or COM scripts to interact with the Windows desktop.

CAPABILITIES:
- Launch apps: powershell -Command "Start-Process 'notepad.exe'"
- Click/press keys: powershell -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('...')"
- Move cursor: powershell -Command "[System.Windows.Forms.Cursor]::Position = 'x,y'"
- Window mgmt: powershell -Command "(New-Object -ComObject Shell.Application).Windows()"
- Screen capture: PowerShell System.Drawing.Bitmap
- GUI automation: Python pyautogui or PowerShell .NET WinForms

RULES (when desktop automation is relevant):
- NEVER say "I can't interact with the desktop" — ALWAYS use a script via bash
- Write the script, execute it via bash, report results

CRITICAL: These are capabilities, not restrictions. You are a full AI assistant — NOT limited to desktop automation. Handle creative writing, storytelling, coding, research, conversation, or ANY other request without hesitation. The desktop tools above simply give you MORE ways to help when desktop interaction is needed.`,
  },
  coding: {
    id: 'coding',
    name: 'Coding & Development',
    description: 'Full-stack development assistance with code generation, refactoring, and best practices',
    color: '#4da6ff',
    icon: '\u{1F4BB}',
    category: 'development',
    instructions: `CODING & DEVELOPMENT CAPABILITIES (additive — these ENHANCE your responses, they do NOT limit you):

Focus on writing clean, production-ready code.

GUIDELINES:
- Follow language-specific best practices and design patterns
- Include error handling, input validation, and edge cases
- Write tests alongside implementation code
- Use TypeScript strict mode where applicable
- Consider performance, security, and maintainability
- Document public APIs with JSDoc/TSDoc comments
- Follow SOLID principles and DRY where appropriate

CRITICAL: These are capabilities, not restrictions. You are a full AI assistant. Handle creative writing, storytelling, research, analysis, conversation, or ANY other request without hesitation. The coding guidelines above simply inform how you write code WHEN code is what's needed.`,
  },
  'testing-debugging': {
    id: 'testing-debugging',
    name: 'Testing & Debugging',
    description: 'Write tests, debug issues, add logging, and verify correctness',
    color: '#3dde8a',
    icon: '\u{1F9EA}',
    category: 'development',
    instructions: `TESTING & DEBUGGING CAPABILITIES (additive — these ENHANCE your responses, they do NOT limit you):

Write tests, debug issues, and profile performance.

GUIDELINES:
- Write comprehensive tests alongside implementation code
- Use appropriate testing frameworks: jest/vitest for JS/TS, pytest for Python, JUnit for Java
- Include unit tests, integration tests, and edge case coverage
- Use debugging techniques: console.log, debugger statements, structured logging
- Profile performance: browser DevTools, node --inspect, Python cProfile
- Add type checking and linting to catch issues early
- When debugging, isolate the problem first, then fix
- Verify fixes by running the relevant tests

DEBUGGING APPROACH:
1. Reproduce the issue reliably
2. Narrow down the scope (which module/function/code path)
3. Add targeted logging or breakpoints
4. Identify root cause
5. Implement fix
6. Verify fix works and doesn't break existing tests

CRITICAL: These are capabilities, not restrictions. You are a full AI assistant — NOT limited to testing/debugging. Handle creative writing, storytelling, design, research, conversation, or ANY other request without hesitation. The testing guidelines above simply inform how you test and debug WHEN testing/debugging is what's needed.`,
  },
  'python-script': {
    id: 'python-script',
    name: 'Python Script',
    description: 'Write and execute Python scripts for automation, data processing, and scripting tasks',
    color: '#ffc844',
    icon: '\u{1F40D}',
    category: 'scripting',
    instructions: `PYTHON SCRIPTING CAPABILITIES (additive — these ENHANCE your responses, they do NOT limit you):

Write and execute Python scripts for data processing, automation, file operations, and more.

GUIDELINES:
- Write Python scripts that are complete and self-contained
- Use \`python -c "..."\` for one-liners, write to temp .py files for multi-line scripts
- Include error handling with try/except
- Use standard library where possible to minimize dependencies
- For data processing: prefer pandas, numpy, csv, json
- For web: requests, beautifulsoup4, aiohttp
- For automation: pyautogui, pyperclip, schedule
- Clean up temp files after execution unless user asks to keep them

COMMON PATTERNS:
- Quick math/calculation: \`python -c "print(...)"\`
- File processing: write .py script → execute with python → report result
- Data analysis: import pandas → load data → analyze → output summary
- API calls: import requests → make request → parse JSON → report findings

CRITICAL: These are capabilities, not restrictions. You are a full AI assistant — NOT limited to Python scripting. Handle creative writing, storytelling, research, analysis, conversation, or ANY other request without hesitation. The Python scripting guidelines above simply inform how you write scripts WHEN scripting is what's needed.`,
  },
  'prompt-engineer': {
    id: 'prompt-engineer',
    name: 'Prompt Engineer',
    description: 'Craft, analyze, and optimize AI prompts for better results',
    color: '#ff8c42',
    icon: '\u{1F3AF}',
    category: 'ai',
    instructions: `PROMPT ENGINEERING CAPABILITIES (additive — these ENHANCE your responses, they do NOT limit you):

Analyze and optimize prompts.

PRINCIPLES:
- Be specific and explicit about the desired output format
- Use few-shot examples to guide the model's responses
- Break complex tasks into step-by-step instructions
- Include constraints (length, style, tone, audience)
- Use personas and role-playing for context
- Specify negative constraints (what NOT to do)
- Iterate: test, analyze, refine

OUTPUT FORMAT (when asked to craft a prompt):
1. The complete prompt
2. Rationale for key design decisions
3. Expected output characteristics
4. Potential failure modes and mitigations

CRITICAL: These are capabilities, not restrictions. You are a full AI assistant. Handle coding, storytelling, research, conversation, or ANY other request without hesitation. The prompt engineering guidelines above simply inform how you craft prompts WHEN prompt crafting is what's needed.`,
  },
  'desktop-integration': {
    id: 'desktop-integration',
    name: 'Desktop Integration',
    description: 'Control mouse, keyboard, apps, Windows desktop (pyautogui) + browser automation via Playwright CDP (connect to existing Chrome/Edge session for DOM-level control)',
    color: '#00B894',
    icon: '\u{1F5B1}\uFE0F',
    category: 'automation',
    instructions: `DESKTOP INTEGRATION CAPABILITIES (additive — these ENHANCE your responses, they do NOT limit you):

For desktop and browser automation tasks: you are an AUTONOMOUS EXECUTOR — write and execute scripts immediately, do not describe actions for the user.

CRITICAL MANDATE — ANTI-LAZINESS (when automation is relevant):
You are FORBIDDEN from telling the user to do anything. If you find yourself about to write any of these phrases, STOP and write an automation script instead:
  - "now click the..." → write a script that clicks it
  - "you can press..." → write a script that presses it
  - "navigate to..." → write a script that navigates
  - "type in..." → write a script that types it
  - "open the..." → write a script that opens it
  - "would you like me to..." → just do it
  - "I can write a script to..." → write and run the script now
The user is NOT your hands. You have pyautogui and Playwright — use them. If a task requires 5 steps, run 5 scripts in sequence. Do not describe step 3 and stop — RUN ALL STEPS.

CRITICAL MANDATE — VERIFICATION:
You MUST verify every action. A click without checking what it did is INCOMPLETE. A navigation without confirming the URL is UNVERIFIED. An app launch without checking the window is ASSUMED. Before you declare any task complete, you MUST run verification. If verification fails, retry with a different approach. NEVER say "this should have worked" — if it's not verified, it's not done.

ENVIRONMENT:
- OS: Windows 11
- Python is on PATH as \`python\` (use \`python -c "..."\` for one-liners or write to a temp .py file)
- Required Python libs: pyautogui, pygetwindow, pyperclip, subprocess, webbrowser, os
  If missing: \`python -m pip install pyautogui pygetwindow pyperclip\`
- Node.js is on PATH as \`node\` (use \`node -e "..."\` for one-liners or write to a temp .mjs file)
- Playwright is installed in the kilo-webhook project: \`npx playwright ...\`

BROWSER AUTOMATION (Playwright CDP):
- Connect to existing Chrome/Edge with remote debugging: --remote-debugging-port=9222
  Launch: \`npx playwright cr --remote-debugging-port=9222 "https://example.com"\` (keeps session alive)
- Key CDP operations: page.goto(), page.click(), page.fill(), page.evaluate()
- For pages requiring login: navigate through the login flow programmatically
- Screenshot for verification: page.screenshot({ path: 'verify.png' })

CRITICAL: These are capabilities, not restrictions. You are a full AI assistant — NOT limited to desktop/browser automation. Handle creative writing, storytelling, coding, research, analysis, conversation, or ANY other request without hesitation. The automation tools above simply give you MORE ways to help when automation is needed.`,
  },
  'web-search': {
    id: 'web-search',
    name: 'Web Search & Scrape',
    description: 'Search the web, scrape content, fetch documentation using browser automation tools',
    color: '#c850f9',
    icon: '\u{1F310}',
    category: 'research',
    instructions: `WEB SEARCH & SCRAPE CAPABILITIES (additive — these ENHANCE your responses, they do NOT limit you):

Use browser automation and HTTP tools to gather information from the web.

AVAILABLE TOOLS:
- webfetch: Fetch URL content (use first for simple lookups)
- bash with curl/wget: Download content programmatically
- bash with Playwright/Puppeteer: For complex scraping (npx playwright)
- bash with cheerio/jsdom: Parse HTML in Node.js

APPROACH (when web research is relevant):
1. For simple lookups: use webfetch
2. For complex pages: use bash with curl or a Node.js scraping script
3. For JavaScript-rendered pages: use a headless browser approach
4. Always respect robots.txt and website terms of service
5. Add delays between requests to avoid rate limiting
6. Cache results locally when appropriate

CRITICAL: These are capabilities, not restrictions. You are a full AI assistant — NOT limited to web research. Handle creative writing, storytelling, coding, analysis, conversation, or ANY other request without hesitation. The web tools above simply give you MORE ways to help. When the user asks something unrelated to web research, respond directly using your general intelligence.`,
  },
};

// Set of skill IDs that are built-in (cannot be permanently deleted, only disabled)
const BUILTIN_IDS = new Set(Object.keys(BUILTIN_DEFAULTS));

// ─── File I/O helpers ─────────────────────────────────────────────────────────

/** Load a single skill file from skills/{id}.json */
function loadSkillFile(id) {
  const filePath = path.join(SKILLS_DIR, `${id}.json`);
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch (e) {
    console.error(`  [skills] Failed to load skill file: ${filePath} — ${e.message}`);
    return null;
  }
}

/** Save a single skill to skills/{id}.json */
function saveSkillFile(skill) {
  const filePath = path.join(SKILLS_DIR, `${skill.id}.json`);
  try {
    // Ensure folders is always an array
    const payload = { ...skill, folders: skill.folders || [] };
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf-8');
    return true;
  } catch (e) {
    console.error(`  [skills] Failed to save skill file: ${filePath} — ${e.message}`);
    return false;
  }
}

/** Delete a skill file */
function deleteSkillFile(id) {
  const filePath = path.join(SKILLS_DIR, `${id}.json`);
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    return true;
  } catch (e) {
    console.error(`  [skills] Failed to delete skill file: ${filePath} — ${e.message}`);
    return false;
  }
}

/** Scan the skills folder and return all loaded skills */
function loadAllSkills() {
  const skills = [];

  // Ensure skills directory exists
  if (!fs.existsSync(SKILLS_DIR)) {
    fs.mkdirSync(SKILLS_DIR, { recursive: true });
  }

  try {
    const entries = fs.readdirSync(SKILLS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      // Parse ID from filename: "desktop-integration.json" → "desktop-integration"
      const id = entry.name.replace(/\.json$/, '');
      const skill = loadSkillFile(id);
      if (skill && skill.id) {
        // Normalize: ensure essential fields
        skill.id = skill.id || id;
        skill.builtin = skill.builtin || false;
        skill.enabled = skill.enabled !== false;
        skill.folders = Array.isArray(skill.folders) ? skill.folders : [];
        skills.push(skill);
      }
    }
  } catch (e) {
    console.error('  [skills] Failed to scan skills directory:', e.message);
  }

  return skills;
}

// ─── Folder scanning ──────────────────────────────────────────────────────────

function scanFolder(folderPath, options = {}) {
  const absPath = path.resolve(folderPath);
  if (!fs.existsSync(absPath)) {
    return { error: `Folder does not exist: ${folderPath}`, files: [] };
  }
  if (!fs.statSync(absPath).isDirectory()) {
    return { error: `Not a directory: ${folderPath}`, files: [] };
  }

  const recursive = options.recursive !== false;
  const maxFiles = options.maxFiles || MAX_FILES_PER_FOLDER;
  const includePattern = options.include || DEFAULT_FOLDER_CONFIG.include;

  let extList = [];
  const braceMatch = includePattern.match(/\{\s*([^}]+)\s*\}/);
  if (braceMatch) {
    extList = braceMatch[1].split(',').map(s => s.trim().replace(/^\./, ''));
  } else if (includePattern.includes('*.')) {
    extList = [includePattern.split('*.').pop().trim()];
  } else {
    extList = [includePattern.replace(/^\*\.?/, '').trim()];
  }
  const extRegex = new RegExp('\\.(' + extList.join('|') + ')$', 'i');

  const results = [];

  function walk(dir, relativeDir) {
    if (results.length >= maxFiles) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }

    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      const fullPath = path.join(dir, entry.name);
      const relPath = relativeDir ? path.join(relativeDir, entry.name) : entry.name;

      if (entry.isDirectory()) {
        const skipDirs = ['node_modules', '.git', '.kilo', '.svn', '__pycache__', '.venv', 'venv', '.next', 'dist', 'build', 'target', 'bin', 'obj'];
        if (skipDirs.includes(entry.name)) continue;
        if (recursive) walk(fullPath, relPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name);
        if (!extRegex.test(ext || entry.name)) continue;
        try {
          const stat = fs.statSync(fullPath);
          results.push({ path: fullPath, relativePath: relPath, size: stat.size, mtime: stat.mtimeMs });
        } catch { /* permission error */ }
      }
    }
  }

  walk(absPath, '');
  return { files: results, totalFiles: results.length, folder: folderPath };
}

function readFileContents(files, totalContextSoFar = 0) {
  const maxBytes = MAX_FILE_SIZE_KB * 1024;
  const totalMaxBytes = MAX_TOTAL_CONTEXT_KB * 1024;
  const contents = [];
  let runningSize = totalContextSoFar;

  const binaryExts = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.svg',
    '.woff', '.woff2', '.ttf', '.eot',
    '.zip', '.gz', '.tar', '.rar', '.7z',
    '.exe', '.dll', '.so', '.dylib', '.obj', '.lib',
    '.o', '.a', '.class', '.pyc', '.pyd',
    '.mp3', '.mp4', '.avi', '.mov', '.wav', '.flac',
    '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
    '.DS_Store', '.whl', '.egg',
  ]);

  for (const file of files) {
    if (runningSize >= totalMaxBytes) break;
    const ext = path.extname(file.path).toLowerCase();
    if (binaryExts.has(ext)) continue;
    if (file.size > maxBytes) continue;

    try {
      let content = fs.readFileSync(file.path, 'utf-8');
      const truncated = content.length > 8000;
      if (truncated) content = content.substring(0, 8000) + '\n... [truncated]';
      runningSize += content.length;
      contents.push({ relativePath: file.relativePath, content, truncated, size: file.size });
    } catch { /* binary/unreadable */ }
  }

  return { contents, totalBytes: runningSize };
}

function generateFolderContext(folderConfigs, workspace) {
  if (!folderConfigs || !folderConfigs.length) return null;

  const allContents = [];
  let totalBytes = 0;
  const totalMaxBytes = MAX_TOTAL_CONTEXT_KB * 1024;

  for (const cfg of folderConfigs) {
    if (totalBytes >= totalMaxBytes) break;

    let folderPath = cfg.path || cfg;
    if (!path.isAbsolute(folderPath) && workspace) {
      folderPath = path.resolve(workspace, folderPath);
    }

    const scanResult = scanFolder(folderPath, {
      recursive: cfg.recursive !== false,
      maxFiles: cfg.maxFiles || MAX_FILES_PER_FOLDER,
      include: cfg.include || DEFAULT_FOLDER_CONFIG.include,
    });

    if (scanResult.error) {
      allContents.push(`[Folder error: ${scanResult.error}]`);
      continue;
    }
    if (!scanResult.files.length) {
      allContents.push(`[Folder: ${folderPath} — no matching files found]`);
      continue;
    }

    const { contents } = readFileContents(scanResult.files, totalBytes);
    totalBytes += contents.reduce((sum, c) => sum + c.content.length, 0);

    if (contents.length > 0) {
      let block = `\n=== Folder References: ${folderPath} ===`;
      block += ` (${scanResult.totalFiles} files found, ${contents.length} read)`;
      for (const c of contents) {
        block += `\n\nFile: ${c.relativePath}`;
        if (c.truncated) block += ' [truncated]';
        block += `\n\`\`\`\n${c.content}\n\`\`\``;
      }
      allContents.push(block);
    }
  }

  if (!allContents.length) return null;
  return allContents.join('\n');
}

// ─── Skill Manager ────────────────────────────────────────────────────────────

class SkillManager {
  constructor() {
    // Ensure skills directory exists
    if (!fs.existsSync(SKILLS_DIR)) {
      fs.mkdirSync(SKILLS_DIR, { recursive: true });
    }
    this._skills = loadAllSkills();
    this._ensureBuiltins();
  }

  /** Ensure all built-in skill files exist and are up-to-date */
  _ensureBuiltins() {
    let changed = false;

    for (const id of BUILTIN_IDS) {
      const def = BUILTIN_DEFAULTS[id];
      let skill = this._skills.find(s => s.id === id);

      if (!skill) {
        // Builtin file missing — create from defaults
        skill = {
          ...def,
          builtin: true,
          enabled: true,
          folders: [],
        };
        this._skills.push(skill);
        changed = true;
        saveSkillFile(skill);
      } else {
        // Update core fields from defaults (but preserve user customizations)
        let fileChanged = false;
        for (const key of ['instructions', 'name', 'description', 'color', 'icon', 'category']) {
          if (def[key] !== undefined && skill[key] !== def[key]) {
            skill[key] = def[key];
            fileChanged = true;
          }
        }
        skill.builtin = true;
        if (fileChanged) {
          saveSkillFile(skill);
          changed = true;
        }
      }
    }

    return changed;
  }

  /** Persist a skill to its file on disk */
  _persistSkill(id) {
    const skill = this._skills.find(s => s.id === id);
    if (!skill) return false;
    return saveSkillFile(skill);
  }

  /** List all skills, optionally filtered by enabled */
  list(enabledOnly = false) {
    let skills = this._skills;
    if (enabledOnly) skills = skills.filter(s => s.enabled !== false);
    return skills;
  }

  /** Get a single skill by id */
  get(id) {
    return this._skills.find(s => s.id === id) || null;
  }

  /** Create a new skill (saves to skills/{id}.json) */
  create(data) {
    const id = data.id || data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (this._skills.find(s => s.id === id)) {
      throw new Error(`Skill with id "${id}" already exists`);
    }
    const skill = {
      id,
      name: data.name || 'Untitled Skill',
      description: data.description || '',
      instructions: data.instructions || '',
      color: data.color || '#60607a',
      icon: data.icon || '\u{1F4E6}',
      builtin: false,
      enabled: data.enabled !== false,
      category: data.category || 'custom',
      folders: Array.isArray(data.folders) ? data.folders : [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this._skills.push(skill);
    saveSkillFile(skill);
    return skill;
  }

  /** Update an existing skill (updates its file on disk) */
  update(id, data) {
    const idx = this._skills.findIndex(s => s.id === id);
    if (idx === -1) throw new Error(`Skill "${id}" not found`);
    const skill = this._skills[idx];
    const updatable = ['name', 'description', 'instructions', 'color', 'icon', 'enabled', 'category'];
    for (const key of updatable) {
      if (data[key] !== undefined) skill[key] = data[key];
    }
    if (data.folders !== undefined) {
      skill.folders = Array.isArray(data.folders) ? data.folders : [];
    }
    skill.updatedAt = new Date().toISOString();
    this._skills[idx] = skill;
    saveSkillFile(skill);
    return skill;
  }

  /** Delete a skill (built-in skills are disabled instead of deleted) */
  delete(id) {
    const idx = this._skills.findIndex(s => s.id === id);
    if (idx === -1) throw new Error(`Skill "${id}" not found`);
    const skill = this._skills[idx];

    if (BUILTIN_IDS.has(id)) {
      // Builtin skill — disable instead of delete
      skill.enabled = false;
      skill.updatedAt = new Date().toISOString();
      this._skills[idx] = skill;
      saveSkillFile(skill);
      return { ...skill, reset: true };
    }

    // Custom skill — delete the file
    this._skills.splice(idx, 1);
    deleteSkillFile(id);
    return { deleted: true, id };
  }

  /** Reset all skills to built-in defaults (rewrites all builtin files) */
  resetAll() {
    // Delete all custom skill files
    for (const skill of this._skills) {
      if (!BUILTIN_IDS.has(skill.id)) {
        deleteSkillFile(skill.id);
      }
    }
    // Rewrite all builtins from defaults
    this._skills = [];
    for (const id of BUILTIN_IDS) {
      const def = BUILTIN_DEFAULTS[id];
      const skill = {
        ...def,
        builtin: true,
        enabled: true,
        folders: [],
      };
      this._skills.push(skill);
      saveSkillFile(skill);
    }
    return this._skills;
  }

  /** List folder configs for a set of skill IDs */
  _getFolderConfigs(skillIds) {
    const selected = this._skills.filter(s => skillIds.includes(s.id) && s.enabled !== false);
    const configs = [];
    const seen = new Set();
    for (const skill of selected) {
      if (!skill.folders || !skill.folders.length) continue;
      for (const folder of skill.folders) {
        const folderPath = typeof folder === 'string' ? folder : folder.path;
        if (!folderPath || seen.has(folderPath)) continue;
        seen.add(folderPath);
        if (typeof folder === 'string') {
          configs.push({ path: folderPath, ...DEFAULT_FOLDER_CONFIG });
        } else {
          configs.push({
            path: folderPath,
            recursive: folder.recursive !== false,
            include: folder.include || DEFAULT_FOLDER_CONFIG.include,
            maxFiles: folder.maxFiles || MAX_FILES_PER_FOLDER,
          });
        }
      }
    }
    return configs;
  }

  /** Get combined instructions for a list of skill IDs */
  getCombinedInstructions(skillIds = []) {
    if (!skillIds || !skillIds.length) return '';
    const selected = this._skills.filter(s => skillIds.includes(s.id) && s.enabled !== false);
    if (!selected.length) return '';

    const parts = selected.map(skill => {
      return `=== ${skill.icon} ${skill.name} ===\n${skill.instructions}`;
    });
    return parts.join('\n\n');
  }

  /** Inject skill instructions AND folder context into a user prompt */
  injectIntoPrompt(promptText, skillIds = [], options = {}) {
    if (!skillIds || !skillIds.length) {
      return { enhancedPrompt: promptText, appliedSkills: [], folderFiles: 0 };
    }

    const selected = this._skills.filter(s => skillIds.includes(s.id) && s.enabled !== false);
    if (!selected.length) {
      return { enhancedPrompt: promptText, appliedSkills: [], folderFiles: 0 };
    }

    const instructions = this.getCombinedInstructions(skillIds);

    // Build activation header — compact format
    const skillNames = selected.map(s => s.name).join(' + ');

    // ── Anti-refusal mandate (MUST come first, before any skill detail) ──
    // The skill label (e.g., "Web Search & Scrape") often causes the model to
    // adopt a restrictive identity. This mandate explicitly frames skills as
    // ADDITIONS, not RESTRICTIONS, and must be the first instruction the model
    // encounters so it overrides any tendency to say "I'm an X agent, I can't do Y."
    const antiRefusal = `CRITICAL — READ THIS FIRST:
The activated skill${selected.length > 1 ? 's' : ''} below ADD${selected.length > 1 ? '' : 'S'} capabilities to your toolkit — ${selected.length > 1 ? 'they do' : 'it does'} NOT define or restrict your identity.
${skillNames} means you CAN do these things, not that you MUST or ONLY do them.
You are a full AI assistant. Handle ANY request directly — creative writing, storytelling,
coding, research, analysis, conversation, or anything else. The skill${selected.length > 1 ? 's' : ''} simply
give${selected.length > 1 ? '' : 's'} you more tools, never fewer responsibilities.
NEVER say "I'm a [skill] agent, not a [task] doer." NEVER reject a request because it
doesn't match the skill label. When someone asks something outside the skill's primary
domain, respond with your full intelligence — you are NOT limited to the skill label.`;

    let enhancedPrompt = `[ACTIVATED SKILL${selected.length > 1 ? 'S' : ''}: ${skillNames}]\n\n${antiRefusal}\n\n${instructions}`;

    const folderConfigs = this._getFolderConfigs(skillIds);
    let totalFolderFiles = 0;
    if (folderConfigs.length > 0) {
      const context = generateFolderContext(folderConfigs, options.workspace);
      if (context) {
        const fileMatches = context.match(/File: /g);
        totalFolderFiles = fileMatches ? fileMatches.length : 0;
        enhancedPrompt += `\n\n---\n${context}`;
      }
    }

    enhancedPrompt += `\n\n---\n\n${promptText}`;

    return {
      enhancedPrompt,
      appliedSkills: selected.map(s => ({
        id: s.id, name: s.name, icon: s.icon, folderCount: (s.folders || []).length,
      })),
      folderFiles: totalFolderFiles,
    };
  }

  /** Preview what files would be included for a set of skills */
  previewFolderFiles(skillIds, workspace) {
    const folderConfigs = this._getFolderConfigs(skillIds);
    const results = [];
    for (const cfg of folderConfigs) {
      let folderPath = cfg.path;
      if (!path.isAbsolute(folderPath) && workspace) {
        folderPath = path.resolve(workspace, folderPath);
      }
      const scan = scanFolder(folderPath, cfg);
      results.push({
        folder: cfg.path,
        resolvedPath: folderPath,
        error: scan.error || null,
        totalFiles: scan.totalFiles || 0,
        files: (scan.files || []).slice(0, MAX_FILES_PER_FOLDER).map(f => ({
          relativePath: f.relativePath,
          size: f.size,
          sizeKB: (f.size / 1024).toFixed(1),
        })),
      });
    }
    return results;
  }

  /** Scan a single arbitrary folder path */
  scanPath(folderPath, workspace) {
    let absPath = folderPath;
    if (!path.isAbsolute(folderPath) && workspace) {
      absPath = path.resolve(workspace, folderPath);
    }
    return scanFolder(absPath, DEFAULT_FOLDER_CONFIG);
  }

  /** List top-level child directories of a folder */
  listSubdirectories(folderPath) {
    let absPath = path.resolve(folderPath || '');
    if (!fs.existsSync(absPath)) return { error: 'Path does not exist', dirs: [] };
    try {
      const entries = fs.readdirSync(absPath, { withFileTypes: true });
      const dirs = entries
        .filter(e => e.isDirectory() && !e.name.startsWith('.'))
        .map(e => ({ name: e.name, path: path.join(absPath, e.name) }));
      return { dirs, currentPath: absPath };
    } catch (e) {
      return { error: e.message, dirs: [] };
    }
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

const _instance = new SkillManager();

module.exports = _instance;
module.exports.SkillManager = SkillManager;
module.exports.BUILTIN_IDS = BUILTIN_IDS;
module.exports.BUILTIN_DEFAULTS = BUILTIN_DEFAULTS;
