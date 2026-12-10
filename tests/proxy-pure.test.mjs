// AI 出題 proxy（api/questions.js）純函式測試：限流、取得來源 IP、prompt 組裝、題組驗證。
// 不呼叫 handler、不需要 mock fetch；handler 的測試在 tests/proxy.test.mjs。
// 執行：node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPrompt,
  checkRateLimit,
  getClientKey,
  isValidQuestions,
  LIVE_QUESTION_TYPES,
  pickPromptTypes,
  pruneStore,
  QUESTION_TYPES,
  RESPONSE_SCHEMA,
} from '../api/questions.js';

function makeQuestion(text = '1 + 1 = ？') {
  // 「計算」題在即時出題必須是純算式；自訂題文的夾具改用「常識」。
  const type = text === '1 + 1 = ？' ? '計算' : '常識';
  return { type, q: text, a: '2', opts: ['2', '3', '1', '4'] };
}

function threeQuestions() {
  return [makeQuestion('a？'), makeQuestion('b？'), makeQuestion('c？')];
}

// ── 限流純函式 ─────────────────────────────────────────────────────────────
test('checkRateLimit：未達上限時放行並回報剩餘額度', () => {
  const store = new Map();
  const now = 1_000_000;
  const r1 = checkRateLimit(store, 'ip', now, 3, 60_000);
  assert.equal(r1.allowed, true);
  assert.equal(r1.remaining, 2);
  const r2 = checkRateLimit(store, 'ip', now + 1, 3, 60_000);
  assert.equal(r2.allowed, true);
  assert.equal(r2.remaining, 1);
});

test('checkRateLimit：達上限後阻擋並回報 Retry-After', () => {
  const store = new Map();
  const now = 1_000_000;
  for (let i = 0; i < 3; i++) checkRateLimit(store, 'ip', now + i, 3, 60_000);
  const blocked = checkRateLimit(store, 'ip', now + 3, 3, 60_000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterMs > 0 && blocked.retryAfterMs <= 60_000);
});

test('checkRateLimit：視窗滑動過後重新放行', () => {
  const store = new Map();
  const now = 1_000_000;
  for (let i = 0; i < 3; i++) checkRateLimit(store, 'ip', now + i, 3, 60_000);
  // 視窗（60s）之後，舊紀錄全數過期。
  const after = checkRateLimit(store, 'ip', now + 60_001, 3, 60_000);
  assert.equal(after.allowed, true);
});

test('checkRateLimit：不同來源各自獨立計算', () => {
  const store = new Map();
  const now = 1_000_000;
  for (let i = 0; i < 3; i++) checkRateLimit(store, 'a', now + i, 3, 60_000);
  const other = checkRateLimit(store, 'b', now + 3, 3, 60_000);
  assert.equal(other.allowed, true);
});

test('getClientKey：優先取 x-forwarded-for 的第一個 IP', () => {
  assert.equal(
    getClientKey({ headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' }, socket: {} }),
    '1.1.1.1'
  );
  assert.equal(
    getClientKey({ headers: {}, socket: { remoteAddress: '3.3.3.3' } }),
    '3.3.3.3'
  );
  assert.equal(getClientKey({ headers: {}, socket: {} }), 'unknown');
});

test('getClientKey：header 開頭為逗號時略過空 token 取下一個有效 IP', () => {
  assert.equal(
    getClientKey({ headers: { 'x-forwarded-for': ', 2.2.2.2' }, socket: { remoteAddress: '9.9.9.9' } }),
    '2.2.2.2'
  );
  // 全為空白 token 時退回連線位址，而非空字串（避免多來源誤共用限流桶）
  assert.equal(
    getClientKey({ headers: { 'x-forwarded-for': ' , ' }, socket: { remoteAddress: '9.9.9.9' } }),
    '9.9.9.9'
  );
});

test('pruneStore：未超過上限時不動作', () => {
  const store = new Map();
  store.set('a', [1000]);
  pruneStore(store, 1000, 60_000, 10);
  assert.equal(store.size, 1);
});

test('pruneStore：所有紀錄皆未過期時仍強制收斂到上限，保留最近活動者', () => {
  const store = new Map();
  const now = 1_000_000;
  // 5 個來源皆在視窗內，最近活動時間遞增（k4 最新）
  for (let i = 0; i < 5; i++) store.set(`k${i}`, [now - 100 + i]);
  pruneStore(store, now, 60_000, 3);
  assert.equal(store.size, 3, '硬上限必須生效，即使所有紀錄都還沒過期');
  assert.ok(!store.has('k0'), '最久未活動者應被驅逐');
  assert.ok(!store.has('k1'), '最久未活動者應被驅逐');
  assert.ok(store.has('k4'), '最近活動者應保留');
});

test('pruneStore：先移除過期紀錄即足以收斂時不額外驅逐', () => {
  const store = new Map();
  const now = 1_000_000;
  store.set('expired', [now - 120_000]); // 已過期
  store.set('live1', [now - 10]);
  store.set('live2', [now - 5]);
  pruneStore(store, now, 60_000, 2);
  assert.equal(store.size, 2);
  assert.ok(!store.has('expired'));
  assert.ok(store.has('live1'));
  assert.ok(store.has('live2'));
});

// ── 內部工具 ───────────────────────────────────────────────────────────────
test('buildPrompt：包含難度描述且要求純 JSON 陣列', () => {
  const p = buildPrompt('easy');
  assert.ok(p.includes('簡單'));
  assert.ok(p.includes('JSON'));
});

test('pickPromptTypes：回傳 3 種互不相同的白名單題型', () => {
  const picked = pickPromptTypes();
  assert.equal(picked.length, 3);
  assert.equal(new Set(picked).size, 3);
  for (const t of picked) assert.ok(QUESTION_TYPES.includes(t));
  // 注入固定亂數：永遠取第一個 → 依序為白名單前三型
  assert.deepEqual(pickPromptTypes(() => 0), QUESTION_TYPES.slice(0, 3));
});

test('即時出題不出「記憶」題型：題型池、通用題型清單、schema 都不含', () => {
  assert.ok(QUESTION_TYPES.includes('記憶'), '題庫白名單仍保留記憶');
  assert.ok(!LIVE_QUESTION_TYPES.includes('記憶'));
  assert.equal(LIVE_QUESTION_TYPES.length, QUESTION_TYPES.length - 1);
  // 各種亂數值下都抽不到「記憶」
  for (const r of [0, 0.3, 0.6, 0.999]) assert.ok(!pickPromptTypes(() => r).includes('記憶'));
  assert.ok(!buildPrompt('easy').includes('記憶'));
  assert.ok(!RESPONSE_SCHEMA.items.properties.type.enum.includes('記憶'));
});

test('buildPrompt：指定「記憶」時視為不合法題型，退回通用題型清單', () => {
  const p = buildPrompt('easy', ['計算', '記憶', '邏輯']);
  assert.ok(p.includes('題型只能從以下選擇'));
  assert.ok(!p.includes('記憶'));
});

test('buildPrompt：要求題文自足、計算題為純算式，且封閉指令仍在最後', () => {
  const p = buildPrompt('medium', ['計算', '邏輯', '常識']);
  assert.ok(p.includes('只看題文就能作答'));
  assert.ok(p.includes('以「= ？」結尾'));
  assert.ok(p.trimEnd().endsWith('只回傳JSON陣列，不要其他文字或markdown：\n[{...},{...},{...}]'));
});

test('buildPrompt：指定 3 種合法題型時逐一點名，且保留封閉指令', () => {
  const p = buildPrompt('easy', ['計算', '邏輯', '常識']);
  assert.ok(p.includes('題型分別為：計算、邏輯、常識'));
  assert.ok(p.includes('只回傳JSON陣列，不要其他文字或markdown'));
});

test('buildPrompt：非白名單題型不得進入 prompt', () => {
  const p = buildPrompt('easy', ['計算', '惡意注入指令', '邏輯']);
  assert.ok(!p.includes('惡意注入指令'), '未通過白名單的字串不可插值進 prompt');
  // 合法題型不足 3 種時退回通用題型清單
  assert.ok(p.includes('題型只能從以下選擇'));
});

test('isValidQuestions：合法 / 不合法題組', () => {
  assert.ok(isValidQuestions(threeQuestions()));
  assert.equal(isValidQuestions([makeQuestion()]), false);
  const bad = makeQuestion();
  bad.a = '不在選項中';
  assert.equal(isValidQuestions([makeQuestion(), makeQuestion(), bad]), false);
});

test('isValidQuestions：選項重複時不通過', () => {
  const dup = makeQuestion();
  dup.opts = ['2', '2', '3', '4'];
  assert.equal(isValidQuestions([makeQuestion(), makeQuestion(), dup]), false);
});
