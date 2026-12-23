/**
 * 架構守門測試：掃描原始碼，擋住已經整理好的結構被改回去。
 *
 * - 「鎖住」的規則現況就是 0，之後也必須維持 0。
 * - 「逐步調降」的規則允許值取盤點當下的現況（Issue #80），
 *   負責的子單合併時要把允許值調低；只能往下調，不能往上加。
 * 只讀檔案，不執行被掃描的程式。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

// ── 逐步調降的允許值（只能往下調）────────────────────────────────────────
const ALLOWED = {
  // js/app.js 呼叫 saveTodayData( 的次數；Issue #86 已調降到 1（只留 commit 這條提交路徑，鎖住）。
  appSaveTodayDataCalls: 1,
  // js/app.js 直接取得步數輸入框 #si 與開始按鈕 #startBtn 的次數；Issue #84 已調降到 0（鎖住）。
  appStepDomAccess: 0,
  // api/questions.js 在 logJson 以外直接呼叫 console.log/warn/error 的次數；Issue #82 已調降到 0（鎖住）。
  apiDirectConsoleCalls: 0,
};

// 純函式層：不碰 DOM、localStorage、網路，只能互相 import。
const PURE_MODULES = ['js/logic.js', 'js/day.js'];

const MAX_LINES = 1000;
const SKIP_DIRS = new Set(['.git', 'node_modules', '_site', '.claude', '.scratch']);

// 取出檔案中所有相對 import 的目標（以 repo 根目錄為基準的路徑）。
function relativeImports(rel) {
  const src = read(rel);
  const out = [];
  const re = /(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|import\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g;
  for (const m of src.matchAll(re)) {
    const target = m[1] ?? m[2];
    out.push(relative(root, join(root, dirname(rel), target)));
  }
  return out;
}

// 去掉註解（行註解與區塊註解），避免說明文字被當成程式碼掃描。
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"])\/\/.*$/gm, '$1');
}

function count(src, re) {
  return (src.match(re) ?? []).length;
}

function lineNumbers(src, re) {
  return src
    .split('\n')
    .map((line, i) => (re.test(line) ? i + 1 : null))
    .filter((n) => n !== null);
}

function walk(dir) {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((d) => {
    const rel = dir ? `${dir}/${d.name}` : d.name;
    if (d.isDirectory()) return SKIP_DIRS.has(d.name) ? [] : walk(rel);
    return [rel];
  });
}

describe('import 方向（鎖住）', () => {
  test('純函式層只 import 純函式層，且不出現 document、localStorage、fetch', () => {
    for (const rel of PURE_MODULES.filter((p) => existsSync(join(root, p)))) {
      const bad = relativeImports(rel).filter((t) => !PURE_MODULES.includes(t));
      assert.deepEqual(bad, [], `${rel} import 了非純函式模組`);
      const src = stripComments(read(rel));
      for (const word of [/\bdocument\./, /\blocalStorage\b/, /\bfetch\s*\(/]) {
        assert.deepEqual(lineNumbers(src, word), [], `${rel} 出現 ${word}，純函式層不可有副作用`);
      }
    }
  });

  test('畫面模組不 import storage、ai、analytics', () => {
    const forbidden = ['js/storage.js', 'js/ai.js', 'js/analytics.js'];
    for (const rel of walk('js/render')) {
      const bad = relativeImports(rel).filter((t) => forbidden.includes(t));
      assert.deepEqual(bad, [], `${rel} 不應直接依賴 ${bad.join('、')}`);
    }
  });

  test('api/ 只 import js/logic.js', () => {
    for (const rel of walk('api').filter((p) => p.endsWith('.js'))) {
      const bad = relativeImports(rel).filter((t) => t !== 'js/logic.js');
      assert.deepEqual(bad, [], `${rel} import 了 js/logic.js 以外的專案模組`);
    }
  });
});

describe('逐步調降', () => {
  test(`js/app.js 的 saveTodayData( 呼叫不超過 ${ALLOWED.appSaveTodayDataCalls} 次`, () => {
    const src = stripComments(read('js/app.js'));
    const lines = lineNumbers(src, /\bsaveTodayData\(/);
    assert.ok(
      lines.length <= ALLOWED.appSaveTodayDataCalls,
      `目前 ${lines.length} 次（行 ${lines.join(', ')}），允許 ${ALLOWED.appSaveTodayDataCalls} 次`
    );
  });

  test(`js/app.js 直接取得 #si、#startBtn 不超過 ${ALLOWED.appStepDomAccess} 次`, () => {
    const src = stripComments(read('js/app.js'));
    const re = /getElementById\(\s*['"](?:si|startBtn)['"]\s*\)/g;
    const n = count(src, re);
    assert.ok(
      n <= ALLOWED.appStepDomAccess,
      `目前 ${n} 次（行 ${lineNumbers(src, /getElementById\(\s*['"](?:si|startBtn)['"]/).join(', ')}），允許 ${ALLOWED.appStepDomAccess} 次`
    );
  });

  test(`api/questions.js 在 logJson 以外直接呼叫 console 不超過 ${ALLOWED.apiDirectConsoleCalls} 次`, () => {
    const src = stripComments(read('api/questions.js'));
    // logJson 內部是挑選函式（console.error : ...），不是呼叫，不會被這個樣式算進來。
    const lines = lineNumbers(src, /\bconsole\.(?:log|warn|error)\(/);
    assert.ok(
      lines.length <= ALLOWED.apiDirectConsoleCalls,
      `目前 ${lines.length} 次（行 ${lines.join(', ')}），允許 ${ALLOWED.apiDirectConsoleCalls} 次`
    );
  });
});

describe('檔案大小（鎖住）', () => {
  test(`所有 js、mjs、py 檔少於 ${MAX_LINES} 行`, () => {
    const over = walk('')
      .filter((p) => /\.(?:js|mjs|py)$/.test(p))
      .map((p) => [p, read(p).split('\n').length])
      .filter(([, n]) => n >= MAX_LINES);
    assert.deepEqual(over, [], `超過 ${MAX_LINES} 行，請先拆分`);
  });
});
