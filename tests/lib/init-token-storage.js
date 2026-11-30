/**
 * The setup wizard must not persist setup values in browser storage.
 *
 * The wizard now has no boot-time token: it is the ordinary three-page setup
 * flow, open only while the instance is uninitialized. That makes it more
 * important, not less, that nothing it collects — database credentials, the
 * administrator password, the preview of `.env` — outlives the page in
 * `localStorage`, `sessionStorage`, `indexedDB` or a cookie.
 *
 * `src/client/api/client.ts` stores *session* tokens on purpose; they are
 * bound to a real account and are rotated. This rule is scoped to the
 * wizard's own directory, and runs on masked source so a comment that merely
 * names a storage sink is not a violation.
 */

import fs from 'node:fs';
import path from 'node:path';

import { collectSourceFiles, maskSource } from './source-scan.js';

/**
 * The browser storage sinks the wizard must stay clear of.
 *
 * Each pattern is matched against the masked source; `name` is what the
 * report prints, so the operator can see which sink was reached for.
 */
const STORAGE_SINKS = [
  { name: 'localStorage', pattern: /\blocalStorage\b/g },
  { name: 'sessionStorage', pattern: /\bsessionStorage\b/g },
  { name: 'the IndexedDB API', pattern: /\bindexedDB\b/g },
  { name: 'document.cookie', pattern: /\bdocument\s*\.\s*cookie\b/g },
];

/**
 * Which line a character offset falls on.
 *
 * @param {string} text
 * @param {number} index
 * @returns {number} 1-based line number
 */
function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

/**
 * Every place the setup wizard reaches for browser storage.
 *
 * @param {{initDir: string, repoRoot: string}} input `initDir` is the
 *   absolute path of `src/client/pages/init`; `repoRoot` is used to print
 *   repo-relative paths like the other lints do
 * @returns {string[]} one line per violation, empty when the wizard is clean
 */
export function findInitTokenStorageProblems({ initDir, repoRoot }) {
  const problems = [];

  for (const file of collectSourceFiles(initDir)) {
    const original = fs.readFileSync(file, 'utf8');
    const masked = maskSource(original);
    const relative = path.relative(repoRoot, file).split(path.sep).join('/');

    for (const sink of STORAGE_SINKS) {
      const scan = new RegExp(sink.pattern.source, 'g');
      let match;
      while ((match = scan.exec(masked)) !== null) {
        problems.push(
          `${relative}:${lineOf(masked, match.index)} — the setup wizard touches ${sink.name}; ` +
            'setup values (database credentials and the administrator password) must stay ' +
            'in memory for the length of the page and never reach browser storage',
        );
      }
    }
  }

  return problems.sort();
}
