'use strict';

/**
 * Regression checks for the fixes that came out of the post-release audit.
 *
 * These are deliberately small and in-process: each one pins a single guard
 * that used to be missing, so a future refactor cannot quietly reintroduce
 * the same hole. The end-to-end suites still cover the whole doors; this file
 * covers the exact failure that was reproduced.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createMcpServer } = require('../../src/server/lib/mcp-tools');
const { updateAsset } = require('../../src/server/lib/asset-writes');
const { clampScopes } = require('../../src/server/lib/api-key-scopes');
const { PLACEHOLDER_SECRETS } = require('../../src/server/config');
const { toolsForScopes } = require('../../src/server/lib/mcp-tool-catalogue');
const { scopesForRole } = require('../../src/server/lib/mcp-token-core');
const { statusForApplicant } = require('../../src/server/lib/tenant-registration');

async function main() {
  // A token that carries only `write` used to make `catalogueFor('list_assets')`
  // undefined and throw while the tool was being described. The POST /mcp
  // handler called it outside its try block, so a single request killed Node.
  const writeOnly = createMcpServer(
    {},
    {
      scopes: ['write'],
      scope: { tenantId: 'tenant-1', isSuperadmin: false },
      user: { id: 1, role: 'editor' },
      tenant: { id: 'tenant-1' },
    },
  );
  assert.ok(writeOnly, 'a write-only token must still build a tool set');

  // A trashed asset may only be restored through the admin-only restore
  // route. A PUT with `status: 'ready'` used to resurrect it without clearing
  // deleted_at, recounting tags or emitting asset.restored.
  await assert.rejects(
    () =>
      updateAsset(
        {},
        { tenantId: 'tenant-1', isSuperadmin: false },
        {
          id: 'trashed',
          tenant_id: 'tenant-1',
          status: 'deleted',
          description: null,
          category_id: null,
        },
        { status: 'ready' },
      ),
    (error) => error && error.code === 'USE_RESTORE_ENDPOINT',
    'a deleted asset must not be revived through the update route',
  );

  // Re-enabling a strong key must re-clamp it to the caller's role. Without
  // this, an editor could switch a disabled `*` key back on.
  const editorScopes = clampScopes('*', 'editor');
  assert.ok(!editorScopes.includes('*'), 'an editor may not hold a `*` key');
  assert.deepEqual(editorScopes.sort(), ['read', 'upload', 'write']);

  // The signing key in docker-compose.yml is public. It must be treated as a
  // placeholder so the boot warning fires and the wizard asks for a new one.
  assert.ok(
    PLACEHOLDER_SECRETS.includes('please-change-me-in-production-32chars-minimum'),
    'the compose key must be recognised as a placeholder',
  );

  // The three MCP layers must stay separate: an asset editor gets no account
  // management, a tenant administrator gets no platform tools, and only a
  // platform administrator gets both.
  const editorTools = toolsForScopes(scopesForRole('editor')).map((tool) => tool.name);
  const adminTools = toolsForScopes(scopesForRole('admin')).map((tool) => tool.name);
  const platformTools = toolsForScopes(scopesForRole('superadmin')).map((tool) => tool.name);
  assert.ok(!editorTools.includes('create_user'));
  assert.ok(adminTools.includes('create_user') && adminTools.includes('approve_mcp_request'));
  assert.ok(!adminTools.includes('create_tenant'));
  assert.ok(platformTools.includes('create_tenant') && platformTools.includes('create_user'));
  assert.ok(platformTools.includes('resolve_token_binding'));

  // Every in-app page lives under /app. The router keeps legacy redirects such
  // as `library/* -> /app/library`, but those redirects DROP the `:id` and any
  // query string. A link to `/library/<id>` therefore opens the list instead
  // of the asset, and `/jobs?job_id=x` loses its filter. Scan the client for
  // bare in-app navigation targets so the next new page cannot repeat it.
  const bareAppTarget =
    /(?:\bnavigate\(|\bto=\{?|\bhref=\{?)\s*["'`]\/(library|jobs|import|organize|audit|integrations|comfy-nodes|settings|users|mcp-access|tenants)(?:\/|\?|["'`])/;
  assert.match(
    'navigate(`/library/abc`)',
    bareAppTarget,
    'the nav-path rule must still catch a bare detail link',
  );
  const clientRoot = path.join(__dirname, '..', '..', 'src', 'client');
  const badTargets = [];
  const visitDir = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visitDir(full);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        fs.readFileSync(full, 'utf8')
          .split(/\r?\n/)
          .forEach((line, index) => {
            if (bareAppTarget.test(line)) {
              badTargets.push(`${path.relative(clientRoot, full)}:${index + 1}: ${line.trim()}`);
            }
          });
      }
    }
  };
  visitDir(clientRoot);
  assert.deepEqual(
    badTargets,
    [],
    `in-app links must keep the /app prefix (legacy redirects drop ids and queries):\n` +
      badTargets.map((line) => `  - ${line}`).join('\n'),
  );

  // A tenant application is found only by id AND its private token. An email
  // alone is not a credential, and a wrong token must read as "not found".
  const registrationToken = 'applicant-private-token';
  const tokenDigest = require('node:crypto')
    .createHash('sha256')
    .update(registrationToken)
    .digest('hex');
  const fakeRegistrationDb = {
    prepare: () => ({
      get: (params) => {
        assert.equal(params[1], tokenDigest, 'only the token digest may be queried');
        return { id: 'app-1', status: 'pending' };
      },
    }),
  };
  assert.equal(
    (await statusForApplicant(fakeRegistrationDb, 'app-1', registrationToken)).status,
    'pending',
  );
  assert.equal(await statusForApplicant(fakeRegistrationDb, 'app-1', ''), null);

  console.log('regression fixes OK — every audited guard holds');
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
