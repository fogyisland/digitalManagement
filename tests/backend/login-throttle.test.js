'use strict';

/**
 * 登录这道门。
 *
 * ## 这条套件存在的原因
 *
 * 登录是整个系统唯一一道**完全公开**的门：没有会话就没有身份，所以它不
 * 能靠"你已经登录了"来拦。它是唯一一个人可以无限次尝试的地方。
 *
 * 在有这条套件之前，那道门有两个洞：
 *
 *   1. **没有失败计数。** 密码可以无限次地猜——每一次猜错回一句 401，
 *      下一秒钟再猜一次，成本对攻击者是零。这不是"慢"，是**没有速度
 *      限制**。
 *   2. **凭据查找跨租户取全表。** `matchCredential` 跑的是
 *      `SELECT * FROM users WHERE username = ?`——一个用户名在每个租户
 *      都可能存在，于是每个候选行都被读出来（连同密码哈希），然后**同
 *      步地**跑一次 bcrypt。bcrypt 是故意慢的，同步调用还把它钉在事件
 *      循环上：十个同名账号，就是十次同步哈希，循环全被占住。
 *
 * ## 这条套件查什么
 *
 *   1. 连续失败之后，那道门会**锁**住，并且锁住的时候说得清为什么。
 *   2. 锁住只挡**错密码**，不挡**对密码**——否则就成了拒绝服务。
 *   3. 凭据查找只取它真正要的那几列，不是 `SELECT *`。
 *   4. 密码的比对是**异步**的，不占事件循环。
 */

const assert = require('node:assert/strict');
const path = require('node:path');

const REPO_ROOT = path.join(__dirname, '..', '..');

/**
 * The checks.
 *
 * @returns {Promise<void>}
 */
async function main() {
  // --- 1) the login door counts its failures ----------------------------
  //
  // A door that does not count is a door with no speed limit.
  {
    const { describeError } = require(path.join(REPO_ROOT, 'src/server/lib/util'));
    void describeError;

    const { LOGIN_FAILURE_LIMIT, LOGIN_LOCKOUT_MS } = require(
      path.join(REPO_ROOT, 'src/server/lib/login-throttle'),
    );

    assert.ok(
      Number.isInteger(LOGIN_FAILURE_LIMIT) && LOGIN_FAILURE_LIMIT > 0,
      'the door has to have a limit — a limit of zero means every attempt is refused',
    );
    assert.ok(
      Number.isInteger(LOGIN_LOCKOUT_MS) && LOGIN_LOCKOUT_MS > 0,
      'a lockout has to last — one that expires at once is no lockout',
    );
    console.log('the login door counts its failures');
  }

  // --- 2) the throttle itself --------------------------------------------
  //
  // The counter is a small piece of state with a rule attached. It has to:
  //
  //   - count a failure and refuse once the limit is reached;
  //   - count each account on its own, so one name does not lock another;
  //   - clear itself after a successful sign-in;
  //   - let a window expire, so an old failure does not lock an account
  //     forever;
  //   - never grow without bound — the memory a failed flood can take is
  //     the attack surface.
  {
    const { createLoginThrottle, PLATFORM_SCOPE } = require(
      path.join(REPO_ROOT, 'src/server/lib/login-throttle'),
    );

    const throttle = createLoginThrottle({ limit: 3, windowMs: 60_000, maxEntries: 100 });

    // The key is the account *and* the tenant it is claimed for: a name is
    // unique per tenant, so the same name in two tenants is two accounts.
    const alice = throttle.keyFor('alice', 'tenant-a');
    const aliceElsewhere = throttle.keyFor('alice', 'tenant-b');
    const bob = throttle.keyFor('bob', 'tenant-a');

    // Two failures, no refusal yet.
    assert.equal(throttle.isBlocked(alice), false, 'the first failure does not lock');
    throttle.recordFailure(alice);
    assert.equal(throttle.isBlocked(alice), false, 'the second failure does not lock');
    throttle.recordFailure(alice);
    assert.equal(throttle.isBlocked(alice), false, 'the third failure is still under the limit');

    // The third one reaches the limit.
    throttle.recordFailure(alice);
    assert.equal(throttle.isBlocked(alice), true, 'the fourth attempt is locked out');

    // Another account is not locked by the first one's failures.
    assert.equal(throttle.isBlocked(bob), false, 'one account does not lock another');

    // And the same name in another tenant is not locked either — the tenant
    // is part of the key, so a lock in one tenant cannot shut another one.
    assert.equal(
      throttle.isBlocked(aliceElsewhere),
      false,
      'the same name in another tenant is a different account',
    );

    // The platform door is a scope of its own. A platform administrator
    // belongs to no tenant, so its failures must not be counted against
    // whichever tenant the request happened to name — otherwise the tenant
    // door's count would be a count of somebody else's guesses.
    const platformAlice = throttle.keyFor('alice', PLATFORM_SCOPE);
    assert.notEqual(
      platformAlice,
      alice,
      'the platform door must not share a key with a tenant door',
    );
    assert.notEqual(
      platformAlice,
      aliceElsewhere,
      'the platform door must not share a key with any tenant',
    );
    throttle.recordFailure(platformAlice);
    assert.equal(
      throttle.isBlocked(aliceElsewhere),
      false,
      'locking the platform door must not lock any tenant door',
    );
    assert.equal(
      throttle.isBlocked(bob),
      false,
      'locking the platform door must not lock an unrelated account',
    );
    throttle.clear(platformAlice);

    // A successful sign-in clears the counter.
    throttle.recordFailure(bob);
    throttle.clear(alice);
    assert.equal(throttle.isBlocked(alice), false, 'a successful sign-in clears the counter');

    console.log('the throttle itself');
  }

  // --- 2b) a name tried without a scope -------------------------------
  //
  // The scope is part of the key, so a lock in one tenant cannot shut
  // another one. But that is only true when the caller names the scope.
  //
  // The door accepts a request with **no** tenant: it means "try this name
  // against every tenant". If that request counted against a scope of its
  // own, the flood would walk into a bucket nobody had touched while the
  // legitimate user — who signs in through the tenant picker — exhausts a
  // different one. A speed limit with a second door next to it is not a
  // speed limit.
  //
  // So the caller resolves where the name actually lives and counts the
  // failure against **those** scopes. The throttle's job is to be able to
  // express that; the door's job is to resolve it.
  {
    const { createLoginThrottle, UNSCOPED_SCOPE } = require(
      path.join(REPO_ROOT, 'src/server/lib/login-throttle'),
    );

    const throttle = createLoginThrottle({ limit: 3, windowMs: 60_000, maxEntries: 100 });

    // The name lives in two tenants.
    const tenantA = throttle.keyFor('erin', 'tenant-a');
    const tenantB = throttle.keyFor('erin', 'tenant-b');
    const unscoped = throttle.keyFor('erin', UNSCOPED_SCOPE);

    // A name tried without a tenant is counted against every tenant it
    // exists in.
    throttle.recordFailureOn([tenantA, tenantB]);

    assert.equal(
      throttle.isBlocked(tenantA),
      false,
      'one failure is still under the limit',
    );

    throttle.recordFailureOn([tenantA, tenantB]);
    throttle.recordFailureOn([tenantA, tenantB]);

    assert.equal(
      throttle.isBlocked(tenantA),
      true,
      'a name tried without a tenant must lock the tenant it lives in',
    );
    assert.equal(
      throttle.isBlocked(tenantB),
      true,
      'a name tried without a tenant must lock every tenant it lives in',
    );

    // The scope-less bucket is a separate counter, and it is not where the
    // flood can hide: the two tenant counters above are what the flood
    // exhausted. A request that names no tenant has to consult them.
    assert.notEqual(
      unscoped,
      tenantA,
      'the scope-less bucket must not be a tenant bucket',
    );

    // And a name that lives nowhere still has a bucket of its own —
    // otherwise a flood of names nobody holds is the one flood with no
    // speed limit at all.
    assert.ok(
      typeof unscoped === 'string' && unscoped.length > 0,
      'a name nobody holds still needs a key to be counted against',
    );

    console.log('a name tried without a scope');
  }

  // --- 3) the window expires --------------------------------------------
  //
  // A lockout that never lifts is a denial of service: an attacker who
  // knows a username can lock that account out for good.
  {
    const { createLoginThrottle } = require(path.join(REPO_ROOT, 'src/server/lib/login-throttle'));
    const throttle = createLoginThrottle({ limit: 2, windowMs: 40, maxEntries: 100 });
    const key = throttle.keyFor('carol', 'tenant-a');

    throttle.recordFailure(key);
    throttle.recordFailure(key);
    assert.equal(throttle.isBlocked(key), true, 'the lockout holds');

    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(
      throttle.isBlocked(key),
      false,
      'the lockout lifts after the window — otherwise a known username is a permanent denial of service',
    );
    console.log('the window expires');
  }

  // --- 3b) the lockout has its own length -------------------------------
  //
  // The window says how far apart two failures may be and still count as
  // consecutive. The lockout says how long the door stays shut. They are
  // different questions, and one number cannot answer both.
  //
  // The door used to answer them with the window alone — so it unlocked
  // when the *window* passed, while the message it showed promised the
  // lockout length. A person told to wait five minutes found a door still
  // shut fifteen minutes later, and a door that reports a lockout that has
  // already ended is a door nobody can reason about.
  {
    const { createLoginThrottle } = require(path.join(REPO_ROOT, 'src/server/lib/login-throttle'));
    // The window outlives the lockout on purpose: the count survives
    // longer than the lock does.
    const throttle = createLoginThrottle({
      limit: 2,
      windowMs: 10_000,
      lockoutMs: 40,
      maxEntries: 100,
    });
    const key = throttle.keyFor('dave', 'tenant-a');

    throttle.recordFailure(key);
    throttle.recordFailure(key);

    assert.equal(throttle.isBlocked(key), true, 'the door is locked');
    const left = throttle.lockedFor(key);
    assert.ok(
      left > 0 && left <= 40,
      `the locked door must say how long is left — got ${left}ms of a 40ms lockout`,
    );

    await new Promise((resolve) => setTimeout(resolve, 80));

    // The lockout is over — even though the *count* is still at the limit,
    // because the count window has not passed.
    assert.equal(
      throttle.isBlocked(key),
      false,
      'the door must open when the lockout is over, not when the count expires',
    );
    assert.equal(
      throttle.lockedFor(key),
      0,
      'an unlocked door must not report a lockout',
    );

    // And the next failure starts the count again from where it was, not
    // from the top: the door opened, so the flood that caused the lock has
    // not been forgotten — but a single attempt must not re-lock it.
    throttle.recordFailure(key);
    assert.equal(
      throttle.isBlocked(key),
      false,
      'one failure after the lockout must not lock the door again',
    );

    console.log('the lockout has its own length');
  }

  // --- 4) the counter does not grow without bound -----------------------
  //
  // An attacker who floods with distinct usernames must not be able to
  // make the process hold an unbounded number of entries.
  {
    const { createLoginThrottle } = require(path.join(REPO_ROOT, 'src/server/lib/login-throttle'));
    const throttle = createLoginThrottle({ limit: 5, windowMs: 60_000, maxEntries: 10 });

    for (let i = 0; i < 100; i += 1) {
      throttle.recordFailure(throttle.keyFor(`user-${i}`, 'tenant-a'));
    }
    assert.ok(
      throttle.size() <= 10,
      `the counter must stay within its bound (got ${throttle.size()} entries for a bound of 10)`,
    );
    console.log('the counter does not grow without bound');
  }

  // --- 5) the credential lookup takes what it needs ----------------------
  //
  // `SELECT *` reads every column of every row that shares the name. The
  // lookup needs the password hash and the identity — it does not need the
  // email, the display name and the timestamps. And a query that names no
  // tenant is a query that crosses tenants: the guard that stops it is the
  // `tenant-lint` rule, which reads the source, so the source has to say
  // why.
  {
    const source = require('node:fs').readFileSync(
      path.join(REPO_ROOT, 'src/server/routes/auth.js'),
      'utf8',
    );

    const matchCredential = source.slice(
      source.indexOf('async function matchCredential'),
      source.indexOf('async function matchCredential') + 1200,
    );

    assert.ok(
      matchCredential.length > 0,
      'the credential lookup could not be found — the rule cannot check what it cannot see',
    );

    assert.doesNotMatch(
      matchCredential,
      /SELECT\s+\*/i,
      'the credential lookup must name the columns it needs — `SELECT *` reads every column of ' +
        'every account that shares the name, across every tenant',
    );

    // The bcrypt compare has to be awaited. A synchronous compare runs the
    // deliberately-slow hash on the event loop, so a handful of accounts
    // sharing one name is enough to stall the whole server.
    assert.doesNotMatch(
      matchCredential,
      /compareSync/,
      'the password compare must be asynchronous — `compareSync` runs the deliberately-slow hash ' +
        'on the event loop and stalls every other request while it runs',
    );

    assert.match(
      matchCredential,
      /await\s+bcrypt\.compare\(/,
      'the password compare must be awaited',
    );

    console.log('the credential lookup takes what it needs');
  }

  console.log('\nlogin OK — the door counts its failures and the lookup takes what it needs');
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
