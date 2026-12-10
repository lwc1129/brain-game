// 整合測試：以當日狀態模組（js/day.js）的轉移模擬完整遊戲流程（不碰 DOM、不發真實網路請求）。
// 每個情境都真的「玩一天」：開始 → 作答 → 完成／返回主頁／重新挑戰，不再手寫今日進度物件。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  effectiveStreak,
  formatDateKey,
  MAX_HISTORY_LOG,
  playedDays,
  STREAK_STEP_GOAL,
} from '../../js/logic.js';
import { answerQuestion, emptyDay, finishDay, retryDay, startDay } from '../../js/day.js';

const QS = [
  { q: 'q1', a: 'A', opts: ['A', 'B'] },
  { q: 'q2', a: 'C', opts: ['C', 'D'] },
  { q: 'q3', a: 'E', opts: ['E', 'F'] },
];

function emptyHist() {
  return { total: 0, streak: 0, lastDate: null, log: [] };
}

// 依 pattern（每題是否答對）作答一天，回傳 { day, hist }。
// 答對 3 題 35 分、2 題 20 分、1 題 10 分、0 題 0 分。
function playDay(hist, { today, yesterday, steps = STREAK_STEP_GOAL, pattern = [true, true, true], day = emptyDay() }) {
  let d = startDay(day, { steps, questions: QS, aiGenerated: false });
  QS.forEach((q, i) => {
    d = answerQuestion(d, i, pattern[i] ? q.a : q.opts.find((o) => o !== q.a));
  });
  const done = finishDay(d, hist, { today, yesterday });
  assert.ok(done.result, '全部作答後應能完成');
  return { day: done.day, hist: done.hist };
}

// 從 start 起連續玩 n 天（每天全對、步數達連勝門檻）。
function playConsecutiveDays(hist, start, n) {
  for (let i = 0; i < n; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    const prev = new Date(d);
    prev.setDate(prev.getDate() - 1);
    hist = playDay(hist, { today: formatDateKey(d), yesterday: formatDateKey(prev) }).hist;
  }
  return hist;
}

function runProfile(name, fn) {
  try {
    fn();
    console.log(`PASS [${name}]: ${fn.description || '完整流程'}`);
  } catch (e) {
    console.log(`FAIL [${name}]: ${e.message}`);
    throw e;
  }
}

const TODAY = '2026-06-10';
const YESTERDAY = '2026-06-09';

test('integration [new-user]: 空歷史記錄首次遊戲完整流程', () => {
  runProfile('new-user', function newUserFirstGame() {
    const { day, hist } = playDay(emptyHist(), { today: TODAY, yesterday: YESTERDAY, steps: 5000 });
    assert.equal(day.completed, true);
    assert.equal(hist.streak, 1);
    assert.equal(hist.lastDate, TODAY);
    assert.equal(hist.total, 35);
    assert.equal(hist.log.length, 1);
  });
});

test('integration [streak-10]: 連續 10 天遊玩 streak = 10', () => {
  runProfile('streak-10', function streak10Days() {
    const hist = playConsecutiveDays(emptyHist(), new Date(2026, 0, 1), 10);
    assert.equal(hist.streak, 10);
    assert.equal(hist.log.length, 10);
  });
});

test('integration [broken-streak]: lastDate 為 2 天前 streak 重設為 1', () => {
  runProfile('broken-streak', function brokenStreakReset() {
    const hist = {
      total: 100,
      streak: 5,
      lastDate: '2026-06-08',
      log: [{ date: '2026-06-08', steps: STREAK_STEP_GOAL, correct: 3, score: 35 }],
    };
    const next = playDay(hist, { today: TODAY, yesterday: YESTERDAY, pattern: [true, true, false] }).hist;
    assert.equal(next.streak, 1);
    assert.equal(next.lastDate, TODAY);
  });
});

test('integration [retry-flow]: 完成後重新挑戰再重新完成', () => {
  runProfile('retry-flow', function retryFlow() {
    let { day, hist } = playDay(emptyHist(), { today: TODAY, yesterday: YESTERDAY, steps: 5000 });
    assert.equal(hist.total, 35);
    ({ day, hist } = retryDay(day, hist, { today: TODAY }));
    assert.deepEqual(day, emptyDay());
    assert.equal(hist.total, 0);
    assert.equal(hist.log.length, 0);
    ({ day, hist } = playDay(hist, { today: TODAY, yesterday: YESTERDAY, steps: 4000, pattern: [true, true, false], day }));
    assert.equal(hist.total, 20);
    assert.equal(hist.log.length, 1);
    assert.equal(hist.log[0].score, 20);
  });
});

// Issue #33：完成 → 返回主頁（清空當日進度、不撤銷成績）→ 再完成，不得同日重複計分
test('integration [return-home-replay]: 返回主頁後重玩不重複計分', () => {
  runProfile('return-home-replay', function returnHomeReplay() {
    let { day, hist } = playDay(emptyHist(), { today: TODAY, yesterday: YESTERDAY, steps: 5000, pattern: [true, true, false] });
    assert.equal(hist.total, 20);
    assert.equal(hist.log.length, 1);

    // 返回主頁：今日進度回到空白的一天，歷史不撤銷
    day = emptyDay();
    assert.equal(day.completed, false);
    assert.equal(day.steps, null);

    // 再次遊玩並完成（未先撤銷）
    ({ day, hist } = playDay(hist, { today: TODAY, yesterday: YESTERDAY, steps: 3000, pattern: [true, false, false], day }));

    assert.equal(hist.total, 10, 'total 不得變成 30');
    assert.equal(hist.log.length, 1, '同日不得出現 2 筆 log');
    assert.equal(hist.log[0].date, TODAY);
    assert.equal(hist.log[0].score, 10);
    assert.equal(day.completed, true);
  });
});

test('integration [storage-cap]: history 達 MAX_HISTORY_LOG 後 trim', () => {
  runProfile('storage-cap', function storageCapTrim() {
    const log = Array.from({ length: MAX_HISTORY_LOG }, (_, i) => ({
      date: `2026-01-${String(i + 1).padStart(2, '0')}`,
      steps: STREAK_STEP_GOAL,
      correct: 3,
      score: 35,
    }));
    const hist = { total: MAX_HISTORY_LOG * 35, streak: 1, lastDate: log.at(-1).date, log };
    const next = playDay(hist, { today: '2026-07-01', yesterday: log.at(-1).date }).hist;
    assert.equal(next.log.length, MAX_HISTORY_LOG);
    assert.equal(next.log.at(-1).date, '2026-07-01');
    assert.notEqual(next.log[0].date, log[0].date, '最舊一筆應被裁掉');
  });
});

test('integration [broken-streak]: 中斷 2 天後回來、尚未遊玩時連勝顯示 0', () => {
  runProfile('broken-streak', function brokenStreakDisplay() {
    const hist = { total: 100, streak: 5, lastDate: '2026-06-08', log: [] };
    assert.equal(effectiveStreak(hist, TODAY, YESTERDAY), 0);
  });
});

test('integration [storage-cap]: 連續遊玩 45 天，log 截斷但累積天數為 45', () => {
  runProfile('storage-cap', function storageCapDays() {
    const hist = playConsecutiveDays(emptyHist(), new Date(2026, 0, 1), 45);
    assert.equal(hist.log.length, MAX_HISTORY_LOG);
    assert.equal(playedDays(hist), 45);
    assert.equal(hist.streak, 45);
  });
});
