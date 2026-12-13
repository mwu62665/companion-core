import test from 'node:test';
import assert from 'node:assert/strict';
import { CompanionDB } from '../src/db.mjs';
import { loadConfig } from '../src/config.mjs';
import { createCompanionServer } from '../src/server.mjs';

test('HTTP server enforces authorizeRequest on /v1/* and runs full zero-start persona lifecycle', async () => {
  const db = new CompanionDB(':memory:');
  const config = loadConfig({
    env: { COMPANION_HOST: '127.0.0.1', COMPANION_PORT: '0', COMPANION_WAKEUP_ENABLED: '0' },
  });
  const mockLlm = {
    async chat() {
      return { content: 'Hello from your new persona!', toolCalls: [] };
    },
  };

  const { server } = createCompanionServer({ db, config, llmClient: mockLlm });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Public health is 200
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);

    // 2. Unauthenticated /v1/* must return 401
    const unauth = await fetch(`${base}/v1/overview`);
    assert.equal(unauth.status, 401);

    // 3. Local-auth cookie handshake
    const hs = await (await fetch(`${base}/v1/local-auth`)).json();
    assert.equal(hs.ok, true);
    const exRes = await fetch(`${base}/v1/local-auth/exchange`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nonce: hs.nonce }),
    });
    assert.equal(exRes.status, 200);
    const cookie = exRes.headers.get('set-cookie').split(';')[0];
    const headers = { 'content-type': 'application/json', cookie };

    // 4. Overview starts with 0 personas
    const ov = await (await fetch(`${base}/v1/overview`, { headers })).json();
    assert.equal(ov.personas.length, 0);

    // 5. Create persona from scratch
    const createdRes = await fetch(`${base}/v1/personas`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'orion',
        displayName: 'Orion',
        roleTitle: 'Coding Partner',
        coreIdentity: 'Grounded engineering companion.',
      }),
    });
    assert.equal(createdRes.status, 201);

    // 6. Chat turn works end-to-end
    const chatRes = await (
      await fetch(`${base}/v1/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ personaId: 'orion', message: 'Hi Orion!' }),
      })
    ).json();
    assert.equal(chatRes.ok, true);
    assert.equal(chatRes.reply, 'Hello from your new persona!');

    // 7. Knowledge, Schedule, and Board routes work
    const kbRes = await fetch(`${base}/v1/knowledge`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ personaId: 'orion', layer: 'shared', title: 'Convention', content: 'Use UTF-8.' }),
    });
    assert.equal(kbRes.status, 201);

    const schedRes = await fetch(`${base}/v1/schedules`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ personaId: 'orion', title: 'Evening Review', delayMinutes: 30 }),
    });
    assert.equal(schedRes.status, 201);

    const boardRes = await fetch(`${base}/v1/board`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ authorId: 'owner', targetId: 'orion', topic: 'Welcome', content: 'Ready to roll.' }),
    });
    assert.equal(boardRes.status, 201);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
