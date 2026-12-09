// 長者體驗相關的 render 純函式測試：分享文字、分享按鈕、頁內確認與錯誤提示。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCompleteHtml,
  buildShareText,
  SHARE_URL,
  shareButtonLabel,
} from '../js/render/complete.js';
import { buildStepHtml, STEP_ERROR_MSG } from '../js/render/step.js';
import {
  LOADING_MSG_INTERVAL_MS,
  loadingMessageAt,
  SLOW_HINT_AFTER_MS,
  SLOW_HINT_MSG,
} from '../js/render/loading.js';
import { FETCH_TIMEOUT_MS } from '../js/ai.js';
import { MAX_STEPS } from '../js/logic.js';

const data = { steps: 5234, questions: [{}, {}, {}], answers: [], aiGenerated: false };
const hist = { total: 100, streak: 3, lastDate: '2026-06-10', log: [], days: 4 };
// 完成頁只讀摘要的答對數、分數與每題對錯。
const summary = (correct) => ({
  correct,
  score: correct * 10 + (correct === 3 ? 5 : 0),
  marks: [0, 1, 2].map((i) => i < correct),
});

test('buildShareText：最後一行是網址，家人收到可直接點開', () => {
  const txt = buildShareText('2026-06-10', data, summary(2));
  assert.equal(txt.split('\n').at(-1), SHARE_URL);
  assert.ok(txt.includes('5,234 步'));
  assert.ok(txt.includes('2/3 題'));
});

test('SHARE_URL：與 index.html 的 canonical 網址一致', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes(`<link rel="canonical" href="${SHARE_URL}">`));
});

test('SHARE_URL：與 og:url、og:image、twitter:image 使用同一網域', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes(`<meta property="og:url" content="${SHARE_URL}">`));
  assert.ok(html.includes(`<meta property="og:image" content="${SHARE_URL}assets/og-image.png">`));
  assert.ok(html.includes(`<meta name="twitter:image" content="${SHARE_URL}assets/og-image.png">`));
});

test('SHARE_URL：vercel.json 非 /api/ 路徑導向同一個正式網址', async () => {
  const { readFile } = await import('node:fs/promises');
  const cfg = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const dests = cfg.redirects.map((r) => r.destination);
  assert.deepEqual(dests, [SHARE_URL]);
});

test('shareButtonLabel：支援系統分享時顯示「分享給家人」，否則顯示「複製」', () => {
  assert.equal(shareButtonLabel(true), '📤 分享給家人');
  assert.equal(shareButtonLabel(false), '📋 複製分享文字');
});

test('buildCompleteHtml：重新挑戰的確認面板預設隱藏，並寫出會扣除的分數', () => {
  const html = buildCompleteHtml('2026-06-10', data, summary(3), hist);
  assert.match(html, /id="retryConfirm"[^>]*hidden/);
  assert.ok(html.includes('今日得分 +35 將會扣除'));
  assert.ok(html.includes('id="retryYes"'));
  assert.ok(html.includes('id="retryNo"'));
  assert.match(html, /id="retryBtn"[^>]*aria-expanded="false"/);
});

test('buildCompleteHtml：複製失敗時的備援文字框預設隱藏', () => {
  const html = buildCompleteHtml('2026-06-10', data, summary(1), hist);
  assert.match(html, /id="copyFallback"[^>]*hidden/);
  assert.ok(html.includes('<textarea id="copyFallbackText" readonly'));
});

test('buildStepHtml：含頁內錯誤提示區塊（role="alert"），預設為空', () => {
  const html = buildStepHtml({ total: 0, streak: 0, lastDate: null, log: [] });
  assert.match(html, /<div id="stepErr" class="form-error" role="alert"><\/div>/);
});

test('STEP_ERROR_MSG：寫明合法範圍，而不是只說「無效」', () => {
  assert.ok(STEP_ERROR_MSG.includes('0'));
  assert.ok(STEP_ERROR_MSG.includes(MAX_STEPS.toLocaleString()));
});

test('styles.css：所有字級至少 0.875rem（約 14px）', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../css/styles.css', import.meta.url), 'utf8');
  const sizes = [...css.matchAll(/font-size:\s*([\d.]+)rem/g)].map((m) => Number(m[1]));
  assert.ok(sizes.length > 0);
  for (const s of sizes) assert.ok(s >= 0.875, `font-size ${s}rem 太小`);
});

test('styles.css：輸入框聚焦時不移除焦點外框', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../css/styles.css', import.meta.url), 'utf8');
  assert.ok(!/outline:\s*none/.test(css));
});

test('buildStepHtml：步數輸入框以 aria-describedby 關聯錯誤提示', () => {
  const html = buildStepHtml({ total: 0, streak: 0, lastDate: null, log: [] });
  assert.match(html, /id="si"[^>]*aria-describedby="stepErr db"/);
});

test('buildCompleteHtml：確認面板為頁內群組（非 modal），不宣告 alertdialog', () => {
  const html = buildCompleteHtml('2026-06-10', data, summary(3), hist);
  assert.match(html, /id="retryConfirm" role="group"/);
  assert.ok(!html.includes('alertdialog'));
});

// ── 載入畫面：等太久時改顯示等待提示 ───────────────────────────────────────
test('loadingMessageAt：一開始輪播出題訊息，每 LOADING_MSG_INTERVAL_MS 換一句', () => {
  assert.equal(loadingMessageAt(0), '🤖 AI 正在出題…');
  assert.equal(loadingMessageAt(LOADING_MSG_INTERVAL_MS), '💭 思考中，請稍候…');
  assert.equal(loadingMessageAt(LOADING_MSG_INTERVAL_MS * 2), '✨ 快好了…');
  assert.equal(loadingMessageAt(LOADING_MSG_INTERVAL_MS * 3), '🤖 AI 正在出題…');
});

test('loadingMessageAt：超過 SLOW_HINT_AFTER_MS 改為固定的等待提示，並說明會改用題庫', () => {
  assert.notEqual(loadingMessageAt(SLOW_HINT_AFTER_MS - 1), SLOW_HINT_MSG);
  assert.equal(loadingMessageAt(SLOW_HINT_AFTER_MS), SLOW_HINT_MSG);
  assert.equal(loadingMessageAt(FETCH_TIMEOUT_MS), SLOW_HINT_MSG);
  assert.ok(SLOW_HINT_MSG.includes('題庫'));
});

test('loadingMessageAt：非數字、負數、NaN 視為剛開始', () => {
  for (const v of [undefined, null, -500, Number.NaN, 'abc']) {
    assert.equal(loadingMessageAt(v), '🤖 AI 正在出題…');
  }
});

test('SLOW_HINT_AFTER_MS：要在前端放棄之前出現，長者才看得到', () => {
  assert.ok(SLOW_HINT_AFTER_MS > 0);
  assert.ok(SLOW_HINT_AFTER_MS < FETCH_TIMEOUT_MS);
});
