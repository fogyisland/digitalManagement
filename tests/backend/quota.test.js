'use strict';

/**
 * Storage quotas: the ceiling is the person's, the tenant's, or neither.
 *
 * The rule that matters is that a *write* is refused before bytes land, and
 * that a person with no explicit allowance inherits the tenant's default. The
 * database is faked so the arithmetic and the refusal are what is tested.
 */

const assert = require('node:assert/strict');
const quota = require('../../src/server/lib/quota');

function fakeDb({ tenant, user, usedPersonal, usedTenant }) {
  return {
    prepare(sql) {
      return {
        get(...params) {
          if (sql.includes('FROM tenants')) return tenant;
          if (sql.includes('FROM users')) return user;
          if (sql.includes('SUM(file_size)')) {
            const isPersonal = sql.includes('owner_user_id');
            const used = isPersonal ? usedPersonal : usedTenant;
            return { used };
          }
          throw new Error(`unexpected query: ${sql}`);
        },
      };
    },
  };
}

async function main() {
  // A NULL tenant quota means unlimited — the behaviour every database created
  // before this release keeps. The person still has the built-in default, so
  // the fake gives them room for the write.
  const unlimited = fakeDb({
    tenant: { quota_bytes: null },
    user: { quota_bytes: quota.DEFAULT_USER_QUOTA_BYTES },
    usedPersonal: 0,
    usedTenant: 0,
  });
  await quota.assertQuota(unlimited, 't1', 7, 1024);

  // A person with no quota of their own inherits the tenant default.
  assert.equal(quota.userQuotaBytes({ default_user_quota_bytes: 100 }, { quota_bytes: null }), 100);
  // An explicit zero is a real allowance, not "unset".
  assert.equal(quota.userQuotaBytes({ default_user_quota_bytes: 100 }, { quota_bytes: 0 }), 0);
  // With neither, the built-in default applies rather than unlimited.
  assert.equal(quota.userQuotaBytes({}, {}), quota.DEFAULT_USER_QUOTA_BYTES);

  // The tenant ceiling is checked first, and its refusal is named.
  const tenantFull = fakeDb({
    tenant: { quota_bytes: 100 },
    user: { quota_bytes: null },
    usedPersonal: 0,
    usedTenant: 95,
  });
  await assert.rejects(
    () => quota.assertQuota(tenantFull, 't1', 7, 10),
    (error) => error.status === 413 && error.code === 'TENANT_QUOTA_EXCEEDED',
  );

  // The person's ceiling is checked even when the tenant has room.
  const userFull = fakeDb({
    tenant: { quota_bytes: 1000 },
    user: { quota_bytes: 50 },
    usedPersonal: 45,
    usedTenant: 100,
  });
  await assert.rejects(
    () => quota.assertQuota(userFull, 't1', 7, 10),
    (error) => error.status === 413 && error.code === 'USER_QUOTA_EXCEEDED',
  );

  // Fitting exactly is allowed: the ceiling is a maximum, not an exclusive
  // bound, so a file that fills the last byte still lands.
  const exact = fakeDb({
    tenant: { quota_bytes: 100 },
    user: { quota_bytes: 50 },
    usedPersonal: 40,
    usedTenant: 90,
  });
  await quota.assertQuota(exact, 't1', 7, 10);

  // A negative or junk quota is refused rather than turned into a number.
  assert.throws(() => quota.normalizeQuotaBytes(-1), (e) => e.code === 'BAD_QUOTA');
  assert.throws(() => quota.normalizeQuotaBytes('abc'), (e) => e.code === 'BAD_QUOTA');
  assert.equal(quota.normalizeQuotaBytes(''), null);
  assert.equal(quota.normalizeQuotaBytes(0), 0);

  console.log('quota OK — inheritance, both ceilings and the refusal are exact');
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
