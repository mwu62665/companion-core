#!/usr/bin/env node
import { loadConfig } from './config.mjs';
import { CompanionDB } from './db.mjs';
import { createCompanionServer } from './server.mjs';

const cmd = process.argv[2] || 'start';
const config = loadConfig();
const db = new CompanionDB(config.dbPath);

if (cmd === 'stats') {
  console.log(JSON.stringify({ dbPath: config.dbPath, stats: db.getStats() }, null, 2));
  db.close();
  process.exit(0);
}

if (cmd !== 'start') {
  console.error(`Usage: companion-core [start | stats]`);
  db.close();
  process.exit(1);
}

const { server, startWakeupLoop, stopWakeupLoop } = createCompanionServer({ db, config });

server.listen(config.port, config.host, () => {
  startWakeupLoop();
  console.log(`companion-core listening on http://${config.host}:${config.port}`);
  console.log(`SQLite DB: ${config.dbPath}`);
  if (!config.n1.apiKey) {
    console.log('Note: COMPANION_N1_API_KEY is not set yet. Copy .env.example to .env to enable live LLM chat.');
  }
});

function shutdown() {
  stopWakeupLoop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
