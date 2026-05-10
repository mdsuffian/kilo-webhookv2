/**
 * Kilo Webhook — Playwright UI Verification Script
 * Tests all UI elements via Microsoft Edge browser.
 * Usage: node test-ui.mjs
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:3000';
const RESULTS = [];
let passed = 0;
let failed = 0;

function ok(name, condition, detail = '') {
  if (condition) {
    RESULTS.push(`  ✅ ${name}`);
    passed++;
  } else {
    RESULTS.push(`  ❌ ${name}${detail ? ' — ' + detail : ''}`);
    failed++;
  }
}

// ── Main test suite ───────────────────────────────────────────────────

(async () => {
  console.log('\n╔══════════════════════════════════════════════╗');
  console.log('║   Kilo Webhook — Playwright UI Verification  ║');
  console.log('╚══════════════════════════════════════════════╝\n');

  const browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();

  try {
    // ── Navigate ──
    console.log('── Page Load ──');
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 15000 });
    await page.waitForTimeout(500);

    // ── PAGE STRUCTURE ──
    ok('Page title', (await page.title()).includes('Kilo Webhook') && (await page.title()).includes('SUPREME Mode'));

    const headerText = await page.$eval('header h1', el => el.textContent);
    ok('Header text', headerText === 'Kilo Webhook', `got: "${headerText}"`);

    const modeBadge = await page.$eval('header span[style*="background"]', el => el.textContent);
    ok('Header AGENTIC badge', modeBadge === 'AGENTIC', `got: "${modeBadge}"`);

    // ── STATUS DOT ──
    const statusDotClass = await page.$eval('#statusDot', el => el.className);
    ok('Status dot (server online)', statusDotClass === 'dot', `class: "${statusDotClass}"`);

    const statusText = await page.$eval('#statusText', el => el.textContent);
    ok('Status text shows provider & model', statusText.includes('Groq') && statusText.includes('llama'), `got: "${statusText}"`);

    // Send button enabled since API key is configured
    const sendDisabled = await page.$eval('#sendBtn', el => el.disabled);
    ok('Send button enabled', !sendDisabled, 'button is disabled');
    const sendText = await page.$eval('#sendBtn', el => el.textContent.trim());
    ok('Send button label', sendText === 'Send', `got: "${sendText}"`);

    // ── SETTINGS PANEL ──
    console.log('\n── Settings Panel ──');

    // Provider dropdown
    const providerOptions = await page.$$eval('#cfgProvider option', opts =>
      opts.map(o => ({ value: o.value, text: o.textContent.trim() }))
    );
    ok('Provider: has Auto-detect', providerOptions.some(o => o.value === 'auto' && o.text === 'Auto-detect'));
    ok('Provider: has OpenAI', providerOptions.some(o => o.value === 'openai'));
    ok('Provider: has Groq', providerOptions.some(o => o.value === 'groq'));
    ok('Provider: has DeepSeek', providerOptions.some(o => o.value === 'deepseek'));
    ok('Provider: has OpenRouter', providerOptions.some(o => o.value === 'openrouter'));
    ok('Provider: has Together AI', providerOptions.some(o => o.value === 'together'));
    ok('Provider: has xAI', providerOptions.some(o => o.value === 'xai'));
    ok('Provider: has Mistral', providerOptions.some(o => o.value === 'mistral'));
    ok('Provider: has Ollama', providerOptions.some(o => o.value === 'ollama'));
    ok('Provider: has OpenAI-Compatible', providerOptions.some(o => o.value === 'openai-compatible'));
    ok('Provider: 10 options total', providerOptions.length === 10, `got: ${providerOptions.length}`);

    // Current provider selected
    const provValue = await page.$eval('#cfgProvider', el => el.value);
    ok('Provider: groq selected by default', provValue === 'groq', `got: "${provValue}"`);

    // Model dropdown
    const modelOptions = await page.$$eval('#cfgModel option', opts =>
      opts.map(o => ({ value: o.value, text: o.textContent.trim() }))
    );
    ok('Model: has Default option', modelOptions.some(o => o.value === ''));
    ok('Model: has Groq models', modelOptions.some(o => o.value === 'llama-3.3-70b-versatile'));
    ok('Model: multiple models populated', modelOptions.length >= 3, `got: ${modelOptions.length}`);
    ok('Model: current model selected', await page.$eval('#cfgModel', el => el.value) !== '');

    // Mode dropdown
    const modeOptions = await page.$$eval('#cfgMode option', opts =>
      opts.map(o => ({ value: o.value, text: o.textContent.trim() }))
    );
    ok('Mode: has SUPREME', modeOptions.some(o => o.value === 'supreme'));
    ok('Mode: has SMART', modeOptions.some(o => o.value === 'smart'));
    ok('Mode: has SMARTWEB', modeOptions.some(o => o.value === 'smartweb'));
    ok('Mode: 3 options total', modeOptions.length === 3, `got: ${modeOptions.length}`);
    const modeValue = await page.$eval('#cfgMode', el => el.value);
    ok('Mode: supreme selected by default', modeValue === 'supreme', `got: "${modeValue}"`);

    // MaxTokens and Workspace
    const maxTokens = await page.$eval('#cfgMaxTokens', el => el.value);
    ok('MaxTokens: default 8192', maxTokens === '8192', `got: "${maxTokens}"`);
    const workspaceVal = await page.$eval('#cfgWorkspace', el => el.value);
    ok('Workspace: has value', workspaceVal.length > 0, `got: "${workspaceVal}"`);

    // Apply button
    const applyBtn = await page.$('#applySettings');
    ok('Apply button exists', applyBtn !== null);

    // ── DOCUMENTATION TABS ──
    console.log('\n── Documentation Tabs ──');

    const tabElements = await page.$$('.docs-panel .tab');
    ok('Has 6 doc tabs', tabElements.length === 6, `got: ${tabElements.length}`);

    const tabTexts = await page.$$eval('.docs-panel .tab', tabs =>
      tabs.map(t => ({ text: t.textContent.trim(), active: t.classList.contains('active') }))
    );
    ok('Tab: Modes', tabTexts.some(t => t.text === 'Modes'));
    ok('Tab: Tools', tabTexts.some(t => t.text === 'Tools'));
    ok('Tab: Postman', tabTexts.some(t => t.text === 'Postman'));
    ok('Tab: cURL', tabTexts.some(t => t.text === 'cURL'));
    ok('Tab: PowerShell', tabTexts.some(t => t.text === 'PowerShell'));
    ok('Tab: Python', tabTexts.some(t => t.text === 'Python'));

    // Default active tab
    const activeTab = tabTexts.find(t => t.active);
    ok('Default active tab is Modes', activeTab?.text === 'Modes', `got: "${activeTab?.text}"`);

    // ── MODES DOC CONTENT ──
    console.log('\n── Modes Documentation ──');
    const modesContent = await page.$eval('#docsContent', el => el.textContent);
    ok('SUPREME mode described', modesContent.includes('SUPREME Mode'));
    ok('S1-S4 strategy mentioned', modesContent.includes('S1-S4 Strategy Decision Tree'));
    ok('COMPLETENESS CHECK', modesContent.includes('COMPLETENESS CHECK'));
    ok('OMEGA ANALYSIS mentioned', modesContent.includes('OMEGA ANALYSIS'));
    ok('LAZY THOUGHT DETECTOR', modesContent.includes('LAZY THOUGHT DETECTOR'));
    ok('BANNED PHRASES', modesContent.includes('BANNED PHRASES'));
    ok('SMART Mode described', modesContent.includes('SMART Mode'));
    ok('SMARTWEB Mode described', modesContent.includes('SMARTWEB Mode'));
    ok('OMEGA THINK trigger', modesContent.includes('OMEGA THINK'));

    // ── TOOLS DOC CONTENT ──
    console.log('\n── Tools Documentation ──');
    // Click Tools tab
    const toolsTab = await page.$('.docs-panel .tab:nth-child(2)');
    await toolsTab.click();
    await page.waitForTimeout(300);
    const toolsContent = await page.$eval('#docsContent', el => el.textContent);
    ok('read_file documented', toolsContent.includes('read_file'));
    ok('write_file documented', toolsContent.includes('write_file'));
    ok('edit_file documented', toolsContent.includes('edit_file'));
    ok('glob documented', toolsContent.includes('glob'));
    ok('grep documented', toolsContent.includes('grep'));
    ok('bash documented', toolsContent.includes('bash'));
    ok('webfetch documented', toolsContent.includes('webfetch'));

    // ── MODE SWITCHING ──
    console.log('\n── Mode Switching ──');
    // Switch to SMART mode
    await page.selectOption('#cfgMode', 'smart');
    ok('Mode dropdown shows smart', await page.$eval('#cfgMode', el => el.value) === 'smart');

    await page.click('#applySettings');
    await page.waitForTimeout(800);
    let healthMode = await page.evaluate(async () => {
      const r = await fetch('/api/health');
      const d = await r.json();
      return d.mode;
    });
    ok('Health confirms smart mode', healthMode === 'smart', `got: "${healthMode}"`);

    // Switch back to SUPREME
    await page.selectOption('#cfgMode', 'supreme');
    await page.click('#applySettings');
    await page.waitForTimeout(800);
    healthMode = await page.evaluate(async () => {
      const r = await fetch('/api/health');
      const d = await r.json();
      return d.mode;
    });
    ok('Health confirms supreme mode', healthMode === 'supreme', `got: "${healthMode}"`);

    // ── PROVIDER/MODEL DROPDOWN INTERACTION ──
    console.log('\n── Provider/Model Dropdown ──');

    // Check initial model selection
    let curModel = await page.$eval('#cfgModel', el => el.value);
    ok('Model has value (not Default)', curModel !== '', `model: "${curModel}"`);

    // Switch provider to deepseek — model dropdown should repopulate
    await page.selectOption('#cfgProvider', 'deepseek');
    await page.waitForTimeout(500);
    const dsOptions = await page.$$eval('#cfgModel option', opts =>
      opts.map(o => o.value)
    );
    ok('DeepSeek: has Default option', dsOptions.includes(''));
    ok('DeepSeek: has deepseek-chat', dsOptions.includes('deepseek-chat'));
    ok('DeepSeek: has deepseek-reasoner', dsOptions.includes('deepseek-reasoner'));
    let dsModelVal = await page.$eval('#cfgModel', el => el.value);
    ok('DeepSeek: model clears to Default', dsModelVal === '', `got: "${dsModelVal}"`);

    // Switch back to groq — model should repopulate with groq models
    await page.selectOption('#cfgProvider', 'groq');
    await page.waitForTimeout(500);
    const groqOptions = await page.$$eval('#cfgModel option', opts =>
      opts.map(o => o.value)
    );
    ok('Groq: has llama-3.3-70b-versatile', groqOptions.includes('llama-3.3-70b-versatile'));
    ok('Groq: has Default option', groqOptions.includes(''));
    ok('Groq: 6+ model options', groqOptions.filter(o => o !== '').length >= 6,
       `got: ${groqOptions.filter(o => o !== '').length}`);

    // Test switching to openrouter — model should repopulate
    await page.selectOption('#cfgProvider', 'openrouter');
    await page.waitForTimeout(500);
    const orOptions = await page.$$eval('#cfgModel option', opts => opts.map(o => o.value));
    ok('OpenRouter: has models', orOptions.some(o => o.includes('claude')), 'missing claude models');
    ok('OpenRouter: has gemini models', orOptions.some(o => o.includes('gemini')), 'missing gemini models');
    ok('OpenRouter: model clears to Default', await page.$eval('#cfgModel', el => el.value) === '');

    // Switch to auto — should show ALL models combined
    await page.selectOption('#cfgProvider', 'auto');
    await page.waitForTimeout(500);
    const autoOptions = await page.$$eval('#cfgModel option', opts => opts.map(o => o.value));
    ok('Auto: many models combined', autoOptions.filter(o => o !== '').length >= 20,
       `got: ${autoOptions.filter(o => o !== '').length}`);

    // ── PROVIDER FALLBACK TEST (API level) ──
    console.log('\n── Provider Fallback ──');
    // Apply openrouter provider (no key) and verify graceful fallback
    await page.selectOption('#cfgProvider', 'openrouter');
    await page.selectOption('#cfgModel', 'anthropic/claude-sonnet-4');
    await page.click('#applySettings');
    await page.waitForTimeout(1000);

    const fallbackResult = await page.evaluate(async () => {
      const r = await fetch('/api/health');
      return await r.json();
    });
    ok('Fallback: provider is groq (fallback)', fallbackResult.provider === 'groq',
       `got: "${fallbackResult.provider}"`);
    ok('Fallback: model is valid groq model', fallbackResult.providerName === 'Groq' && fallbackResult.model === 'llama-3.3-70b-versatile',
       `got: "${fallbackResult.providerName}/${fallbackResult.model}"`);
    ok('Fallback: apiKeyConfigured is true', fallbackResult.apiKeyConfigured === true);

    // Verify UI reflects fallback (provider dropdown updated by checkHealth)
    await page.waitForTimeout(500);
    const uiProviderAfterFallback = await page.$eval('#cfgProvider', el => el.value);
    ok('UI: provider shows groq after fallback', uiProviderAfterFallback === 'groq', `got: "${uiProviderAfterFallback}"`);

    // ── WORKSPACE CHANGE ──
    console.log('\n── Workspace ──');
    await page.fill('#cfgWorkspace', 'C:\\vscode\\vscode');
    await page.click('#applySettings');
    await page.waitForTimeout(800);
    const ws = await page.evaluate(async () => {
      const r = await fetch('/api/health');
      const d = await r.json();
      return d.workspace;
    });
    ok('Workspace changed', ws === 'C:\\vscode\\vscode' || ws === 'C:/vscode/vscode', `got: "${ws}"`);

    // Reset
    await page.fill('#cfgWorkspace', 'C:\\vscode\\vscode\\kilo-webhook');
    await page.click('#applySettings');
    await page.waitForTimeout(500);

    // ── RESET TO DEFAULT ──
    await page.selectOption('#cfgProvider', 'groq');
    await page.selectOption('#cfgModel', '');
    await page.selectOption('#cfgMode', 'supreme');
    await page.click('#applySettings');
    await page.waitForTimeout(500);

    // ── SCREENSHOT ──
    await page.screenshot({ path: 'test-output/ui-final-state.png', fullPage: true });
    console.log('\n📸 Screenshot saved: test-output/ui-final-state.png');

  } catch (e) {
    console.error(`\n❌ FATAL ERROR: ${e.message}`);
    console.error(e.stack);
    try {
      await page.screenshot({ path: 'test-output/ui-error-state.png', fullPage: true });
    } catch {}
  } finally {
    await browser.close();
  }

  // ── Summary ──
  console.log(`\n═══════════════════════════════════════════════`);
  console.log(`  Results: ${passed} passed, ${failed} failed`);
  console.log(`═══════════════════════════════════════════════\n`);
  RESULTS.forEach(r => console.log(r));
  console.log('');

  if (failed > 0) {
    process.exit(1);
  }
})();
