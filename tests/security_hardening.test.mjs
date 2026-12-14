import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

describe('Security & Contract Hardening Offline Checks', () => {
  it('tenant-scope.ts rejects path traversal and URL-control chars in tenant_id', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'mcp-server/src/tenant-scope.ts'), 'utf8');
    assert.match(src, /requested\.includes\("\.\."\)/);
    assert.ok(src.includes("/[\\/\\\\?#\\x00]/.test(requested)"));
  });

  it('no hardcoded GitHub personal access tokens remain in scripts/', () => {
    const scriptsDir = path.join(REPO_ROOT, 'scripts');
    for (const entry of fs.readdirSync(scriptsDir)) {
      const full = path.join(scriptsDir, entry);
      if (!fs.statSync(full).isFile()) continue;
      const content = fs.readFileSync(full, 'utf8');
      assert.ok(!/ghp_[A-Za-z0-9]{20,}/.test(content), `Hardcoded GitHub PAT found in scripts/${entry}`);
    }
  });

  it('TypeScript SDK encodes sandbox/project/storage/rest path parameters', () => {
    const clientTs = fs.readFileSync(path.join(REPO_ROOT, 'sdk/typescript/src/client.ts'), 'utf8');
    assert.ok(!clientTs.includes('`/v1/sandboxes/${id}`'));
    assert.ok(!clientTs.includes('`/api/v1/projects/${slug}/deploy`'));

    const sandboxTs = fs.readFileSync(path.join(REPO_ROOT, 'sdk/typescript/src/sandbox.ts'), 'utf8');
    assert.ok(!sandboxTs.includes('/v1/sandboxes/${this.id}'));

    const mnemonTs = fs.readFileSync(path.join(REPO_ROOT, 'sdk/typescript/src/mnemon.ts'), 'utf8');
    assert.ok(mnemonTs.includes('_encodeStorageKey'));
    assert.ok(!mnemonTs.includes('`/rest/v1/${tenantId}/${table}`'));
  });

  it('sdk/github-action/src/index.ts sets AbortSignal.timeout on all fetch calls', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'sdk/github-action/src/index.ts'), 'utf8');
    const fetchCount = (src.match(/await fetch\(/g) || []).length;
    const timeoutCount = (src.match(/AbortSignal\.timeout\(/g) || []).length;
    assert.equal(fetchCount, 3);
    assert.equal(timeoutCount, 3);
  });
});
