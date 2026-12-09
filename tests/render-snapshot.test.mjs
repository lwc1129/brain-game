/**
 * 畫面輸出對拍基準（Issue #81）：固定輸入下，步數頁、題目頁、完成頁、分享文字的輸出
 * 必須和 tests/fixtures/render-snapshots.json 逐字相同。
 *
 * 用途：重構（Issue #75 的子單）期間證明畫面行為不變。重構會改畫面函式的參數形狀，
 * 屆時只改本檔的「怎麼呼叫」，期望輸出（fixture）不得變動。
 * 刻意改畫面文字時才更新 fixture：UPDATE_SNAPSHOTS=1 npm test，並在 PR 說明差異。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { buildStepHtml } from '../js/render/step.js';
import { buildQuestionHtml } from '../js/render/question.js';
import { buildCompleteHtml, buildShareText } from '../js/render/complete.js';
import { computeScore, countCorrect, getDiff } from '../js/logic.js';

const FIXTURE = new URL('./fixtures/render-snapshots.json', import.meta.url);
const UPDATE = process.env.UPDATE_SNAPSHOTS === '1';
const expected = existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, 'utf8')) : {};
const actual = {};

const TODAY = '2026-06-10';
const QUESTIONS = [
  { q: '3 + 4 = ?', a: '7', opts: ['6', '7', '8', '9'], type: '計算' },
  { q: '「春」的相反季節是？', a: '秋', opts: ['夏', '秋', '冬', '春'], type: '常識' },
  { q: '<b>1, 2, 4, 8</b> 下一個是？', a: '16', opts: ['10', '12', '16', '"20"'], type: '數列' },
];
const EMPTY_HIST = { total: 0, streak: 0, lastDate: null, log: [], days: 0 };
const HIST = {
  total: 245,
  streak: 4,
  lastDate: '2026-06-09',
  days: 9,
  log: [
    { date: '2026-06-03', steps: 1200, correct: 1, score: 10 },
    { date: '2026-06-05', steps: 3500, correct: 2, score: 20 },
    { date: '2026-06-06', steps: 4500, correct: 3, score: 35 },
    { date: '2026-06-07', steps: 6200, correct: 0, score: 0 },
    { date: '2026-06-08', steps: 5000, correct: 3, score: 35 },
    { date: '2026-06-09', steps: 12345, correct: 2, score: 20 },
  ],
};

const day = (steps, answers, aiGenerated = false) => ({
  steps,
  questions: QUESTIONS,
  answers,
  completed: false,
  aiGenerated,
});

// 完成頁與分享文字所需的衍生值，照主程式現行算法（js/app.js renderComplete）。
function completeArgs(d) {
  const c = countCorrect(d.answers, d.questions);
  const sc = computeScore(c);
  const dots = d.questions.map((q, i) => (d.answers[i] === q.a ? '🟢' : '🔴')).join(' ');
  return { c, sc, dots, diff: getDiff(d.steps) };
}

function snap(name, output) {
  actual[name] = output;
  if (UPDATE) return;
  assert.ok(name in expected, `fixture 缺少「${name}」，請以 UPDATE_SNAPSHOTS=1 產生並檢查`);
  assert.equal(output, expected[name], `「${name}」輸出與基準不同`);
}

test('步數頁：新使用者（無歷史）', () => snap('step/new-user', buildStepHtml(EMPTY_HIST)));
test('步數頁：有歷史（只顯示最近 5 筆）', () => snap('step/with-history', buildStepHtml(HIST)));

for (const [name, d] of [
  ['question/unanswered-bank-hard', day(1500, [])],
  ['question/partial-medium', day(3000, ['7', '夏'])],
  ['question/all-answered-ai-easy', day(4500, ['7', '秋', '"20"'], true)],
  ['question/all-correct-super-easy', day(8000, ['7', '秋', '16'])],
]) {
  test(`題目頁：${name}`, () => snap(name, buildQuestionHtml(d, getDiff(d.steps))));
}

for (const [name, d, hist] of [
  ['complete/3-correct-bank', day(4500, ['7', '秋', '16']), HIST],
  ['complete/2-correct-ai', day(3000, ['7', '秋', '10'], true), HIST],
  ['complete/1-correct-first-day', day(1500, ['7', '夏', '10']), EMPTY_HIST],
  ['complete/0-correct', day(99999, ['6', '夏', '10']), HIST],
]) {
  test(`完成頁與分享文字：${name}`, () => {
    const { c, sc, dots, diff } = completeArgs(d);
    snap(name, buildCompleteHtml(TODAY, d, c, sc, diff, hist, dots));
    snap(`${name}/share-text`, buildShareText(TODAY, d, c, dots));
  });
}

test('fixture 沒有多餘的項目', () => {
  if (UPDATE) {
    writeFileSync(FIXTURE, JSON.stringify(actual, null, 2) + '\n');
    return;
  }
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(actual).sort());
});
