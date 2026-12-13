import fs from 'node:fs';
import path from 'node:path';

/**
 * Parse a simple .env file without external dependencies.
 */
export function loadDotEnv(envPath) {
  if (!envPath || !fs.existsSync(envPath)) return {};
  const parsed = {};
  const raw = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    parsed[key] = val;
  }
  return parsed;
}

export function loadConfig({ cwd = process.cwd(), env = process.env, envFile = null } = {}) {
  const fileEnv = loadDotEnv(envFile || path.join(cwd, '.env'));
  const read = (key, fallback = '') => {
    if (env[key] !== undefined && env[key] !== '') return String(env[key]);
    if (fileEnv[key] !== undefined && fileEnv[key] !== '') return String(fileEnv[key]);
    return fallback;
  };

  const port = Number(read('COMPANION_PORT', '18890'));
  const dbPathRaw = read('COMPANION_DB_PATH', './data/companion.db');
  const dbPath = dbPathRaw === ':memory:' ? ':memory:' : path.resolve(cwd, dbPathRaw);

  const n1BaseUrl = read('COMPANION_N1_BASE_URL', 'https://api.openai.com/v1').replace(/\/+$/, '');
  const n1ApiKey = read('COMPANION_N1_API_KEY', '');
  const n1Model = read('COMPANION_N1_MODEL', 'gpt-4o-mini');

  const n2BaseUrl = (read('COMPANION_N2_BASE_URL', '') || n1BaseUrl).replace(/\/+$/, '');
  const n2ApiKey = read('COMPANION_N2_API_KEY', '') || n1ApiKey;
  const n2Model = read('COMPANION_N2_MODEL', '') || n1Model;

  return {
    host: read('COMPANION_HOST', '127.0.0.1'),
    port: Number.isInteger(port) && port >= 0 && port <= 65535 ? port : 18890,
    dbPath,
    apiToken: read('COMPANION_API_TOKEN', ''),
    timezoneOffset: read('COMPANION_TIMEZONE_OFFSET', '+08:00'),
    wakeupEnabled: read('COMPANION_WAKEUP_ENABLED', '1') !== '0',
    n1: {
      baseUrl: n1BaseUrl,
      apiKey: n1ApiKey,
      model: n1Model,
    },
    n2: {
      baseUrl: n2BaseUrl,
      apiKey: n2ApiKey,
      model: n2Model,
    },
  };
}
