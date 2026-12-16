import test from 'node:test';
import assert from 'node:assert/strict';
import { createUiServer } from '../src/ui/server.js';

test('Local Web UI server serves HTML and /api/projects on 127.0.0.1', async () => {
  const server = createUiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Vlog <span>Studio</span>'));

    const projRes = await fetch(`${base}/api/projects`);
    assert.equal(projRes.status, 200);
    const data = await projRes.json();
    assert.ok(Array.isArray(data.projects));
  } finally {
    server.close();
  }
});
