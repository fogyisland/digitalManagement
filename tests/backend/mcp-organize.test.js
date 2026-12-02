'use strict';

/**
 * The MCP door can organize the library, not only read it.
 *
 * ## Why this suite exists
 *
 * The MCP tool set covered the **assets** and the **lists** of categories and
 * tags — and stopped there. So an AI client could read which categories
 * existed, and could not make one.
 *
 * That is not a feature gap, it is a **half-door**. The library's own
 * vocabulary is organised: a category tree, a set of tags, an asset that
 * belongs to a category and carries tags. Every one of those is written
 * through the HTTP door — `POST /api/v1/categories`, `PUT /api/v1/categories/:id`,
 * `DELETE /api/v1/categories/:id`, and the same three for tags. The MCP door
 * could read the results of that work and could not do the work.
 *
 * The reader of the AI client's output sees "分类：风景" and has no way to
 * create it, rename it, or remove it. The person who then asks a person to
 * do it has to leave the AI client entirely. The two doors were not the same
 * door.
 *
 * ## What is pinned here
 *
 *   1. the **tool set follows the scope** — a viewer is offered the reads
 *      and nothing else, an editor the writes, an admin the deletes. The
 *      same rule the asset tools already follow;
 *   2. the tools **do what the HTTP door does** — the same slug rules, the
 *      same "detach before deleting", the same answers;
 *   3. the changes are in the **audit trail** — the same action names the
 *      HTTP door uses, because the same change has to read the same way in
 *      the trail whichever door made it;
 *   4. a tenant's data stays in **its** tenant — a token never reaches
 *      another tenant's categories or tags, and never writes into one.
 *
 * The workflow read is pinned in the same suite: `toAsset` publishes
 * `has_workflow`, so a client can see that an asset was made by ComfyUI and
 * then cannot ask **how**. The HTTP door answers `GET /assets/:id/workflow`.
 * The MCP door could not.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const bcrypt = require('bcryptjs');
const dotenv = require('dotenv');

const { fixtureSchema } = require('./fixture-schema');
const { createDb, createPool } = require('../../src/server/lib/db');
const {
  issueMcpToken,
  decideMcpToken,
  revealMcpToken,
} = require('../../src/server/lib/mcp-tokens');

const { loadTestEnv } = require('./load-env');

// 数据库与签名密钥来自仓库 .env；INITIALIZED 必须丢掉——它描述的是
// 开发机自己那台已完成的实例，而不是夹具要启动的那一台。
loadTestEnv({ keepSecret: true });

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'src', 'server', 'server.js');

dotenv.config({ path: path.join(ROOT, '.env') });

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = parseInt(process.env.DB_PORT || '3306', 10);
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || '';

/**
 * The suite's own schema — a name no other run uses, so the cleanup only
 * touches this one and a concurrent run cannot drop it out from under this
 * one.
 */
const SCHEMA = fixtureSchema('mcp_organize');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let tmpRoot = null;
let child = null;
let port = null;
let db = null;
let control = null;
let rpcId = 0;

/**
 * @param {string} schema
 * @returns {Promise<void>}
 */
async function dropSchema(schema) {
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
  });
  try {
    await connection.query(`DROP DATABASE IF EXISTS \`${schema}\``);
  } finally {
    await connection.end();
  }
}

/**
 * @returns {Promise<number>}
 */
async function freePort() {
  const net = require('node:net');
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

/**
 * @param {number} targetPort
 * @returns {Promise<void>}
 */
async function waitForHealth(targetPort) {
  const deadline = Date.now() + 60000;
  let last = 'never answered';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${targetPort}/api/health`);
      if (response.ok) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error.message;
    }
    await sleep(200);
  }
  throw new Error(`backend did not become healthy: ${last}`);
}

/**
 * Call the admin API.
 *
 * @param {string} pathname
 * @param {object} [options]
 * @returns {Promise<{status: number, body: any}>}
 */
async function call(pathname, options = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, options);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch (error) {
    body = text;
  }
  return { status: response.status, body };
}

/**
 * Log in and keep the bearer token.
 *
 * @param {string} username
 * @param {string} password
 * @returns {Promise<string>}
 */
async function login(username, password) {
  const response = await call('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.strictEqual(
    response.status,
    200,
    `login for ${username} expected 200, got ${response.status}: ${JSON.stringify(response.body)}`,
  );
  return response.body.access_token;
}

/**
 * Speak one MCP method.
 *
 * @param {string|null} token
 * @param {string} method
 * @param {object} [params]
 * @param {object} [headers]
 * @returns {Promise<{status: number, body: any}>}
 */
async function mcp(token, method, params = {}, headers = {}) {
  rpcId += 1;
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method, params }),
  });
  const text = await response.text();
  return { status: response.status, body: parseFrame(text) };
}

/**
 * The transport answers in a frame; the payload is the JSON after it.
 *
 * @param {string} text
 * @returns {any}
 */
function parseFrame(text) {
  if (!text) return null;
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch (error) {
      return null;
    }
  }
  for (const line of trimmed.split('\n')) {
    if (line.startsWith('data:')) {
      try {
        return JSON.parse(line.slice(5).trim());
      } catch (error) {
        return null;
      }
    }
  }
  return null;
}

/**
 * The tool names the server offered.
 *
 * @param {string|null} token
 * @returns {Promise<string[]>}
 */
async function toolNames(token) {
  const response = await mcp(token, 'tools/list');
  assert.equal(response.status, 200, `tools/list must succeed: ${JSON.stringify(response.body)}`);
  const tools = response.body && response.body.result ? response.body.result.tools : [];
  return tools.map((tool) => tool.name).sort();
}

/**
 * Call a tool and read its JSON payload.
 *
 * @param {string|null} token
 * @param {string} name
 * @param {object} [args]
 * @param {object} [headers]
 * @returns {Promise<any>}
 */
async function callTool(token, name, args = {}, headers = {}) {
  const response = await mcp(token, 'tools/call', { name, arguments: args }, headers);
  assert.equal(response.status, 200, `the call must reach the server: ${JSON.stringify(response.body)}`);
  const result = response.body && response.body.result;
  if (result && result.isError) {
    throw new Error(`the tool reported an error: ${result.content[0].text}`);
  }
  const text = result && result.content ? result.content[0].text : '{}';
  return JSON.parse(text);
}

/**
 * Call a tool and read the **error** it reported.
 *
 * @param {string|null} token
 * @param {string} name
 * @param {object} [args]
 * @returns {Promise<string>} the message the model would read
 */
async function callToolExpectingError(token, name, args = {}) {
  const response = await mcp(token, 'tools/call', { name, arguments: args });
  assert.equal(response.status, 200, `the call must reach the server: ${JSON.stringify(response.body)}`);
  const result = response.body && response.body.result;
  assert.ok(
    result && result.isError,
    `the tool '${name}' should have reported an error, but it answered ${JSON.stringify(result)}`,
  );
  return result.content ? result.content[0].text : '';
}

/**
 * The trail rows for one action.
 *
 * @param {string} action
 * @returns {Promise<object[]>}
 */
async function auditRows(action) {
  const [rows] = await db.query(
    'SELECT * FROM audit_logs WHERE action = ? ORDER BY created_at ASC, id ASC',
    [action],
  );
  return rows;
}

/**
 * Log an assertion the way the other probes do.
 *
 * @param {string} what
 * @param {boolean} ok
 */
function report(what, ok) {
  console.log(`  ${what.padEnd(56)} ${ok ? 'OK' : '<-- FAILED'}`);
  assert.ok(ok, what);
}

async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-mcp-organize-'));
  const storageDir = path.join(tmpRoot, 'storage');
  fs.mkdirSync(storageDir, { recursive: true });

  await dropSchema(SCHEMA);

  port = await freePort();
  child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_NAME: SCHEMA,
      STORAGE_DIR: storageDir,
      JWT_SECRET: 'mcp-organize-secret',
      SEED_SAMPLE_ASSETS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[backend] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stdout.write(`[backend] ${chunk}`));

  try {
    await waitForHealth(port);

    const mysql = require('mysql2/promise');
    db = await mysql.createConnection({
      host: DB_HOST,
      port: DB_PORT,
      user: DB_USER,
      password: DB_PASSWORD,
      database: SCHEMA,
    });

    // Two tenants. The first holds an account per role; the second holds a
    // category and a tag that no account of the first tenant may see.
    const password = await bcrypt.hash('Organize@123456', 10);
    for (const tenant of ['org-a', 'org-b']) {
      await db.query('INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?)', [
        tenant,
        `Tenant ${tenant}`,
        tenant,
        'active',
      ]);
    }
    const userIds = {};
    let nextUserId = 1;
    for (const [username, role] of [
      ['org-viewer', 'viewer'],
      ['org-editor', 'editor'],
      ['org-admin', 'admin'],
    ]) {
      const userId = nextUserId;
      nextUserId += 1;
      userIds[username] = userId;
      await db.query(
        'INSERT INTO users (id, tenant_id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
        [userId, 'org-a', username, `${username}@dam.local`, password, role],
      );
    }
    const approverId = userIds['org-admin'];
    control = createDb(
      createPool({
        dbHost: DB_HOST,
        dbPort: DB_PORT,
        dbUser: DB_USER,
        dbPassword: DB_PASSWORD,
        dbName: SCHEMA,
      }),
    );

    // An asset with a workflow, so the workflow read has something to read.
    // The workflow is the ComfyUI document that produced the asset — it is
    // the asset's own history, and it lives in the database rather than on
    // disk.
    await db.query(
      `INSERT INTO assets (id, tenant_id, title, filename, original_name, mime_type, file_size,
         file_hash, asset_type, storage_path, source, status, library_kind, workflow_json, source_tool)
       VALUES (?, ?, ?, ?, ?, ?, 10, ?, 'image', ?, 'admin', 'ready', 'company', ?, 'comfyui')`,
      [
        'a-org-a',
        'org-a',
        'an asset with a workflow',
        'workflow.png',
        'workflow.png',
        'image/png',
        'hash-org-a',
        'originals/workflow.png',
        JSON.stringify({ node_1: { class_type: 'KSampler' } }),
      ],
    );
    await db.query(
      `INSERT INTO assets (id, tenant_id, title, filename, original_name, mime_type, file_size,
         file_hash, asset_type, storage_path, source, status, library_kind, source_tool)
       VALUES (?, ?, ?, ?, ?, ?, 10, ?, 'image', ?, 'admin', 'ready', 'company', 'comfyui')`,
      [
        'a-org-a-plain',
        'org-a',
        'an asset without a workflow',
        'plain.png',
        'plain.png',
        'image/png',
        'hash-org-a-plain',
        'originals/plain.png',
      ],
    );
    await db.query(
      `INSERT INTO assets (id, tenant_id, title, filename, original_name, mime_type, file_size,
         file_hash, asset_type, storage_path, source, status, library_kind)
       VALUES (?, ?, ?, ?, ?, ?, 10, ?, 'image', ?, 'admin', 'ready', 'company')`,
      [
        'a-org-b',
        'org-b',
        "another tenant's asset",
        'other.png',
        'other.png',
        'image/png',
        'hash-org-b',
        'originals/other.png',
      ],
    );

    // An asset whose workflow is not JSON. The HTTP door serves the bytes as
    // they came in that case, and it must not be invented into a JSON
    // document here either — so the tool says what it is.
    await db.query(
      `INSERT INTO assets (id, tenant_id, title, filename, original_name, mime_type, file_size,
         file_hash, asset_type, storage_path, source, status, library_kind, workflow_json, source_tool)
       VALUES (?, ?, ?, ?, ?, ?, 10, ?, 'image', ?, 'admin', 'ready', 'company', ?, 'comfyui')`,
      [
        'a-org-a-text',
        'org-a',
        'an asset with a text workflow',
        'text.png',
        'text.png',
        'image/png',
        'hash-org-a-text',
        'originals/text.png',
        'not json at all',
      ],
    );

    // The other tenant's organisation, which no account of `org-a` may see.
    await db.query(
      'INSERT INTO categories (id, tenant_id, name, slug, sort_order) VALUES (?, ?, ?, ?, 0)',
      ['c-org-b', 'org-b', 'Other Tenant Category', 'other-tenant-category'],
    );
    await db.query('INSERT INTO tags (id, tenant_id, name, slug) VALUES (?, ?, ?, ?)', [
      't-org-b',
      'org-b',
      'Other Tenant Tag',
      'other-tenant-tag',
    ]);

    // --- the tokens --------------------------------------------------------
    //
    // Tokens are minted against the database and then approved before use.
    // What this suite is about is the MCP layer's behaviour, and that
    // behaviour is the same whoever issued the token.
    const viewerToken = await mintTokenFor('org-viewer');
    const editorToken = await mintTokenFor('org-editor');
    const adminToken = await mintTokenFor('org-admin');

    /**
     * Apply for an MCP token, approve the application, and reveal the clear
     * token. The approval is exercised directly against this suite's handle;
     * the reveal is the owner's, through the library.
     *
     * @param {string} username
     * @returns {Promise<string>}
     */
    async function mintTokenFor(username) {
      const rows = await control.query(
        'SELECT id, tenant_id, username, role FROM users WHERE username = ?',
        [username],
      );
      const user = rows[0];
      assert.ok(user, `${username} must exist in the database`);
      const created = await issueMcpToken(control, user, {
        name: `${username} 的 MCP 接入`,
      });
      const approved = await decideMcpToken(
        control,
        created.id,
        { id: approverId },
        { action: 'approve' },
      );
      assert.ok(
        approved && approved.status === 'approved',
        `${username}'s application must be approved before the token works`,
      );
      const revealed = await revealMcpToken(
        control,
        created.id,
        { id: user.id },
        { tenantId: user.tenant_id, isSuperadmin: false },
        user.role === 'admin',
      );
      assert.ok(revealed && revealed.token, `${username}'s approved token must be revealed`);
      return revealed.token;
    }

    // --- the tool set follows the scope -------------------------------------
    console.log('\n--- the tool set follows the account ---');
    const viewerTools = await toolNames(viewerToken);
    const editorTools = await toolNames(editorToken);
    const adminTools = await toolNames(adminToken);

    // The workflow read belongs with the other reads: it says what the
    // asset is, not what may be done to it.
    report(
      'a viewer is offered the workflow read',
      viewerTools.includes('get_asset_workflow'),
    );

    report(
      'an editor is offered the category writes',
      editorTools.includes('create_category') && editorTools.includes('update_category'),
    );
    report(
      'an editor is offered the tag writes',
      editorTools.includes('create_tag') && editorTools.includes('update_tag'),
    );
    report(
      'an editor is not offered the category deletes',
      !editorTools.includes('delete_category'),
    );
    report(
      'an editor is not offered the tag deletes',
      !editorTools.includes('delete_tag'),
    );
    report(
      'an admin is offered the category and tag deletes',
      adminTools.includes('delete_category') && adminTools.includes('delete_tag'),
    );
    report(
      'a viewer is offered none of the writes',
      !viewerTools.includes('create_category') &&
        !viewerTools.includes('update_category') &&
        !viewerTools.includes('create_tag') &&
        !viewerTools.includes('update_tag') &&
        !viewerTools.includes('delete_category') &&
        !viewerTools.includes('delete_tag'),
    );

    // A tool the account may not use cannot be called.
    const refused = await mcp(viewerToken, 'tools/call', {
      name: 'create_category',
      arguments: { name: 'Refused' },
    });
    const refusedResult = refused.body && refused.body.result;
    report(
      'a viewer cannot call a write tool',
      Boolean(
        refusedResult &&
          (refusedResult.isError || refused.body.error),
      ),
    );

    // --- the catalogue tells the truth --------------------------------------
    //
    // The page publishes a catalogue so the person configuring an AI client
    // knows which tools the token unlocks. It is worth anything only if it
    // matches what the protocol really serves.
    console.log('\n--- the catalogue matches the tool set ---');
    for (const [role, realTools] of [
      ['org-viewer', viewerTools],
      ['org-editor', editorTools],
      ['org-admin', adminTools],
    ]) {
      const accessToken = await login(role, 'Organize@123456');
      const catalogue = await call('/api/v1/mcp/tools', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      assert.equal(catalogue.status, 200, `${role} must be able to read the catalogue`);
      const named = (catalogue.body.tools || []).map((tool) => tool.name).sort();
      report(
        `the catalogue for ${role} names the tools it really has`,
        named.join(',') === realTools.join(','),
      );
      report(
        `every tool in the catalogue for ${role} says what it does`,
        (catalogue.body.tools || []).every(
          (tool) =>
            typeof tool.name === 'string' &&
            tool.name &&
            typeof tool.title === 'string' &&
            tool.title &&
            typeof tool.description === 'string' &&
            tool.description.length > 0,
        ),
      );
    }

    // --- the workflow read -------------------------------------------------
    //
    // `toAsset` publishes `has_workflow`. So a client could see that an
    // asset was made by ComfyUI and then could not ask **how** — the
    // question the field raises and the door refuses to answer. The HTTP
    // door answers it: `GET /assets/:id/workflow`.
    console.log('\n--- the workflow read ---');
    const workflow = await callTool(viewerToken, 'get_asset_workflow', { id: 'a-org-a' });
    report(
      'the workflow of an asset can be read',
      workflow && workflow.workflow && workflow.workflow.node_1,
    );
    report(
      'the workflow read says the asset is made by ComfyUI',
      Boolean(workflow) && workflow.source_tool === 'comfyui',
    );
    report(
      'the workflow read says whether it is a JSON document',
      Boolean(workflow) && workflow.is_json === true,
    );

    // A workflow that is not JSON is still the asset's history. The tool
    // hands it over as the text it is, and says so — it does not invent a
    // JSON document out of it.
    const textWorkflow = await callTool(viewerToken, 'get_asset_workflow', {
      id: 'a-org-a-text',
    });
    report(
      'a workflow that is not JSON is handed over as it is',
      Boolean(textWorkflow) &&
        textWorkflow.is_json === false &&
        textWorkflow.workflow === 'not json at all',
    );

    // An asset with no workflow is not an error — it is an asset with no
    // workflow, and the door has to say so rather than invent one.
    const noWorkflow = await callToolExpectingError(
      viewerToken,
      'get_asset_workflow',
      { id: 'a-org-a-plain' },
    );
    report(
      'an asset without a workflow is told so',
      noWorkflow.toLowerCase().includes('workflow'),
    );

    // Another tenant's asset is not reachable.
    const otherTenant = await mcp(viewerToken, 'tools/call', {
      name: 'get_asset_workflow',
      arguments: { id: 'a-org-b' },
    });
    const otherResult = otherTenant.body && otherTenant.body.result;
    const otherText = otherResult && otherResult.content ? otherResult.content[0].text : '';
    report(
      "another tenant's workflow is not reachable",
      Boolean(otherResult) && !otherText.includes('KSampler'),
    );

    // --- the category writes -----------------------------------------------
    //
    // The tools have to do what the HTTP door does, not something close to
    // it. The rules the HTTP door keeps are the ones the interface relies
    // on: the slug is the identity, so it cannot be taken twice, and a
    // deleted category leaves nothing pointing at it.
    console.log('\n--- the category writes ---');
    const created = await callTool(editorToken, 'create_category', {
      name: '风景',
      description: 'the landscapes',
    });
    report(
      'an editor can create a category',
      Boolean(created && created.id && created.name === '风景'),
    );
    report(
      'the new category carries a slug',
      Boolean(created) && created.slug === '风景',
    );
    report(
      'the new category is in the tenant it was created in',
      // `toCategory` reports the tenant, so the answer must carry it — and it
      // must be the editor's own tenant, not another one's.
      Boolean(created) && created.tenant_id === 'org-a',
    );

    // The slug is the identity: a second category with the same name is the
    // same category, and the HTTP door refuses it with a 400. The MCP door
    // has to refuse it too — and say why, because the model can read the
    // reason and try a different name.
    const duplicate = await callToolExpectingError(editorToken, 'create_category', {
      name: '风景',
    });
    report(
      'a duplicate category name is refused',
      duplicate.length > 0,
    );

    // A field that is not given keeps its value.
    const renamed = await callTool(editorToken, 'update_category', {
      id: created.id,
      name: '山与水',
    });
    report(
      'an editor can rename a category',
      renamed.name === '山与水' && renamed.slug === '山与水',
    );
    report(
      'a rename that says nothing about the description leaves it alone',
      renamed.description === 'the landscapes',
    );

    // The list the interface shows has the new name in it.
    const listedCategories = await callTool(editorToken, 'list_categories');
    report(
      'the renamed category is in the listing',
      listedCategories.items.some(
        (category) => category.id === created.id && category.name === '山与水',
      ),
    );

    // The changes are in the trail, under the names the HTTP door uses.
    const categoryCreated = await auditRows('category.created');
    report(
      'creating a category is in the trail',
      categoryCreated.length === 1 && categoryCreated[0].resource_id === created.id,
    );
    const categoryUpdated = await auditRows('category.updated');
    report(
      'renaming a category is in the trail',
      categoryUpdated.length === 1 && categoryUpdated[0].resource_id === created.id,
    );

    // --- the tag writes ----------------------------------------------------
    console.log('\n--- the tag writes ---');
    const tag = await callTool(editorToken, 'create_tag', {
      name: '高清',
      color: '#ff0000',
    });
    report(
      'an editor can create a tag',
      Boolean(tag && tag.id && tag.name === '高清'),
    );
    report(
      'the new tag carries its colour',
      Boolean(tag) && tag.color === '#ff0000',
    );

    const duplicateTag = await callToolExpectingError(editorToken, 'create_tag', {
      name: '高清',
    });
    report('a duplicate tag name is refused', duplicateTag.length > 0);

    const recoloured = await callTool(editorToken, 'update_tag', {
      id: tag.id,
      color: '#00ff00',
    });
    report(
      'an editor can recolour a tag',
      recoloured.color === '#00ff00',
    );
    report(
      'a recolour that says nothing about the name leaves it alone',
      recoloured.name === '高清',
    );

    const tagCreated = await auditRows('tag.created');
    report(
      'creating a tag is in the trail',
      tagCreated.length === 1 && tagCreated[0].resource_id === tag.id,
    );

    // --- the data follows the account --------------------------------------
    console.log('\n--- the data follows the account ---');
    const otherCategories = await callTool(viewerToken, 'list_categories');
    report(
      "a token only reaches its own tenant's categories",
      otherCategories.items.every((category) => category.id !== 'c-org-b'),
    );
    const otherTags = await callTool(viewerToken, 'list_tags');
    report(
      "a token only reaches its own tenant's tags",
      otherTags.items.every((item) => item.id !== 't-org-b'),
    );

    // A write into another tenant is refused — but not by failing. The
    // tenant header is ignored for a caller who already has a tenant, so
    // the write lands in the account's own tenant and the other one is
    // untouched. What matters is the **row**, not the answer.
    const crossed = await callTool(editorToken, 'create_category', { name: 'Crossed' }, {
      'x-tenant': 'org-b',
    });
    report(
      'the crossed write lands in the account tenant',
      Boolean(crossed && crossed.id),
    );
    const [crossedRows] = await db.query(
      "SELECT COUNT(*) AS c FROM categories WHERE tenant_id = 'org-b' AND name = 'Crossed'",
    );
    report(
      "nothing was written into the other tenant",
      Number(crossedRows[0].c) === 0,
    );
    const [ownRows] = await db.query(
      "SELECT COUNT(*) AS c FROM categories WHERE tenant_id = 'org-a' AND name = 'Crossed'",
    );
    report(
      'the crossed write landed in the account tenant',
      Number(ownRows[0].c) === 1,
    );

    // --- the deletes -------------------------------------------------------
    //
    // The delete detaches what pointed at the row instead of leaving a
    // dangling reference behind: the assets lose their category, the child
    // categories lose their parent. The HTTP door does this, so the MCP
    // door has to as well — otherwise the interface shows an asset whose
    // category no longer exists.
    console.log('\n--- the deletes ---');
    const child = await callTool(editorToken, 'create_category', {
      name: '子分类',
      parent_id: created.id,
    });
    report(
      'a category can be the parent of another',
      child.parent_id === created.id,
    );

    await db.query(
      "UPDATE assets SET category_id = ? WHERE id = 'a-org-a'",
      [created.id],
    );

    const deletedCategory = await callTool(adminToken, 'delete_category', {
      id: created.id,
    });
    report(
      'an admin can delete a category',
      Boolean(deletedCategory) && deletedCategory.deleted === created.id,
    );

    const [detachedAssets] = await db.query(
      "SELECT category_id FROM assets WHERE id = 'a-org-a'",
    );
    report(
      'the assets of a deleted category lose their category',
      detachedAssets[0].category_id === null,
    );
    const [detachedChildren] = await db.query('SELECT parent_id FROM categories WHERE id = ?', [
      child.id,
    ]);
    report(
      'the children of a deleted category lose their parent',
      detachedChildren[0].parent_id === null,
    );

    const categoryDeleted = await auditRows('category.deleted');
    report(
      'deleting a category is in the trail',
      categoryDeleted.length === 1 && categoryDeleted[0].resource_id === created.id,
    );

    // A tag that carries assets has to be taken off them first, or the
    // asset_tags rows point at a tag that is gone.
    await db.query("INSERT INTO asset_tags (asset_id, tag_id, tenant_id) VALUES (?, ?, ?)", [
      'a-org-a',
      tag.id,
      'org-a',
    ]);
    const deletedTag = await callTool(adminToken, 'delete_tag', { id: tag.id });
    report(
      'an admin can delete a tag',
      Boolean(deletedTag) && deletedTag.deleted === tag.id,
    );
    const [links] = await db.query('SELECT COUNT(*) AS c FROM asset_tags WHERE tag_id = ?', [
      tag.id,
    ]);
    report(
      'the assets of a deleted tag lose the tag',
      Number(links[0].c) === 0,
    );

    const tagDeleted = await auditRows('tag.deleted');
    report(
      'deleting a tag is in the trail',
      tagDeleted.length === 1 && tagDeleted[0].resource_id === tag.id,
    );

    // --- the HTTP door and the MCP door agree ------------------------------
    //
    // The two doors change the same library. A change made through one has
    // to be visible through the other — otherwise a client that reads
    // through HTTP cannot see what an AI client did, and the interface
    // shows a half-applied change.
    console.log('\n--- the two doors agree ---');
    const httpCategories = await call('/api/v1/categories', {
      headers: { Authorization: `Bearer ${await login('org-admin', 'Organize@123456')}` },
    });
    assert.equal(httpCategories.status, 200, 'the HTTP door must list the categories');
    report(
      'a category made through MCP is visible through HTTP',
      httpCategories.body.every(
        (category) => category.tenant_id !== 'org-b',
      ) && httpCategories.body.some((category) => category.id === child.id),
    );

    console.log('\nmcp organize probe OK');
  } finally {
    if (child) {
      child.kill();
      child = null;
    }
    if (control) await control.pool.end();
    if (db) {
      await db.end();
      db = null;
    }
    await dropSchema(SCHEMA);
    if (tmpRoot) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error('[mcp-organize] failed:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
