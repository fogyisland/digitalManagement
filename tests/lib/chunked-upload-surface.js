/**
 * 分片上传这条路上得有一个真的界面。
 *
 * ## 为什么这条规则存在
 *
 * 后端有一整套分片上传的协议（`src/server/routes/upload.js`）：
 *
 *   - `POST /upload/init` —— 领一个会话，拿到 `chunk_size` 和
 *     `total_chunks`；
 *   - `PUT /upload/chunk/:session_id?chunk_index=N` —— 传一片，字段名是
 *     `chunk`（**单数**）；
 *   - `POST /upload/complete` —— 收尾，后端在**磁盘上**把碎片按序号拼起来。
 *
 * 前端也有一整套对应的封装（`src/client/api/assets.ts` 的 `initUpload` /
 * `uploadChunk` / `completeUpload`），还有对应的类型。
 *
 * 而**没有任何一个界面走这条路**。两个上传入口（资产库的 `AssetUploader`
 * 和导入页的 `ImportUploadTab`）都只发一次 `POST /assets/upload`——整个
 * 文件在浏览器内存里，在一次请求里送到服务器。
 *
 * 这不是「少一个优化」，是**功能没做完**：后端专门为「文件放不进内存」这
 * 个场景写的协议，前端没有入口。整份文件必须在浏览器里完整地待着。
 *
 * ## 这条规则怎么判
 *
 * 它找前端**界面**里（`pages/` 和 `components/`，不算 `api/`）有没有真的
 * 调那三个方法之一：
 *
 *   - `assetsApi.initUpload(...)`
 *   - `assetsApi.uploadChunk(...)`
 *   - `assetsApi.completeUpload(...)`
 *
 * 只在 `api/` 里出现不算——封装本身就在那里，规则要问的是「有没有人用它」。
 *
 * ## 为什么不用正则
 *
 * 三个方法名都是普通标识符，正则能匹配——但正则分不清
 * `assetsApi.initUpload` 和某个同名局部变量。规则读的是语法树：属性访问
 * 的根必须**就是** `assetsApi`。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 分片上传那三个方法名。
 *
 * 三个都得有：领会话、传片、收尾。少一个，这条路都走不通。
 */
const CHUNK_METHODS = ['initUpload', 'uploadChunk', 'completeUpload'];

/**
 * 这些目录是「界面」。
 *
 * `api/` 不在其中——封装本身就在那里，规则要问的是「有没有人用它」。
 * `hooks/` 在其中：走这条路的那段代码可以住在一个 hook 里，而 hook 就是
 * 界面的一部分。
 */
const UI_DIRS = ['pages', 'components', 'hooks'];
/**
 * 递归收集目录下的源文件。
 *
 * @param {string} dir
 * @returns {string[]}
 */
function collectSourceFiles(dir) {
  const found = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectSourceFiles(full));
    } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      found.push(full);
    }
  }
  return found;
}

/**
 * 界面里真的调了那几个方法吗。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Set<string>} the method names that were called
 */
export function findChunkedUploadCalls(parsed) {
  const called = new Set();
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      CHUNK_METHODS.includes(node.expression.name.text)
    ) {
      const owner = node.expression.expression;
      // `assetsApi.uploadChunk(...)` —— 属性访问的根必须是 `assetsApi`。
      if (ts.isIdentifier(owner) && owner.text === 'assetsApi') {
        called.add(node.expression.name.text);
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return called;
}

/**
 * 一个文件里的问题。
 *
 * @param {{repoRoot: string, file: string}} input
 * @returns {string[]} one line per problem, empty when the file holds up
 */
export function findChunkedUploadProblemsInFile({ repoRoot, file }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  let parsed;
  try {
    parsed = ts.createSourceFile(
      file,
      fs.readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  const called = findChunkedUploadCalls(parsed);
  for (const method of CHUNK_METHODS) {
    if (called.has(method)) continue;
    problems.push(
      `${relative} — the chunked upload path is not driven here: nothing calls ` +
        `assetsApi.${method}(), so a file that does not fit in the browser's memory has ` +
        'no way in. The backend has the whole protocol; the interface must reach it',
    );
  }

  return problems;
}

/**
 * 整个前端里的问题。
 *
 * 规则问的是「**有没有**一个界面走这条路」，不是「每一个界面都走这条路」。
 * 所以这里把三个方法**合起来**看：谁把这条路整个走完了，谁就是那条路。
 * 三个方法散在三个页面上，谁也没走完——那也算没有路。
 *
 * @param {{srcDir: string, repoRoot: string}} input
 * @returns {string[]}
 */
export function findChunkedUploadProblems({ srcDir, repoRoot }) {
  return findChunkedUploadProblemsInDirs({
    dirs: UI_DIRS.map((dir) => path.join(srcDir, dir)),
    repoRoot,
  });
}

/**
 * 一组目录里的问题。
 *
 * 夹具用这个：把夹具的目录传进来，规则就在夹具上跑，夹具说的就是规则
 * 真的会说的那些话。
 *
 * @param {{dirs: string[], repoRoot: string}} input
 * @returns {string[]}
 */
export function findChunkedUploadProblemsInDirs({ dirs, repoRoot }) {
  const drivers = [];
  const allCalled = new Set();

  for (const dir of dirs) {
    for (const file of collectSourceFiles(dir)) {
      const called = findChunkedUploadCalls(parseUiFile(file));
      if (called.size === 0) continue;
      const relative = path.relative(repoRoot, file).split(path.sep).join('/');
      drivers.push({ file: relative, called });
      for (const method of called) allCalled.add(method);
    }
  }

  const problems = [];
  for (const method of CHUNK_METHODS) {
    if (allCalled.has(method)) continue;
    problems.push(
      `no interface drives the chunked upload: nothing calls assetsApi.${method}(), ` +
        "so a file that does not fit in the browser's memory has no way in. The " +
        'backend has the whole protocol; the interface must reach it',
    );
  }

  // 三个方法散在几个页面上，谁也没走完——那也是没有路。
  if (allCalled.size === CHUNK_METHODS.length) {
    const complete = drivers.find((driver) => CHUNK_METHODS.every((m) => driver.called.has(m)));
    if (!complete) {
      problems.push(
        'the chunked upload is split across files, so no one file walks the whole path: ' +
          `assetsApi.initUpload / uploadChunk / completeUpload are called from ` +
          `${drivers.map((d) => d.file).join(', ')} — one caller has to do all three, ` +
          'or the session is opened and abandoned',
      );
    }
  }

  return problems;
}

/**
 * 解析一个界面文件。
 *
 * @param {string} file
 * @returns {import('typescript').SourceFile}
 */
function parseUiFile(file) {
  return ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}
