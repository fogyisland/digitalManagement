'use strict';

/**
 * The name of the schema a suite works in.
 *
 * ## Why this exists
 *
 * Every suite that talks to the database needs a schema of its own: it
 * creates tables in it, writes rows, and drops it when it is done. If two
 * suites share a name, they share **the same tables** — so they write over
 * each other's rows, drop each other's tables mid-run, and fail in ways that
 * look like product defects but are not.
 *
 * That is not a theoretical problem. Two people running the suite at the
 * same time — a developer and a CI job, or two worktrees of the same
 * repository — is enough. The symptom is an `ENOENT` on a storage
 * directory that one run deleted while the other was writing into it.
 *
 * ## The name
 *
 * The name carries the **process id** and a short time stamp. The process
 * id separates two concurrent runs; the time stamp separates two runs of
 * the same process id (a recycled pid, or a suite that runs twice in one
 * process).
 *
 * The prefix stays the same, so a schema is still recognisable — and the
 * `dam_contract_%` / `dam_test_%` grants the test account holds still
 * cover it.
 *
 * @param {string} label the suite's own name, e.g. `storage_probe`
 * @returns {string} the schema name to use
 */
function fixtureSchema(label) {
  const stamp = Date.now().toString(36);
  return `dam_contract_${label}_${process.pid}_${stamp}`;
}

/**
 * The name of the schema a suite works in, with the `dam_test_` prefix.
 *
 * The test account holds its privileges on `dam\_contract\_%` **and**
 * `dam\_test\_%`; a suite that wants to live in the second namespace says
 * so here rather than by writing the prefix out by hand.
 *
 * @param {string} label the suite's own name, e.g. `route_table`
 * @returns {string} the schema name to use
 */
function testSchema(label) {
  const stamp = Date.now().toString(36);
  return `dam_test_${label}_${process.pid}_${stamp}`;
}

module.exports = {
  fixtureSchema,
  testSchema,
};
