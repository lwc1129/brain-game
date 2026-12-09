// 當日流程對拍基準（Issue #81）：以真實瀏覽器走完
// 開始 → 答三題 → 完成 → 返回主頁 → 重玩完成 → 重新挑戰，
// 每一步之後比對 localStorage 的今日進度與歷史，鎖住重構前的行為。
// 題目與選項順序是隨機的，因此只記錄與題目內容無關的欄位（題數、作答對錯）。
// 執行：node --test --test-concurrency=1 tests/e2e/*.e2e.mjs（需要 playwright）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, normalize, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};
const TODAY = '2026-06-10';
const TODAY_KEY = `brain-game:today:${TODAY}`;

let siteDir;
let server;
let baseUrl;
let browser;

before(async () => {
  siteDir = mkdtempSync(join(tmpdir(), 'brain-game-flow-'));
  execFileSync(join(ROOT, 'scripts', 'build_site.sh'), [siteDir], { stdio: 'pipe' });
  server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    let file = join(siteDir, path);
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!file.startsWith(siteDir) || !existsSync(file)) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await new Promise((r) => server?.close(r));
  if (siteDir) rmSync(siteDir, { recursive: true, force: true });
});

// 讀出 localStorage 的今日進度與歷史，去掉隨機的題目內容。
async function readState(page) {
  const raw = await page.evaluate((k) => [localStorage.getItem(k), localStorage.getItem('brain-game:history')], TODAY_KEY);
  const day = raw[0] ? JSON.parse(raw[0]) : null;
  const hist = raw[1] ? JSON.parse(raw[1]) : null;
  if (!day) return { day, hist };
  const { questions, answers, ...rest } = day;
  return {
    day: {
      ...rest,
      questionCount: questions ? questions.length : questions,
      answers: (answers ?? []).map((a, i) => (a === questions[i].a ? 'correct' : 'wrong')),
    },
    hist,
  };
}

// 依 localStorage 裡的正解作答，pattern 為每題是否答對。
async function answerAll(page, pattern) {
  const qs = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).questions, TODAY_KEY);
  const steps = [];
  for (let i = 0; i < qs.length; i++) {
    const pick = pattern[i] ? qs[i].a : qs[i].opts.find((o) => o !== qs[i].a);
    await page.locator(`.q-opt[data-i="${i}"]`).filter({ hasText: pick }).first().click();
    steps.push(await readState(page));
  }
  return steps;
}

test('e2e [day-flow]：一天的完整流程與 localStorage 狀態', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], serviceWorkers: 'block', timezoneId: 'Asia/Taipei' });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  await page.clock.setFixedTime(new Date(`${TODAY}T10:00:00+08:00`));
  try {
    await page.goto(baseUrl);
    await page.waitForSelector('#si');
    assert.deepEqual(await readState(page), { day: null, hist: null }, '初次載入不寫入任何狀態');

    // 開始
    await page.fill('#si', '4500');
    await page.click('#startBtn');
    await page.waitForSelector('.q-opt');
    assert.deepEqual(await readState(page), {
      day: { steps: 4500, completed: false, aiGenerated: false, questionCount: 3, answers: [] },
      hist: null,
    });

    // 答三題（對、錯、對）：每答一題就存檔，歷史尚未變動
    const afterEach = await answerAll(page, [true, false, true]);
    assert.deepEqual(
      afterEach.map((s) => s.day.answers),
      [['correct'], ['correct', 'wrong'], ['correct', 'wrong', 'correct']]
    );
    assert.ok(afterEach.every((s) => s.hist === null && s.day.completed === false));

    // 完成
    await page.click('#finishBtn');
    await page.waitForSelector('.share-card');
    const firstDone = {
      day: { steps: 4500, completed: true, aiGenerated: false, questionCount: 3, answers: ['correct', 'wrong', 'correct'] },
      hist: { total: 20, streak: 1, lastDate: TODAY, log: [{ date: TODAY, steps: 4500, correct: 2, score: 20 }], days: 1 },
    };
    assert.deepEqual(await readState(page), firstDone);

    // 重新整理：停在完成頁，狀態不變
    await page.reload();
    await page.waitForSelector('.share-card');
    assert.deepEqual(await readState(page), firstDone);

    // 返回主頁：今日進度清空，歷史不撤銷
    await page.click('#backBtn');
    await page.waitForSelector('#si');
    assert.deepEqual(await readState(page), {
      day: { steps: null, completed: false, aiGenerated: false, questionCount: null, answers: [] },
      hist: firstDone.hist,
    });

    // 同日重玩並全對：同日冪等，歷史只留一筆、以新成績取代。
    // 重玩步數未達連勝門檻，今日的連勝也一併撤銷（現行行為）。
    await page.fill('#si', '1500');
    await page.click('#startBtn');
    await page.waitForSelector('.q-opt');
    await answerAll(page, [true, true, true]);
    await page.click('#finishBtn');
    await page.waitForSelector('.share-card');
    const replayDone = {
      day: { steps: 1500, completed: true, aiGenerated: false, questionCount: 3, answers: ['correct', 'correct', 'correct'] },
      hist: { total: 35, streak: 0, lastDate: null, log: [{ date: TODAY, steps: 1500, correct: 3, score: 35 }], days: 1 },
    };
    assert.deepEqual(await readState(page), replayDone);

    // 重新挑戰：撤銷今日成績與連勝，今日進度清空
    await page.click('#retryBtn');
    await page.click('#retryYes');
    await page.waitForSelector('#si');
    assert.deepEqual(await readState(page), {
      day: { steps: null, completed: false, aiGenerated: false, questionCount: null, answers: [] },
      hist: { total: 0, streak: 0, lastDate: null, log: [], days: 0 },
    });

    assert.deepEqual(pageErrors, []);
  } finally {
    await ctx.close();
  }
});
