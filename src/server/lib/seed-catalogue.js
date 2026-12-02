'use strict';

/**
 * The starter catalogue a new tenant begins with.
 *
 * Two levels, because a library needs both axes:
 *
 *   图片 / 影片 / 音频 / 其他   — 按媒体类型分，和资产自带的 `asset_type` 一一对应
 *     └ 产品图、营销素材 …      — 按用途分，人可以自己增删
 *
 * The old list was flat and mixed the two axes (`视频` next to `产品图` next to
 * `AI 生成`), which cannot be walked as a directory. This one can.
 *
 * Seeding is idempotent per node: a node that exists keeps its id, so assets
 * filed under it are never re-pointed, and an operator's deletion is not
 * undone on the next boot.
 */

const { nanoid } = require('nanoid');

/**
 * The default tree. `slug` is the stable identity; `name` is what a person
 * reads and may rename later without breaking anything.
 */
const DEFAULT_CATEGORIES = [
  {
    slug: 'image',
    name: '图片',
    children: [
      { slug: 'image-product', name: '产品图' },
      { slug: 'image-marketing', name: '营销素材' },
      { slug: 'image-ai', name: 'AI 生成' },
      { slug: 'image-cover', name: '封面与海报' },
    ],
  },
  {
    slug: 'video',
    name: '影片',
    children: [
      { slug: 'video-final', name: '成片' },
      { slug: 'video-raw', name: '拍摄素材' },
    ],
  },
  {
    slug: 'audio',
    name: '音频',
    children: [
      { slug: 'audio-music', name: '配乐' },
      { slug: 'audio-sfx', name: '音效' },
    ],
  },
  {
    slug: 'other',
    name: '其他',
    children: [{ slug: 'other-docs', name: '文档与其他' }],
  },
];

const DEFAULT_TAGS = ['封面', '海报', '人物', '风景', '抽象', '品牌', 'SVG', '动效'];

/**
 * Legacy names that were flat before the tree existed, and where they belong
 * now. A migration re-parents them instead of leaving them stranded at the
 * root: `产品图` at top level next to `图片` reads like a second kind of thing.
 *
 * Only a category that is still at the root is moved — one the operator
 * deliberately re-parented before running this stays where they put it.
 */
const LEGACY_PARENTS = [
  { rootSlug: 'image', childNames: ['产品图', '营销素材', 'AI 生成', '封面与海报'] },
  { rootSlug: 'video', childNames: ['视频', '成片', '拍摄素材'] },
];

/**
 * Ensure one category exists under a parent. Returns its id either way.
 *
 * @param {object} tx a transaction handle
 * @param {string} tenantId
 * @param {{slug: string, name: string}} node
 * @param {string|null} parentId
 * @returns {Promise<string>}
 */
async function ensureCategory(tx, tenantId, node, parentId, sortOrder = 0) {
  // Match by slug **or name**. A tenant seeded before the tree existed holds a
  // flat `产品图`; creating a second one with the same name violates the
  // per-tenant name constraint. Adopting the existing row keeps the operator's
  // category — including where they put it — and adds only what is missing.
  const existing = await tx
    .prepare(
      'SELECT id FROM categories WHERE tenant_id = ? AND (slug = ? OR name = ?)',
    )
    .get(tenantId, node.slug, node.name);
  if (existing) return existing.id;
  const id = nanoid();
  await tx
    .prepare(
      `INSERT INTO categories (id, tenant_id, name, slug, parent_id, sort_order)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(id, tenantId, node.name, node.slug, parentId, sortOrder);
  return id;
}

/**
 * Write the starter catalogue into one tenant.
 *
 * Every node is checked before it is written, so running this twice — a new
 * tenant, then a boot, then a migration — leaves one tree, not three.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {{force?: boolean}} [options] `force` seeds even when the tenant
 *   already has categories (used by the explicit migration command).
 * @returns {Promise<void>}
 */
async function seedCatalogue(db, tenantId, options = {}) {
  const force = options.force === true;

  // Each table is gated on **its own** contents, never on the other's.
  //
  // This used to be one early `return` on "the tenant has categories". The
  // tags below are seeded after the transaction, so a tenant that had
  // categories but no tags could never be given them: the gate answered "done"
  // for the pair, and the tag set stayed empty for good. The interface's
  // starter tags are part of the same catalogue, so each half now checks
  // itself.
  const hasCategories = force
    ? false
    : Number(
        (
          await db
            .prepare('SELECT COUNT(*) AS c FROM categories WHERE tenant_id = ?')
            .get(tenantId)
        ).c,
      ) > 0;

  if (!hasCategories) {
    await db.transaction(async (tx) => {
      const rootIds = new Map();
      for (const [index, parent] of DEFAULT_CATEGORIES.entries()) {
        // The order is written down, not left to insertion order: the tree is
        // read back sorted, and 图片 / 影片 / 音频 / 其他 is the order people
        // expect. Existing rows are adopted as they are, so an operator who
        // reordered their own tree keeps that order.
        const parentId = await ensureCategory(tx, tenantId, parent, null, index + 1);
        rootIds.set(parent.slug, parentId);
        for (const [childIndex, child] of parent.children.entries()) {
          await ensureCategory(tx, tenantId, child, parentId, childIndex + 1);
        }
      }

      // Adopt the flat categories of an older release into the tree.
      for (const rule of LEGACY_PARENTS) {
        const rootId = rootIds.get(rule.rootSlug);
        if (!rootId) continue;
        for (const name of rule.childNames) {
          // tenant-lint: allow the migration is scoped to the tenant it names
          await tx
            .prepare(
              `UPDATE categories SET parent_id = ?
                WHERE tenant_id = ? AND name = ? AND parent_id IS NULL AND id <> ?`,
            )
            .run(rootId, tenantId, name, rootId);
        }
      }
    });
    console.log(`[seed] default categories ready for tenant ${tenantId}`);
  }

  const tagCount = await db
    .prepare('SELECT COUNT(*) AS c FROM tags WHERE tenant_id = ?')
    .get(tenantId);
  if (Number(tagCount.c) === 0) {
    await db.transaction(async (tx) => {
      for (const tag of DEFAULT_TAGS) {
        await tx
          .prepare('INSERT INTO tags (id, tenant_id, name, slug) VALUES (?, ?, ?, ?)')
          .run(nanoid(), tenantId, tag, tag.toLowerCase());
      }
    });
    console.log('[seed] default tags created');
  }
}

module.exports = { seedCatalogue, DEFAULT_CATEGORIES, DEFAULT_TAGS };
