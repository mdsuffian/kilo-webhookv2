/**
 * Engine Registry — Discovers and instantiates engine implementations.
 *
 * Engines can be registered statically (known engines bundled with the
 * webhook) or dynamically (user-supplied engine module via ENGINE_PATH).
 *
 * Usage:
 *   const engine = await createEngine(config);
 *   // engine is an instance of BaseEngine (engines/base.js)
 */

const path = require('path');
const fs = require('fs');

// ─── Built-in engine map ──────────────────────────────────────────────────────
// Maps ENGINE_TYPE env-var values → require path relative to this directory.

const BUILTIN_ENGINES = {
  'kilocode-sdk':     './kilocode-sdk.js',
  'kilocode':          './kilocode-sdk.js',   // alias
  'openai-compatible': './openai-compatible.js',
  'ollama':            './openai-compatible.js',  // Ollama is OpenAI-compatible
  'lmstudio':          './openai-compatible.js',  // LM Studio is OpenAI-compatible
  'lm-studio':         './openai-compatible.js',
  'vllm':              './openai-compatible.js',
  'localai':           './openai-compatible.js',
  'jan':               './openai-compatible.js',
  'openai':            './openai-compatible.js',  // direct OpenAI API via compatible engine
};

/**
 * Create an engine instance based on configuration.
 *
 * Resolution order:
 *   1. ENGINE_TYPE env var (e.g. 'ollama', 'lmstudio', 'kilocode-sdk')
 *   2. Default: 'kilocode-sdk'
 *
 * For OpenAI-compatible engines, the specific backend (ollama vs lmstudio vs
 * generic) is auto-detected from ENGINE_TYPE and can be overridden via the
 * OPENAI_BASE_URL env var.
 *
 * @param {object} config  - merged config object (workspace, env vars, etc.)
 * @returns {Promise<import('./base')>}
 */
async function createEngine(config = {}) {
  const engineType = (process.env.ENGINE_TYPE || 'kilocode-sdk').toLowerCase().trim();

  const enginePath = BUILTIN_ENGINES[engineType];
  if (!enginePath) {
    // Try loading as a user-supplied path
    const userPath = path.resolve(engineType);
    if (fs.existsSync(userPath) || fs.existsSync(userPath + '.js')) {
      const EngineClass = require(userPath);
      return new EngineClass(config, engineType);
    }
    throw new Error(
      `Unknown engine type "${engineType}". ` +
      `Supported: ${Object.keys(BUILTIN_ENGINES).filter(k => !BUILTIN_ENGINES[k].startsWith('./openai')).join(', ')}, ` +
      `plus any OpenAI-compatible backend (ollama, lmstudio, vllm, localai, jan, openai).`
    );
  }

  const EngineClass = require(enginePath);
  return new EngineClass(config, engineType);
}

module.exports = { createEngine, BUILTIN_ENGINES };
