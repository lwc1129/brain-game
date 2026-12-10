// 當日狀態模組（js/day.js）的單元測試：直接呼叫介面，不需要任何替身。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  answerQuestion,
  emptyDay,
  finishDay,
  normalizeDay,
  retryDay,
  startDay,
  summarizeDay,
} from '../js/day.js';

const TODAY = '2026-06-10';
const YESTERDAY = '2026-06-09';
const QS = [
  { q: 'q1', a: 'A', opts: ['A', 'B'] },
  { q: 'q2', a: 'C', opts: ['C', 'D'] },
  { q: 'q3', a: 'E', opts: ['E', 'F'] },
];
const NEW_HIST = { total: 0, streak: 0, lastDate: null, log: [] };

const started = (steps = 4500, aiGenerated = false) => startDay(emptyDay(), { steps, questions: QS, aiGenerated });
const answered = (opts, day = started()) => opts.reduce((d, o, i) => answerQuestion(d, i, o), day);

test('emptyDay：每次回傳新的空白一天', () => {
  const a = emptyDay();
  assert.deepEqual(a, { steps: null, questions: null, answers: [], completed: false, aiGenerated: false });
  a.answers.push('x');
  assert.deepEqual(emptyDay().answers, []);
});

test('normalizeDay：補齊缺少的欄位，保留未知欄位', () => {
  assert.deepEqual(normalizeDay({ steps: 6000, questions: null, extra: 1 }), { ...emptyDay(), steps: 6000, extra: 1 });
  const saved = { steps: 6000, questions: QS, answers: ['A'], completed: false };
  assert.deepEqual(normalizeDay(saved), { ...emptyDay(), ...saved });
});

test('normalizeDay：亂序作答存檔再讀回，跳過的題目仍是未作答', () => {
  // 先答第 3 題：陣列有空位，JSON.stringify 會把空位存成 null
  const d = answerQuestion(started(), 2, 'E');
  const reloaded = normalizeDay(JSON.parse(JSON.stringify(d)));
  const s = summarizeDay(reloaded);
  assert.equal(s.answeredCount, 1);
  assert.equal(s.allAnswered, false);
  assert.deepEqual(s.marks, [false, false, true]);
  // 跳過的題目仍可作答
  assert.equal(answerQuestion(reloaded, 0, 'A').answers[0], 'A');
});

for (const [name, raw] of [
  ['null', null],
  ['陣列', []],
  ['字串', 'x'],
  ['題數不是 3', { questions: [QS[0]] }],
  ['questions 不是陣列', { questions: 'x' }],
  ['answers 不是陣列', { answers: 'x' }],
]) {
  test(`normalizeDay：${name} 回 null`, () => assert.equal(normalizeDay(raw), null));
}

test('startDay：放入步數與題目、清空作答與完成狀態，不改傳入的值', () => {
  const prev = { ...emptyDay(), answers: ['X'], completed: true, aiGenerated: true };
  const d = startDay(prev, { steps: 1500, questions: QS, aiGenerated: false });
  assert.deepEqual(d, { steps: 1500, questions: QS, answers: [], completed: false, aiGenerated: false });
  assert.deepEqual(prev.answers, ['X']);
});

test('answerQuestion：記錄作答並回傳新物件', () => {
  const d0 = started();
  const d1 = answerQuestion(d0, 1, 'D');
  // 跳題作答會留下空位（與主程式現行寫法相同）
  assert.equal(d1.answers.length, 2);
  assert.equal(0 in d1.answers, false);
  assert.equal(d1.answers[1], 'D');
  assert.deepEqual(d0.answers, []);
});

test('answerQuestion：已作答、已完成或題號不合法時原樣回傳同一個物件', () => {
  const d = answerQuestion(started(), 0, 'A');
  assert.equal(answerQuestion(d, 0, 'B'), d);
  assert.equal(answerQuestion(d, 3, 'B'), d);
  assert.equal(answerQuestion(d, -1, 'B'), d);
  assert.equal(answerQuestion(d, 1.5, 'B'), d);
  const done = { ...d, completed: true };
  assert.equal(answerQuestion(done, 1, 'C'), done);
  const empty = emptyDay();
  assert.equal(answerQuestion(empty, 0, 'A'), empty);
});

test('summarizeDay：空白的一天', () => {
  assert.deepEqual(summarizeDay(emptyDay()), { answeredCount: 0, allAnswered: false, correct: 0, score: 0, marks: [] });
});

test('summarizeDay：部分作答（跳題）', () => {
  const d = answerQuestion(started(), 2, 'E');
  assert.deepEqual(summarizeDay(d), {
    answeredCount: 1,
    allAnswered: false,
    correct: 1,
    score: 10,
    marks: [false, false, true],
  });
});

test('summarizeDay：全對有額外加分', () => {
  assert.deepEqual(summarizeDay(answered(['A', 'C', 'E'])), {
    answeredCount: 3,
    allAnswered: true,
    correct: 3,
    score: 35,
    marks: [true, true, true],
  });
});

test('summarizeDay：答錯的題目', () => {
  const s = summarizeDay(answered(['B', 'C', 'F']));
  assert.equal(s.correct, 1);
  assert.equal(s.score, 10);
  assert.deepEqual(s.marks, [false, true, false]);
});

test('finishDay：全部作答後標記完成並寫入歷史', () => {
  const d = answered(['A', 'D', 'E']);
  const { day, hist, result } = finishDay(d, NEW_HIST, { today: TODAY, yesterday: YESTERDAY });
  assert.equal(day.completed, true);
  assert.equal(d.completed, false);
  assert.deepEqual(result, summarizeDay(d));
  assert.deepEqual(hist, {
    total: 20,
    streak: 1,
    lastDate: TODAY,
    log: [{ date: TODAY, steps: 4500, correct: 2, score: 20 }],
    days: 1,
  });
});

test('finishDay：未全部作答或已完成時原樣回傳，result 為 null', () => {
  const partial = answered(['A', 'C']);
  assert.deepEqual(finishDay(partial, NEW_HIST, { today: TODAY, yesterday: YESTERDAY }), {
    day: partial,
    hist: NEW_HIST,
    result: null,
  });
  const done = finishDay(answered(['A', 'C', 'E']), NEW_HIST, { today: TODAY, yesterday: YESTERDAY });
  const again = finishDay(done.day, done.hist, { today: TODAY, yesterday: YESTERDAY });
  assert.equal(again.day, done.day);
  assert.equal(again.hist, done.hist);
  assert.equal(again.result, null);
});

test('finishDay：同日重玩以新成績取代，不重複計分', () => {
  const first = finishDay(answered(['A', 'C', 'E']), NEW_HIST, { today: TODAY, yesterday: YESTERDAY });
  const replay = finishDay(answered(['B', 'D', 'F'], started(5000)), first.hist, { today: TODAY, yesterday: YESTERDAY });
  assert.equal(replay.hist.total, 0);
  assert.equal(replay.hist.log.length, 1);
  assert.equal(replay.hist.days, 1);
});

test('retryDay：以當天自己的成績撤銷歷史並回到空白的一天', () => {
  const done = finishDay(answered(['A', 'C', 'E']), NEW_HIST, { today: TODAY, yesterday: YESTERDAY });
  const { day, hist } = retryDay(done.day, done.hist, { today: TODAY });
  assert.deepEqual(day, emptyDay());
  assert.deepEqual(hist, { total: 0, streak: 0, lastDate: null, log: [], days: 0 });
});
