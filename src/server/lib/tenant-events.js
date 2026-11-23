'use strict';

/**
 * The tenant events.
 *
 * `tenant.created` and `tenant.updated` are in the webhook vocabulary —
 * the backend accepts them, the interface offers them as checkboxes, the
 * types list them — and nothing emitted them. A subscription the user
 * could tick, and tick again, and never see fire.
 *
 * ## 谁收到租户事件
 *
 * 一个 webhook 端点属于一个租户（`webhook_endpoints.tenant_id`）。租户事件
 * 说的是**这个租户**发生了什么，所以它发给这个租户自己的端点——而不是发
 * 给全平台的端点。
 *
 * 为什么不是全平台：平台的租户列表是平台管理员的事，而一个租户的
 * webhook 端点是**那个租户**的订阅。租户被改名了，只有这个租户关心——
 * 它自己的端点接收方要知道它改了什么。
 *
 * `tenant.created` 是个例外：这个租户刚刚建立，它还没有端点。所以新建时
 * 没有接收方——这是对的，不是 bug。租户建立之后建立的第一个端点，此后
 * 就能收到它的更新了。
 */

const { toTenant, parseWebhookEvents } = require('./dto');
const webhookLib = require('./webhook');

/**
 * Does this endpoint want to receive `event`?
 *
 * An endpoint with no subscription receives every event — the same rule the
 * asset events follow, and the same parser.
 *
 * @param {string|null|undefined} csv the raw `events` column
 * @param {string} event
 * @returns {boolean}
 */
function endpointSubscribesTo(csv, event) {
  const subscribed = parseWebhookEvents(csv);
  if (subscribed.length === 0) return true;
  return subscribed.includes(event);
}

/**
 * Fan a tenant event out to the tenant's own active webhook endpoints.
 *
 * Fire-and-forget: each dispatch runs on its own promise chain, so the HTTP
 * request never blocks on a slow or dead receiver. A failure to *list* the
 * endpoints is logged and swallowed — the tenant was created or renamed
 * either way, and a webhook is not worth failing the write over.
 *
 * @param {object} db
 * @param {string} event `tenant.created` or `tenant.updated`
 * @param {object} tenantRow the tenant's row
 * @returns {Promise<void>}
 */
async function emitTenantEvent(db, event, tenantRow) {
  if (!db || typeof db.prepare !== 'function') return;
  const tenantId = tenantRow && tenantRow.id;
  if (!tenantId) return;

  let endpoints;
  try {
    endpoints = await db
      .prepare(
        'SELECT id, url, secret, events, tenant_id FROM webhook_endpoints WHERE tenant_id = ? AND is_active = 1',
      )
      .all(String(tenantId));
  } catch (error) {
    console.error('[webhook] failed to list the tenant\'s endpoints', {
      event,
      tenantId,
      err: error && error.message ? error.message : error,
    });
    return;
  }
  if (!endpoints.length) return;

  const payload = toTenant(tenantRow) || tenantRow;
  for (const endpoint of endpoints) {
    if (!endpointSubscribesTo(endpoint.events, event)) continue;
    webhookLib
      .dispatch(db, endpoint, event, payload)
      .catch((error) =>
        console.warn('[webhook] dispatch err', {
          event,
          endpointId: endpoint.id,
          err: error && error.message ? error.message : error,
        }),
      );
  }
}

module.exports = {
  emitTenantEvent,
  endpointSubscribesTo,
};
