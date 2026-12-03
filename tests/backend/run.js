'use strict';

/**
 * Backend test runner.
 *
 * Every suite in this directory is a standalone script: it boots what it
 * needs, asserts on its own and exits non-zero when it fails. This runner
 * executes them in order and prints one summary, so a broken suite names
 * itself instead of disappearing behind the next one.
 *
 * The order is cheapest-first: the pure library checks run before the
 * suites that boot a server.
 */

const path = require('node:path');
const { spawn } = require('node:child_process');

/** The suites, in the order they run. */
const SUITES = [
  'regression-fixes.test.js',
  'mcp-approval.test.js',
  'env-file.test.js',
  'audit.test.js',
  // A malformed URL is the caller's mistake, and a database error is the
  // server's: neither one may be answered with a 500 that names the schema.
  'storage-path.test.js',
  'error-response.test.js',
  'net-size-limit.test.js',
  // The SSRF guard has to *pin* the address it checked, not just check it:
  // a name that answers with a public address the first time and the
  // loopback the second must not get in.
  'ssrf-guard.test.js',
  // The browser is told what it may believe about a response. The instance
  // serves user-uploaded files back from its own origin, so the headers are
  // what keeps a stored SVG's `<script>` from running here.
  'security-headers.test.js',
  // The build output is cached for a year and the shell is not. The names
  // carry a content hash, so the hashed products never change under their
  // own names — the one-hour cache the server used meant every visitor
  // downloaded 1.5 MB again every hour, forever.
  'frontend-static.test.js',
  // The library stores what it is given and serves it back from this
  // origin. A file the browser parses as a document is a page the uploader
  // wrote, so there is a list of what may be stored at all.
  'upload-types.test.js',
  // Per-person and per-tenant storage ceilings, and the personal workflow
  // library a ComfyUI node writes. Both are pure arithmetic/file-shape checks;
  // no cloud account is needed.
  'quota.test.js',
  'personal-workflows.test.js',
  // Removing a person must stop the credentials that spoke for them.
  'credential-revocation.test.js',
  // The S3, Azure and Baidu adapters are checked on the parts a provider
  // verifies: SigV4 derivation and the object path each backend builds.
  'storage-backends.test.js',
  // A file that names no folder is filed under its media type and the day it
  // arrived, and the row records the backend that really took it — not the
  // one the settings page names. A row that said `baidu` while the bytes were
  // on the platform disk made every later read answer 400.
  'day-folder.test.js',
  // ComfyUI 节点：一个 node_key 在一个租户里只有一行（重复宣告是刷新，不是新增），
  // 心跳写的是 UTC、读的也是 UTC。这个模块原先**一条测试都没有**——路由表扫描
  // 和前端的静态检查都不读它的逻辑，所以它每个分支坏掉，套件都还是绿的。
  'comfy-nodes.test.js',
  // 「我的资料」读的是**一个人**，不是租户配置：路由对所有登录账号开放，
  // 只读调用者自己的行，配额复用上传门禁那套算法。租户管理员也是用户，
  // 只把资料页给管理员看，其他人就永远看不到自己的用量。
  'profile-scope.test.js',
  // 个人库只属于个人：列表与单条读取必须用同一条可见性规则，
  // 否则同租户的人互相看得见对方的个人文件。
  'personal-library-scope.test.js',
  // 凭据的申请入口必须存在，且低权限的人也能走：MCP 的「申请令牌」在嵌入
  // 视图里曾经被连着头部一起藏掉；API Key 的创建曾经要求 editor，
  // viewer 提交会 403。
  'credential-apply.test.js',
  // 账号属于哪个租户是**事实**，不是选择。普通账号登录时若把 tenantId 清成
  // null，所有按租户取数的页面都会显示「请先选租户」——而他没有可选的。
  'tenant-membership.test.js',
  // The login door is the only door that cannot ask who you are — so it is
  // the only door that has to count. A door with no failure counter has no
  // speed limit, and the credential lookup behind it read every column of
  // every account that shared the name.
  'login-throttle.test.js',
  // The route scanner reads the source to rebuild the route table. If it
  // stops seeing the mounted routes, the front↔back contract guard
  // degrades into a no-op — silently. This suite compares the two.
  'route-table.test.js',
  // A tenant's counts cost one query and only count what the interface
  // shows — the registry walks the tenants, so a per-tenant query each is
  // the difference between a console that opens and one that does not.
  'tenant-counts.test.js',
  'webhook.test.js',
  // The tenant events: `tenant.created` and `tenant.updated` are in the
  // vocabulary and the interface offers them, so they have to fire — and
  // they have to fire at the tenant's own endpoints, not at everyone's.
  'tenant-events.test.js',
  'manifest.test.js',
  'manifest-startup.test.js',
  'webhook.smoke.js',
  'init.test.js',
  // The wizard has to survive a reload. The database step reported itself
  // as unfinished because it waited for a tenant — and a tenant is created
  // by the administrator step, one step later. Each step waits for the
  // other, and the operator is stuck.
  'init-resume.test.js',
  // Before setup the browser belongs on `/init`; after setup `/init` is gone.
  // Without the gate a fresh instance shows a login form nobody can use, and
  // an initialized one keeps offering the wizard.
  'setup-gate.test.js',
  // The explicit lock the wizard writes: `INITIALIZED=true` outranks every
  // derived check, so a lost key or administrator cannot reopen setup.
  'init-marker.test.js',
  // The seed step writes to the database the wizard is pointed at. Before the
  // database step has run, nothing points anywhere — and the step used to
  // connect anyway, answering 500 or creating a schema named "undefined".
  'init-seed-guard.test.js',
  // A fresh installation has **no tenant** — the wizard makes a platform
  // administrator (a superadmin on the wildcard tenant) and nothing else.
  // The first tenant is created from the platform console, by that account.
  'platform-admin.test.js',
  // 租户自助注册：公开申请只写待审批行，平台管理员批准后才创建租户和租户
  // 管理员，拒绝则不创建任何租户——申请、审批、登录、拒绝四道关卡回归。
  'tenant-registration.test.js',
  // The project ships a public signing key so a fresh checkout boots. It is
  // in the repository, so an instance that keeps it signs tokens anybody can
  // forge — the wizard has to replace it, and the status it shows has to
  // treat it as "no key chosen yet" so the operator is still asked.
  'placeholder-secret.test.js',
  // An instance with no database has to serve the setup wizard. The banner
  // used to ask for the accounts before `app.listen`, and the database was
  // not there yet — so the process died and the wizard was unreachable.
  'absent-db.probe.js',
  // The request log's retention sweep: it has to say how many rows it
  // dropped, or the operator never sees it working.
  'request-log.test.js',
  // The status filter has to filter. The `3xx` class had no case, and an
  // unknown filter means "no filter" — so `status_class=3xx` returned
  // **every** request. A filter that returns more than the unfiltered call
  // does not look broken; it looks like a quiet period.
  'request-log-status.test.js',
  // The seed is the number that reproduces a picture — it has to survive
  // the string the ComfyUI node sends.
  'seed.test.js',
  // The seed creates no account. It used to create `admin / Admin@123456`
  // — a password published in this repository — so a fresh instance came up
  // with a door anybody could open. The setup wizard makes the account now,
  // and a boot with no administrator has to say where to make one.
  'seed-admin.test.js',
  // The standalone `npm run seed` script: it used to call the sample-asset
  // helper without a tenant, so on an installation with no tenant it wrote
  // rows that belonged to nobody — and said it had generated them anyway.
  'seed-script.test.js',
  // The delivery door is the one an external system uses, and it read the
  // seed with a different parser than every other door: a fractional seed
  // lost its fraction and junk became a number.
  'delivery-seed.test.js',
  // A key may not be stronger than the account that made it: the MCP token
  // was clamped by the role and the API key was not, so a viewer could mint
  // a credential that deletes.
  'api-key-scopes.test.js',
  // A token acts on its own scopes, not on its maker's role. The stored
  // scopes used to be decoration — the interface showed a read-only token
  // and the door handed it the delete tool.
  'mcp-token-scopes.test.js',
  // The MCP door writes a trail. It changed the same things the HTTP door
  // changes and wrote nothing — so a tenant administrator asking "who
  // deleted this asset?" got an answer for one door and none for the other.
  'mcp-audit.test.js',
  // The doors that push files write a trail too. The delivery door is the
  // one an external system uses and the chunked door the one a caller uses
  // for a file too big to send in one piece — both made changes and wrote
  // nothing, so "who put this asset here?" answered "nothing happened".
  'door-audit.test.js',
  'server.test.js',
  // The shutdown module's own contract: a resource handed over as a getter
  // is resolved when the shutdown runs, not when it was handed over. The
  // wizard rebinds the pool onto another database, so a pool captured at
  // boot is the pool from before the wizard ran — closing it leaves the
  // pool in use open.
  'shutdown-module.test.js',
  // A server that is asked to stop has to release the port and the pool.
  // It used to install no handler for the stop signals at all, so the exit
  // was abrupt and the port stayed in the kernel's table — the next start
  // answered `EADDRINUSE` against a process nobody had just launched.
  'shutdown.test.js',
  // The platform administrator's write path: a write has to name a concrete
  // tenant, and the `X-Tenant` header is not a way out of one.
  'superadmin.probe.js',
  // The MCP endpoint: the tool set follows the account's role, and the data
  // follows the account's tenant.
  'mcp.probe.js',
  // The MCP door can organise the library, not only read it: the workflow
  // of an asset, and the categories and the tags it is sorted into. The
  // tools have to do what the HTTP door does — the same slug rules, the
  // same "detach before deleting", the same entries in the trail.
  'mcp-organize.test.js',
  // The storage door: a file is served only through a signed URL. An
  // unsigned request must be refused, or any anonymous caller can read
  // another tenant's originals.
  'storage.probe.js',
  // The plan's end-state, end to end: an empty database walks the whole
  // `/init` flow and the ingest door files what it says it filed.
  'acceptance.probe.js',
];

/**
 * Run one suite and resolve with its exit code.
 *
 * @param {string} file the file name inside `tests/`
 * @returns {Promise<number>} 0 when the suite passed
 */
function runSuite(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, file)], {
      stdio: 'inherit',
      cwd: path.join(__dirname, '..', '..'),
    });
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(code);
    };
    // A suite that hangs on an open handle must fail by name, not hold the
    // whole run open forever. `server.test.js` legitimately boots nine real
    // servers and takes several minutes, so the ceiling has to clear that.
    const timeoutMs = 600000;
    const timeout = setTimeout(() => {
      console.error(`[test] ${file} timed out after ${timeoutMs / 1000}s — killing it`);
      child.kill();
      finish(1);
    }, timeoutMs);
    child.on('error', (error) => {
      console.error(`[test] could not start ${file}: ${error.message}`);
      finish(1);
    });
    child.on('exit', (code, signal) => {
      if (signal !== null) {
        console.error(`[test] ${file} was killed by ${signal}`);
        finish(1);
        return;
      }
      finish(code === null ? 1 : code);
    });
  });
}

/**
 * Run every suite and report.
 *
 * @returns {Promise<void>}
 */
async function main() {
  const failures = [];

  for (const suite of SUITES) {
    console.log(`\n[test] ==== ${suite} ====`);
    const code = await runSuite(suite);
    if (code !== 0) failures.push(suite);
  }

  console.log('\n[test] ==== summary ====');
  if (failures.length === 0) {
    console.log(`[test] all ${SUITES.length} suite(s) passed`);
    return;
  }
  for (const suite of failures) {
    console.error(`[test] FAILED: ${suite}`);
  }
  throw new Error(`${failures.length} of ${SUITES.length} suite(s) failed`);
}

main().catch((error) => {
  console.error('[test]', error && error.message ? error.message : error);
  process.exit(1);
});
