'use strict';

/**
 * A subscription the user can tick, and tick again, and never see fire.
 *
 * `tenant.created` and `tenant.updated` are in the webhook vocabulary on
 * both sides — the backend accepts them, the interface offers them as
 * checkboxes, the types list them — and nothing emitted them. The
 * subscription was accepted with a 201 and it was dead on arrival.
 *
 * The event goes to the tenant's **own** endpoints. A webhook endpoint
 * belongs to a tenant (`webhook_endpoints.tenant_id`), and a tenant event
 * says what happened to that tenant — so that tenant's endpoints hear it.
 * Sending it to every tenant's endpoints would be a cross-tenant leak:
 * tenant A would learn that tenant B was renamed.
 */

const assert = require('assert');

const { emitTenantEvent, endpointSubscribesTo } = require('../../src/server/lib/tenant-events');
const webhookLib = require('../../src/server/lib/webhook');

/**
 * A database that records what it was asked, and answers with the endpoints
 * it is given.
 *
 * @param {object[]} endpoints
 * @returns {{db: object, queries: Array<{sql: string, params: any[]}>}}
 */
function recordingDb(endpoints) {
  const queries = [];
  return {
    queries,
    db: {
      prepare: (sql) => {
        queries.push({ sql, params: [] });
        return {
          all: async (...params) => {
            queries[queries.length - 1].params = params;
            return endpoints;
          },
          run: async () => ({ changes: 0 }),
        };
      },
    },
  };
}

/**
 * Run a body with the network call stubbed out.
 *
 * The dispatch is an HTTP request; what matters here is *what* would be
 * sent, so it is replaced for the length of the body.
 *
 * @param {(dispatched: object[]) => Promise<void>} body
 * @returns {Promise<object[]>} the dispatches the body caused
 */
async function withStubbedDispatch(body) {
  const dispatched = [];
  const original = webhookLib.dispatch;
  webhookLib.dispatch = async (_db, endpoint, event, payload) => {
    dispatched.push({ endpoint, event, payload });
    return { status: 'done', attempts: 1, error: null, deliveryId: 'd1' };
  };
  try {
    await body(dispatched);
  } finally {
    webhookLib.dispatch = original;
  }
  return dispatched;
}

(async () => {
  // The subscription rule: no list means every event.
  assert.strictEqual(
    endpointSubscribesTo('', 'tenant.updated'),
    true,
    'no subscription means every event',
  );
  assert.strictEqual(
    endpointSubscribesTo(null, 'tenant.updated'),
    true,
    'no subscription means every event',
  );
  assert.strictEqual(
    endpointSubscribesTo('tenant.created', 'tenant.updated'),
    false,
    'a subscription that names another event does not get this one',
  );
  assert.strictEqual(
    endpointSubscribesTo('tenant.created,tenant.updated', 'tenant.updated'),
    true,
    'a subscription that names this event gets it',
  );
  console.log('the subscription rule is the same one the asset events follow');

  // The endpoints are looked up by the tenant, and only the tenant's.
  //
  // This is the part that matters: a lookup that ignored the tenant would
  // deliver one tenant's rename to every tenant's receivers.
  {
    const { db, queries } = recordingDb([]);
    await emitTenantEvent(db, 'tenant.updated', { id: 'tenant-a', name: 'Tenant A' });
    assert.strictEqual(queries.length, 1, 'the endpoints are looked up once');
    assert.match(queries[0].sql, /FROM webhook_endpoints/, 'the endpoints come from the webhook table');
    assert.match(queries[0].sql, /tenant_id\s*=/, 'the lookup must name the tenant');
    assert.deepStrictEqual(queries[0].params, ['tenant-a'], 'the lookup must be for this tenant');
    console.log('the endpoints are looked up by the tenant');
  }

  // The dispatch reaches the tenant's endpoint, with the event name and the
  // tenant's own row.
  {
    const dispatched = await withStubbedDispatch(async () => {
      const { db } = recordingDb([
        {
          id: 'e1',
          url: 'https://example.invalid/hook',
          secret: 's',
          events: '',
          tenant_id: 'tenant-a',
        },
      ]);
      await emitTenantEvent(db, 'tenant.updated', {
        id: 'tenant-a',
        name: 'Renamed',
        slug: 'tenant-a',
        status: 'active',
      });
    });
    assert.strictEqual(dispatched.length, 1, 'the endpoint must receive the event');
    assert.strictEqual(dispatched[0].event, 'tenant.updated', 'the event names itself');
    assert.strictEqual(dispatched[0].endpoint.id, 'e1', 'the right endpoint gets it');
    assert.strictEqual(
      dispatched[0].payload.id,
      'tenant-a',
      'the payload is the tenant the event is about',
    );
    assert.strictEqual(dispatched[0].payload.name, 'Renamed', 'the payload carries what changed');
    console.log('the dispatch carries the event name and the tenant');
  }

  // An endpoint that did not subscribe does not get the event.
  {
    const dispatched = await withStubbedDispatch(async () => {
      const { db } = recordingDb([
        {
          id: 'e2',
          url: 'https://example.invalid/hook',
          secret: 's',
          events: 'asset.created',
          tenant_id: 'tenant-a',
        },
      ]);
      await emitTenantEvent(db, 'tenant.updated', { id: 'tenant-a', name: 'Renamed' });
    });
    assert.strictEqual(
      dispatched.length,
      0,
      'an endpoint that subscribed to another event must not receive this one',
    );
    console.log('an endpoint that did not subscribe does not get the event');
  }

  // A failure to list the endpoints must not fail the write that caused it.
  //
  // The tenant was created or renamed either way. A webhook is not worth
  // refusing a rename over.
  {
    const db = {
      prepare: () => ({
        all: async () => {
          throw new Error('the database is not answering');
        },
      }),
    };
    await emitTenantEvent(db, 'tenant.updated', { id: 'tenant-a', name: 'Renamed' });
    console.log('a failure to list the endpoints does not fail the write');
  }

  console.log('tenant events OK — the subscriptions the interface offers actually fire');
})().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
