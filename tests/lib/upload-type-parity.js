/**
 * 界面上的那份清单，和后端的那份必须一样。
 *
 * ## 为什么这条规则存在
 *
 * 后端有一份清单（`src/server/lib/upload-types.js`），那是**决定**用的：
 * 清单里没有的文件，进不来库。
 *
 * 界面也有一份（`src/client/constants/uploadTypes.ts`），那是**预告**用的：
 * 文件选择框的 `accept`、拖进来时的过滤、提示文字里那一句，都靠它。
 *
 * 两份不是同一件事，但必须说同一件事。
 *
 * 在有这条规则之前，界面那份是按 `f.type` 的前缀判断的：
 *
 *   ```ts
 *   return f.type.startsWith('image/') || f.type.startsWith('video/');
 *   ```
 *
 * 它比后端宽：`image/svg+xml` 过了这一关——SVG 是 XML，浏览器把它当
 * **文档**解析，它能带 `<script>`。后端拒它，界面放它过。于是用户挑了
 * 一个 SVG，点上传，服务器回一句 400。界面说能选，服务器说不能收。
 *
 * 这条规则盯住两件事：
 *
 *   1. **两份清单一样** —— 界面不许比后端宽，也不许比后端窄。
 *   2. **界面按扩展名判断** —— 不是按 `f.type` 的前缀。后端认的是扩展
 *      名，界面也得认扩展名，否则同一个文件在两处得到两个答案。
 *
 * ## 为什么不从后端拉那份清单
 *
 * 界面是构建时打包的静态资源。它在浏览器里跑的时候不会去问服务器「你收
 * 什么类型」——要在**挑文件之前**就知道答案，答案就得在界面这边。
 *
 * 所以这里的内容必须跟着后端那份一起改。这条规则就是那份「一起改」的
 * 保证。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** 后端那份清单。 */
export const BACKEND_LIST_FILE = 'src/server/lib/upload-types.js';

/** 界面那份清单。 */
export const CLIENT_LIST_FILE = 'src/client/constants/uploadTypes.ts';

/**
 * 界面上的那个文件选择框。
 *
 * 界面可能有不止一个地方让用户挑文件。现在只有一个，但清单必须从**那
 * 里**读，而不是从一份独立的常量里读——否则常量改了、选择框没改，这
 * 条规则就看不见那道门还开着。
 */
export const CLIENT_PICKER_FILES = ['src/client/pages/ImportUploadTab.tsx'];

/**
 * 后端的清单里，扩展名 → 内容类型。
 *
 * @param {string} repoRoot
 * @returns {Record<string, string>}
 */
export function readBackendList(repoRoot) {
  const file = path.join(repoRoot, ...BACKEND_LIST_FILE.split('/'));
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const module = require(file);
  return module.ALLOWED_UPLOAD_TYPES;
}

/**
 * 界面那份清单，扩展名 → 内容类型。
 *
 * 它是 TypeScript，Node 不能直接 `require`。所以用 TypeScript 的编译器
 * API 把它**转成 JavaScript**，再在沙箱里跑一遍，读出它导出的那个对象。
 *
 * 另一种做法是拿正则去扫源文件——但那样读到的是「文本长什么样」，
 * 不是「这份清单是什么」。清单会改写（常量从内联变成从别处 import），
 * 文本扫就会静悄悄地不再跟着真相走。
 *
 * @param {string} repoRoot
 * @returns {{ types: Record<string, string>, error?: string }}
 */
export function readClientList(repoRoot) {
  const ts = require('typescript');
  const file = path.join(repoRoot, ...CLIENT_LIST_FILE.split('/'));
  if (!fs.existsSync(file)) return { types: {}, error: `${CLIENT_LIST_FILE} does not exist` };

  const source = fs.readFileSync(file, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: file,
  });

  const module = { exports: {} };
  const load = new Function('exports', 'require', 'module', '__filename', '__dirname', compiled.outputText);
  load(module.exports, require, module, file, path.dirname(file));

  const types = module.exports && module.exports.ACCEPTED_UPLOAD_TYPES;
  if (!types || typeof types !== 'object') {
    return { types: {}, error: `${CLIENT_LIST_FILE} does not export ACCEPTED_UPLOAD_TYPES` };
  }
  return { types: { ...types } };
}

/**
 * 界面的选择框，是按扩展名判断的吗？
 *
 * 找的是**按扩展名判断的那个调用**——`isAcceptableFile(f)` 或者
 * `extensionOf(f.name)`。按 `f.type` 的前缀判断不算数：`f.type` 是浏览器
 * 的说法，不是文件的性质，而且浏览器可能认不出（`f.type` 为空），也
 * 可能认错（一个 `.png` 被说成 `application/octet-stream`）。
 *
 * @param {string} repoRoot
 * @param {string} relative
 * @returns {{ acceptsByExtension: boolean, usesTypePrefix: boolean, error?: string }}
 */
export function inspectPicker(repoRoot, relative) {
  const ts = require('typescript');
  const file = path.join(repoRoot, ...relative.split('/'));
  if (!fs.existsSync(file)) return { acceptsByExtension: false, usesTypePrefix: false, error: `${relative} does not exist` };

  const source = fs.readFileSync(file, 'utf8');
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  let acceptsByExtension = false;
  let usesTypePrefix = false;

  const visit = (node) => {
    // `isAcceptableFile(f)` / `extensionOf(f.name)`
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === 'isAcceptableFile' || node.expression.text === 'extensionOf')
    ) {
      acceptsByExtension = true;
    }

    // `f.type.startsWith('image/')`
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'startsWith' &&
      ts.isPropertyAccessExpression(node.expression.expression) &&
      node.expression.expression.name.text === 'type'
    ) {
      usesTypePrefix = true;
    }

    node.forEachChild(visit);
  };
  visit(parsed);

  return { acceptsByExtension, usesTypePrefix };
}

/**
 * 一处的问题。
 *
 * @param {{repoRoot: string}} input
 * @returns {string[]}
 */
export function findUploadTypeParityProblems({ repoRoot }) {
  const problems = [];

  const backend = readBackendList(repoRoot);
  const client = readClientList(repoRoot);
  if (client.error) {
    problems.push(client.error);
    return problems;
  }

  // --- 1) the two lists hold the same types ------------------------------
  //
  // Both directions. A client list that is wider offers a file the server
  // refuses; one that is narrower hides a file the server would take.
  const backendKeys = Object.keys(backend).sort();
  const clientKeys = Object.keys(client.types).sort();

  const missingOnClient = backendKeys.filter((key) => !clientKeys.includes(key));
  const extraOnClient = clientKeys.filter((key) => !backendKeys.includes(key));

  for (const key of missingOnClient) {
    problems.push(
      `${CLIENT_LIST_FILE} does not offer ${key}, but ${BACKEND_LIST_FILE} accepts it — the ` +
        'interface would hide a file the library takes',
    );
  }
  for (const key of extraOnClient) {
    problems.push(
      `${CLIENT_LIST_FILE} offers ${key}, but ${BACKEND_LIST_FILE} does not accept it — the ` +
        'interface would offer a file the library refuses, and the upload would answer 400',
    );
  }

  // The content types have to agree too, or the interface would name one
  // type and the library would store another.
  for (const key of backendKeys) {
    if (!clientKeys.includes(key)) continue;
    if (backend[key] !== client.types[key]) {
      problems.push(
        `${CLIENT_LIST_FILE} calls ${key} ${client.types[key]}, but ${BACKEND_LIST_FILE} calls it ` +
          `${backend[key]} — the interface and the library must name the same type`,
      );
    }
  }

  // --- 2) the picker judges by extension ---------------------------------
  for (const relative of CLIENT_PICKER_FILES) {
    const inspected = inspectPicker(repoRoot, relative);
    if (inspected.error) {
      problems.push(inspected.error);
      continue;
    }
    if (!inspected.acceptsByExtension) {
      problems.push(
        `${relative} does not judge the file by its extension — the library judges by extension, so ` +
          'the interface has to as well, or the two answer differently about the same file',
      );
    }
    if (inspected.usesTypePrefix) {
      problems.push(
        `${relative} judges the file by the browser's content type (f.type.startsWith(...)) — ` +
          'the browser may not know the type, and the library judges by extension anyway',
      );
    }
  }

  return problems;
}
