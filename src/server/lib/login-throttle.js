'use strict';

/**
 * 登录门上的失败计数。
 *
 * ## 为什么这道门需要它
 *
 * 登录是整个系统**唯一一道完全公开的门**。别的门可以问"你已经登录了吗"
 * ——它们有会话可以问。登录门没有会话，所以它不能靠身份来拦，它是唯一
 * 一个任何人都能无限次尝试的地方。
 *
 * 没有失败计数的登录门**不是慢，是没有速度限制**：每一次猜错回一句 401，
 * 下一秒再猜一次。攻击者的成本是零，唯一的约束是他自己的耐心。
 *
 * ## 它挡的是什么，挡的是什么
 *
 * 它挡的是**对同一个账号的反复猜错**。
 *
 * 它不挡：
 *
 *   - **猜对的密码**。一次成功的登录会清掉计数，所以攻击者拿到密码之后
 *     不会被自己的洪水锁在门外。
 *   - **对不同账号的猜错**。计数是按账号算的，不是按来源算的——因为
 *     按来源算（按 IP）会让一个共享出口的公司网络里，一个人了锁，
 *     整个办公室都进不来。
 *
 * ## 锁会自己开
 *
 * 锁住之后过一段时间会解开。一把永不解开的锁是**拒绝服务**：知道一个
 * 用户名的人，可以把这个账号永远锁在外面。攻击者能造成的后果，和他能
 * 偷到的东西，得有一个上限。
 *
 * 锁的开法有两道：
 *
 *   - **时间到了**。锁持续一段时间就开，和计数窗口是**两回事**。
 *   - **一次成功的登录**。密码猜对了就是猜对了，计数当场清零。
 *
 * ## 内存有上界
 *
 * 用不同的用户名来淹没，是把计数器的内存变成攻击面。条目数因此有上界：
 * 到了上界，最老的条目被丢掉。丢掉一个计数的后果是最坏情况多算几次
 * 尝试——远小于一个无界的内存。
 */

/**
 * 连续多少次失败之后锁住。
 *
 * 可以用环境变量调低——测试要用一个**低的**上限，否则它得打上五次才看
 * 得到锁。部署时调高这个数不会更安全（洪水更慢而已），调低也不会更安全
 * ——所以它不是一个安全参数，是一个**行为**参数：默认值是对的，需要不
 * 同的行为时才改。
 */
function failureLimit() {
  const raw = parseInt(process.env.LOGIN_FAILURE_LIMIT || '', 10);
  return Number.isInteger(raw) && raw > 0 ? raw : 5;
}

/**
 * 锁多久（毫秒）。
 *
 * 五分钟。一段足够长的时间让自动化的洪水不划算，又足够短，让一个真被
 * 锁在外面的人不至于回来看的时候还是进不去。
 *
 * 这和计数窗口是两件事：窗口说两次失败隔多久还算连续，锁时长说门关上
 * 之后开多久。用同一个数字回答两个问题，门会在计数还在的时候先开，然
 * 后下一次尝试又撞上同一把锁。
 */
const LOGIN_LOCKOUT_MS = 5 * 60 * 1000;

/**
 * 计数窗口（毫秒）——多久算"连续"。
 *
 * 三次尝试之间隔了一整天，那是三个人在用同一个名字登录，不是一个人猜
 * 密码。窗口一过，早先的失败就不算了。
 */
const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;

/**
 * 最多记住多少个账号的计数。
 *
 * 一次洪水用一万个不同的用户名打过来，进程不能因此多留一万条记录。
 */
const LOGIN_THROTTLE_MAX_ENTRIES = 10_000;

/**
 * The scope that names the platform door.
 *
 * The platform door is one layer above every tenant, so its accounts are
 * not in any tenant. It needs a scope of its own — otherwise a platform
 * administrator's failures would be counted against whichever tenant the
 * request happened to name, and the tenant door's count would be a count of
 * somebody else's guesses.
 */
const PLATFORM_SCOPE = 'platform';

/**
 * The scope for a name that belongs to no tenant.
 *
 * A flood of names nobody holds must still be counted — otherwise that one
 * flood is the one flood with no speed limit at all. It gets a scope of its
 * own so it cannot be confused with a tenant, and so it cannot be confused
 * with the platform door.
 */
const UNSCOPED_SCOPE = 'unscoped';

/**
 * What separates a scope from a name in a key.
 *
 * A character that cannot appear in a tenant id or an account name, so the
 * two halves of a key cannot be swapped to produce the key of another
 * account.
 */
const KEY_SEPARATOR = '\u0000';

/**
 * 一条失败记录。
 *
 * @typedef {object} FailureRecord
 * @property {number} count how many failures
 * @property {number} firstAt when the first of them happened
 * @property {number} lastAt when the last of them happened
 */

/**
 * 一个失败计数器。
 *
 * @param {{limit?: number, windowMs?: number, lockoutMs?: number, maxEntries?: number}} [options]
 * @returns {{
 *   keyFor: (username: string, scope?: string) => string,
 *   recordFailure: (key: string) => void,
 *   recordFailureOn: (keys: string[]) => void,
 *   isBlocked: (key: string) => boolean,
 *   isAnyBlocked: (keys: string[]) => boolean,
 *   lockedFor: (key: string) => number,
 *   clear: (key: string) => void,
 *   size: () => number,
 * }}
 */
function createLoginThrottle({
  limit = failureLimit(),
  windowMs = LOGIN_FAILURE_WINDOW_MS,
  lockoutMs = LOGIN_LOCKOUT_MS,
  maxEntries = LOGIN_THROTTLE_MAX_ENTRIES,
} = {}) {
  /**
   * key → the failures recorded against it.
   *
   * @type {Map<string, FailureRecord>}
   */
  const records = new Map();

  /**
   * The key a failure is counted against.
   *
   * The account name and the scope it is claimed for. The scope is part of
   * it because a name is unique *per tenant* — the same name in two tenants
   * is two accounts, and locking one must not lock the other. The platform
   * door is a scope of its own, one layer above the tenants.
   *
   * The two are separated by a character that cannot appear in either, so
   * no scope and name can be swapped to forge a key that belongs to
   * another account.
   *
   * ## A name tried without a scope
   *
   * The scope-less key is a key of its own, and it must not be a place an
   * attacker can stand: a person who signs in through the tenant picker
   * is counted under their tenant, while a flood that leaves the `tenant`
   * field out would be counted under this one — two counters for one
   * account, and the flood picks whichever is emptier.
   *
   * So the caller does not leave the scope empty. It looks up where the
   * name actually lives and counts against **those** scopes — a name
   * without a tenant is a name tried against every tenant, so it is
   * counted against every tenant it exists in.
   *
   * @param {string} username
   * @param {string} [scope] the tenant, or `PLATFORM_SCOPE` for the platform door
   * @returns {string}
   */
  function keyFor(username, scope) {
    const name = String(username || '').trim().toLowerCase();
    const where = String(scope || '').trim().toLowerCase();
    return where ? `${where}${KEY_SEPARATOR}${name}` : name;
  }

  /**
   * The record for a key, or null when there is none that still counts.
   *
   * A record whose window has passed is not a record any more: the
   * failures that made it up were not consecutive.
   *
   * A record whose *lockout* has passed is not a record any more either.
   * The count that held the door shut belonged to that lockout — when the
   * lockout ends, the count ends with it. Otherwise the door would reopen
   * for exactly one attempt and shut again on the next, and a person who
   * mistyped their password once after waiting out a lockout would be
   * locked out again for the whole five minutes.
   *
   * @param {string} key
   * @param {number} now
   * @returns {FailureRecord | null}
   */
  function liveRecord(key, now) {
    const record = records.get(key);
    if (!record) return null;
    if (now - record.lastAt >= windowMs) {
      records.delete(key);
      return null;
    }
    if (record.count >= limit && now - record.lastAt >= lockoutMs) {
      records.delete(key);
      return null;
    }
    return record;
  }

  /**
   * How long a locked key stays locked.
   *
   * A locked key is released `lockoutMs` after its **last** failure — not
   * after its first. The count is what holds the lock, so the lock has to
   * outlive the count: releasing the lock while the count is still at the
   * limit would let the next attempt straight back into a locked door.
   *
   * The two durations are separate on purpose. The *window* says how far
   * apart two failures may be and still count as consecutive; the *lockout*
   * says how long the door stays shut. They answer different questions, and
   * one number cannot answer both — a door that unlocks after 5 minutes
   * while its count survives for 15 would report a lockout that had already
   * ended.
   *
   * The answer is what the door tells the person waiting: the seconds they
   * actually have to wait. A door that promises five minutes and stays shut
   * for fifteen is a door nobody can plan around.
   *
   * @param {string} key
   * @returns {number} the milliseconds left, or 0 when the key is not locked
   */
  function lockedFor(key) {
    const now = Date.now();
    const record = liveRecord(key, now);
    if (!record) return 0;
    if (record.count < limit) return 0;
    const left = lockoutMs - (now - record.lastAt);
    return left > 0 ? left : 0;
  }

  /**
   * Record a failed sign-in.
   *
   * @param {string} key
   * @returns {void}
   */
  function recordFailure(key) {
    const now = Date.now();
    const existing = liveRecord(key, now);

    if (!existing) {
      records.set(key, { count: 1, firstAt: now, lastAt: now });
    } else {
      existing.count += 1;
      existing.lastAt = now;
    }

    // The bound. The map is ordered by insertion, so the oldest entry is
    // the first one — and the oldest failure is also the least likely to
    // still count.
    while (records.size > maxEntries) {
      const oldest = records.keys().next();
      if (oldest.done) break;
      records.delete(oldest.value);
    }
  }

  /**
   * Record a failed sign-in against every key it belongs to.
   *
   * A name tried without a tenant is a name tried against every tenant, so
   * the failure is counted against each of them. Counting it against only
   * one would leave the other tenants' counters untouched — and a flood
   * would simply pick the emptiest.
   *
   * @param {string[]} keys
   * @returns {void}
   */
  function recordFailureOn(keys) {
    for (const key of keys) {
      recordFailure(key);
    }
  }

  /**
   * Is this key locked out?
   *
   * @param {string} key
   * @returns {boolean}
   */
  function isBlocked(key) {
    const now = Date.now();
    const record = liveRecord(key, now);
    if (!record) return false;
    // `liveRecord` has already retired a record whose lockout is over, so
    // what is left is a live count at the limit.
    return record.count >= limit;
  }

  /**
   * Is any of these keys locked out?
   *
   * @param {string[]} keys
   * @returns {boolean}
   */
  function isAnyBlocked(keys) {
    for (const key of keys) {
      if (isBlocked(key)) return true;
    }
    return false;
  }

  /**
   * Forget a key — a successful sign-in.
   *
   * @param {string} key
   * @returns {void}
   */
  function clear(key) {
    records.delete(key);
  }

  /**
   * How many keys are being counted.
   *
   * @returns {number}
   */
  function size() {
    return records.size;
  }

  return {
    keyFor,
    recordFailure,
    recordFailureOn,
    isBlocked,
    isAnyBlocked,
    lockedFor,
    clear,
    size,
  };
}

module.exports = {
  LOGIN_FAILURE_LIMIT: failureLimit(),
  LOGIN_LOCKOUT_MS,
  LOGIN_FAILURE_WINDOW_MS,
  LOGIN_THROTTLE_MAX_ENTRIES,
  PLATFORM_SCOPE,
  UNSCOPED_SCOPE,
  createLoginThrottle,
};
