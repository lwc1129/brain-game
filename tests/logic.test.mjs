// 前端純邏輯（js/logic.js）單元測試。
// 執行：node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_STEPS,
  parseSteps,
  applyDailyResult,
  checkArithmeticAnswer,
  computeScore,
  countCorrect,
  effectiveStreak,
  evaluateArithmetic,
  formatDateKey,
  getDiff,
  isValidBankQuestion,
  MIN_PER_DIFFICULTY,
  isValidQuestion,
  isValidQuestionBank,
  isValidQuestions,
  describeQuestionsDefect,
  DEFECT_LOG_TEXT_LEN,
  refersToUnseenContent,
  MAX_HISTORY_LOG,
  MAX_OPTION_LEN,
  MAX_QUESTION_LEN,
  pickQuestions,
  playedDays,
  revertDailyResult,
  settleWithin,
  shareMsg,
  shuffleOptions,
  yesterdayKey,
} from '../js/logic.js';

function makeQuestion(text = '1 + 1 = ？') {
  // 「計算」題在即時出題必須是純算式；自訂題文的夾具改用「常識」。
  const type = text === '1 + 1 = ？' ? '計算' : '常識';
  return { type, q: text, a: '2', opts: ['2', '3', '1', '4'] };
}

function makeBank(n = 3) {
  const bank = {};
  for (const d of ['hard', 'medium', 'easy', 'super_easy']) {
    bank[d] = Array.from({ length: n }, (_, i) => makeQuestion(`${d} 題目 ${i}？`));
  }
  return bank;
}

// ── 難度判定 ─────────────────────────────────────────────────────────────
test('getDiff 邊界值', () => {
  assert.equal(getDiff(0).key, 'hard');
  assert.equal(getDiff(1999).key, 'hard');
  assert.equal(getDiff(2000).key, 'medium');
  assert.equal(getDiff(4000).key, 'medium');
  assert.equal(getDiff(4001).key, 'easy');
  assert.equal(getDiff(6000).key, 'easy');
  assert.equal(getDiff(6001).key, 'super_easy');
});

// ── 抽題 ─────────────────────────────────────────────────────────────────
test('pickQuestions 抽出指定題數且不重複', () => {
  const pool = Array.from({ length: 10 }, (_, i) => makeQuestion(`題 ${i}？`));
  const picked = pickQuestions(pool, 3);
  assert.equal(picked.length, 3);
  assert.equal(new Set(picked.map((q) => q.q)).size, 3);
});

test('pickQuestions 優先排除近期出過的題目', () => {
  const pool = Array.from({ length: 10 }, (_, i) => makeQuestion(`題 ${i}？`));
  const recent = new Set(pool.slice(0, 7).map((q) => q.q));
  for (let i = 0; i < 20; i++) {
    const picked = pickQuestions(pool, 3, recent);
    assert.equal(picked.length, 3);
    for (const q of picked) assert.ok(!recent.has(q.q), `${q.q} 不應在近期清單中`);
  }
});

test('pickQuestions 新題不足時回頭使用近期題目，保證抽得滿', () => {
  const pool = Array.from({ length: 5 }, (_, i) => makeQuestion(`題 ${i}？`));
  const recent = new Set(pool.slice(0, 4).map((q) => q.q));
  const picked = pickQuestions(pool, 3, recent);
  assert.equal(picked.length, 3);
  assert.ok(picked.some((q) => !recent.has(q.q)), '唯一的新題必須被抽中');
});

test('pickQuestions 題池小於需求時全數回傳', () => {
  const pool = [makeQuestion('唯一一題？')];
  assert.equal(pickQuestions(pool, 3).length, 1);
});

function makeTypedQuestion(type, text) {
  return { ...makeQuestion(text), type };
}

test('pickQuestions 題型多樣性：題型足夠時單場三題皆不同題型', () => {
  const pool = [];
  for (const type of ['計算', '邏輯', '記憶', '常識']) {
    for (let i = 0; i < 5; i++) pool.push(makeTypedQuestion(type, `${type} 題 ${i}？`));
  }
  for (let i = 0; i < 20; i++) {
    const picked = pickQuestions(pool, 3);
    assert.equal(new Set(picked.map((q) => q.type)).size, 3, '三題應為三種不同題型');
  }
});

test('pickQuestions 題型多樣性：題池只有單一題型時仍抽滿', () => {
  const pool = Array.from({ length: 10 }, (_, i) => makeQuestion(`題 ${i}？`));
  const picked = pickQuestions(pool, 3);
  assert.equal(picked.length, 3);
  assert.equal(new Set(picked.map((q) => q.q)).size, 3, '題目不可重複');
});

test('pickQuestions 題型多樣性：兩種題型時涵蓋兩種', () => {
  const pool = [];
  for (const type of ['計算', '邏輯']) {
    for (let i = 0; i < 5; i++) pool.push(makeTypedQuestion(type, `${type} 題 ${i}？`));
  }
  for (let i = 0; i < 20; i++) {
    const picked = pickQuestions(pool, 3);
    assert.equal(picked.length, 3);
    assert.equal(new Set(picked.map((q) => q.type)).size, 2, '兩種題型都應出現');
  }
});

test('pickQuestions 新舊優先序高於題型多樣性：同題型新題優先於異題型舊題', () => {
  const pool = [
    ...Array.from({ length: 3 }, (_, i) => makeTypedQuestion('計算', `新計算題 ${i}？`)),
    ...['邏輯', '記憶', '常識'].map((t) => makeTypedQuestion(t, `舊${t}題？`)),
  ];
  const recent = new Set(pool.slice(3).map((q) => q.q));
  for (let i = 0; i < 20; i++) {
    const picked = pickQuestions(pool, 3, recent);
    for (const q of picked) assert.ok(!recent.has(q.q), '必須先抽完新題才能動用近期出過的題');
  }
});

test('shuffleOptions 打亂選項順序：正確答案不會永遠在第一個', () => {
  const qs = Array.from({ length: 30 }, (_, i) => makeQuestion(`題 ${i}？`));
  const out = shuffleOptions(qs);
  for (const [i, q] of out.entries()) {
    assert.deepEqual([...q.opts].sort(), [...qs[i].opts].sort(), '選項集合不變');
    assert.ok(q.opts.includes(q.a), '正確答案仍在選項中');
  }
  assert.ok(
    out.some((q) => q.opts[0] !== q.a),
    '30 題中至少一題的第一個選項不是正確答案'
  );
  // 不修改原資料
  assert.equal(qs[0].opts[0], qs[0].a);
});

// ── 計分 ─────────────────────────────────────────────────────────────────
test('computeScore：每題 10 分，全對加 5 分', () => {
  assert.equal(computeScore(0), 0);
  assert.equal(computeScore(1), 10);
  assert.equal(computeScore(2), 20);
  assert.equal(computeScore(3), 35);
});

test('countCorrect 比對答案', () => {
  const qs = [makeQuestion('a？'), makeQuestion('b？'), makeQuestion('c？')];
  assert.equal(countCorrect(['2', '3', '2'], qs), 2);
  assert.equal(countCorrect([], qs), 0);
});

test('shareMsg 對應各種成績', () => {
  for (const c of [0, 1, 2, 3]) assert.equal(typeof shareMsg(c), 'string');
  assert.notEqual(shareMsg(3), shareMsg(0));
});

// ── 歷史統計 ─────────────────────────────────────────────────────────────
test('applyDailyResult：達標步數延續連勝', () => {
  const hist = { total: 100, streak: 2, lastDate: '2026-06-09', log: [] };
  const next = applyDailyResult(hist, {
    today: '2026-06-10',
    yesterday: '2026-06-09',
    steps: 5000,
    correct: 3,
    score: 35,
  });
  assert.equal(next.streak, 3);
  assert.equal(next.lastDate, '2026-06-10');
  assert.equal(next.total, 135);
  assert.equal(next.log.length, 1);
  // 原物件不被修改
  assert.equal(hist.streak, 2);
  assert.equal(hist.log.length, 0);
});

test('applyDailyResult：中斷後連勝重設為 1', () => {
  const hist = { total: 0, streak: 5, lastDate: '2026-06-01', log: [] };
  const next = applyDailyResult(hist, {
    today: '2026-06-10',
    yesterday: '2026-06-09',
    steps: 3000,
    correct: 1,
    score: 10,
  });
  assert.equal(next.streak, 1);
});

test('applyDailyResult：步數未達標不影響連勝', () => {
  const hist = { total: 0, streak: 5, lastDate: '2026-06-09', log: [] };
  const next = applyDailyResult(hist, {
    today: '2026-06-10',
    yesterday: '2026-06-09',
    steps: 2999,
    correct: 1,
    score: 10,
  });
  assert.equal(next.streak, 5);
  assert.equal(next.lastDate, '2026-06-09');
});

test('applyDailyResult：記錄超過上限時裁掉最舊', () => {
  const log = Array.from({ length: MAX_HISTORY_LOG }, (_, i) => ({
    date: `d${i}`,
    steps: 0,
    correct: 0,
    score: 0,
  }));
  const next = applyDailyResult(
    { total: 0, streak: 0, lastDate: null, log },
    { today: '2026-06-10', yesterday: '2026-06-09', steps: 0, correct: 0, score: 0 }
  );
  assert.equal(next.log.length, MAX_HISTORY_LOG);
  assert.equal(next.log.at(-1).date, '2026-06-10');
});

// #33：同日重複套用不得灌水 total／log（返回主頁後重玩的防禦層）
test('applyDailyResult：同日已有記錄時以新結果取代，不重複累加', () => {
  const first = applyDailyResult(
    { total: 0, streak: 0, lastDate: null, log: [] },
    { today: '2026-06-10', yesterday: '2026-06-09', steps: 5000, correct: 2, score: 20 }
  );
  assert.equal(first.total, 20);
  assert.equal(first.log.length, 1);

  const second = applyDailyResult(first, {
    today: '2026-06-10',
    yesterday: '2026-06-09',
    steps: 4000,
    correct: 1,
    score: 10,
  });
  assert.equal(second.total, 10, 'total 應為新分數，非 20+10');
  assert.equal(second.log.length, 1, '同日只保留一筆記錄');
  assert.equal(second.log[0].score, 10);
  assert.equal(second.log[0].steps, 4000);
  assert.equal(second.streak, 1);
  assert.equal(second.lastDate, '2026-06-10');
});

// #33：修復前已被本 bug 污染成同日多筆的歷史，重玩時必須把每一筆都扣回，
// 否則 revertDailyResult 移除全部同日記錄、卻只扣第一筆分數，會殘留灌水。
test('applyDailyResult：同日已有多筆污染記錄時，撤銷金額需加總全部同日分數', () => {
  const corrupted = {
    total: 30,
    streak: 1,
    lastDate: '2026-06-10',
    log: [
      { date: '2026-06-10', steps: 5000, correct: 2, score: 20 },
      { date: '2026-06-10', steps: 5000, correct: 1, score: 10 },
    ],
  };
  const next = applyDailyResult(corrupted, {
    today: '2026-06-10',
    yesterday: '2026-06-09',
    steps: 5000,
    correct: 3,
    score: 35,
  });
  assert.equal(next.total, 35, 'total 應只剩新分數，不得殘留舊的重複分數');
  assert.equal(next.log.length, 1, '污染的同日多筆記錄應收斂為一筆');
  assert.equal(next.log[0].score, 35);
});

test('revertDailyResult 撤銷當日分數與記錄', () => {
  const hist = {
    total: 135,
    streak: 3,
    lastDate: '2026-06-10',
    log: [
      { date: '2026-06-09', steps: 4000, correct: 2, score: 20 },
      { date: '2026-06-10', steps: 5000, correct: 3, score: 35 },
    ],
  };
  const next = revertDailyResult(hist, { today: '2026-06-10', score: 35 });
  assert.equal(next.total, 100);
  assert.equal(next.log.length, 1);
  assert.equal(next.log[0].date, '2026-06-09');
  // lastDate===today 時從 stored streak 撤一日，不從可能被截斷的 log 重算
  assert.equal(next.streak, 2);
  assert.equal(next.lastDate, '2026-06-09');
});

// #33 Codex P1：streak > MAX_HISTORY_LOG 時，同日取代不得從 capped log 重算而永久縮水
test('applyDailyResult：streak 超過 MAX_HISTORY_LOG 時同日重玩須保留 streak', () => {
  const today = '2026-06-10';
  const yesterday = '2026-06-09';
  const streakDays = MAX_HISTORY_LOG + 5; // 35 > 30
  const log = [];
  for (let i = MAX_HISTORY_LOG - 1; i >= 0; i--) {
    const d = new Date(`${today}T12:00:00`);
    d.setDate(d.getDate() - i);
    log.push({
      date: formatDateKey(d),
      steps: 5000,
      correct: 3,
      score: 35,
    });
  }
  const hist = {
    total: streakDays * 35,
    streak: streakDays,
    lastDate: today,
    log,
  };
  assert.equal(hist.log.length, MAX_HISTORY_LOG);

  const replaced = applyDailyResult(hist, {
    today,
    yesterday,
    steps: 5000,
    correct: 2,
    score: 20,
  });
  assert.equal(replaced.streak, streakDays, '同日重玩不得把 31+ streak 縮成 ≤ MAX_HISTORY_LOG');
  assert.equal(replaced.lastDate, today);
  assert.equal(replaced.total, streakDays * 35 - 35 + 20);
  assert.equal(replaced.log.length, MAX_HISTORY_LOG);
  assert.equal(replaced.log.filter((e) => e.date === today).length, 1);
  assert.equal(replaced.log.at(-1).score, 20);
});

// ── 題庫驗證 ─────────────────────────────────────────────────────────────
test('isValidQuestionBank：合法題庫通過', () => {
  assert.ok(isValidQuestionBank(makeBank()));
});

test('isValidQuestionBank：缺難度、題數不足、答案不在選項中皆失敗', () => {
  const missing = makeBank();
  delete missing.hard;
  assert.equal(isValidQuestionBank(missing), false);

  const short = makeBank();
  short.easy = short.easy.slice(0, 2);
  assert.equal(isValidQuestionBank(short), false);

  const badAnswer = makeBank();
  badAnswer.hard[0] = { ...badAnswer.hard[0], a: '不存在的答案' };
  assert.equal(isValidQuestionBank(badAnswer), false);

  assert.equal(isValidQuestionBank(null), false);
  assert.equal(isValidQuestionBank([]), false);
});

test('isValidQuestions：AI 回傳題組驗證', () => {
  assert.ok(isValidQuestions([makeQuestion(), makeQuestion(), makeQuestion()]));
  assert.equal(isValidQuestions([makeQuestion(), makeQuestion()]), false);
  assert.equal(isValidQuestions('not-an-array'), false);
  const bad = makeQuestion();
  bad.opts = ['2', '3'];
  assert.equal(isValidQuestions([makeQuestion(), makeQuestion(), bad]), false);
});

test('isValidQuestions / isValidQuestionBank：選項重複時不通過', () => {
  const dup = makeQuestion();
  dup.opts = ['2', '2', '3', '4'];
  assert.equal(isValidQuestions([makeQuestion(), makeQuestion(), dup]), false);

  const bank = makeBank();
  bank.easy[0] = { ...bank.easy[0], opts: ['2', '2', '3', '4'] };
  assert.equal(isValidQuestionBank(bank), false);
});

// ── 日期 ─────────────────────────────────────────────────────────────────
test('formatDateKey / yesterdayKey', () => {
  const d = new Date(2026, 5, 10); // 2026-06-10
  assert.equal(formatDateKey(d), '2026-06-10');
  assert.equal(yesterdayKey(d), '2026-06-09');
});

test('內建題庫本身通過驗證', async () => {
  const { QB_FALLBACK } = await import('../js/fallback-questions.js');
  assert.ok(isValidQuestionBank(QB_FALLBACK));
});

// ── 累積天數（不受 MAX_HISTORY_LOG 截斷）────────────────────────────────
test('playedDays：有 days 欄位時直接使用', () => {
  assert.equal(playedDays({ days: 42, log: [] }), 42);
});

test('playedDays：舊版資料沒有 days 時以 log.length 遷移', () => {
  assert.equal(playedDays({ log: [{}, {}, {}] }), 3);
});

test('playedDays：days 非數字或 hist 缺 log 時不爆炸', () => {
  assert.equal(playedDays({ days: 'x', log: [{}] }), 1);
  assert.equal(playedDays({}), 0);
  assert.equal(playedDays(null), 0);
});

test('applyDailyResult：log 截斷後累積天數仍持續增加', () => {
  const log = Array.from({ length: MAX_HISTORY_LOG }, (_, i) => ({
    date: `2026-01-${String(i + 1).padStart(2, '0')}`,
    steps: 5000,
    correct: 3,
    score: 35,
  }));
  const hist = { total: 0, streak: 0, lastDate: null, log, days: MAX_HISTORY_LOG };
  const next = applyDailyResult(hist, {
    today: '2026-02-01',
    yesterday: '2026-01-31',
    steps: 5000,
    correct: 3,
    score: 35,
  });
  assert.equal(next.log.length, MAX_HISTORY_LOG);
  assert.equal(next.days, MAX_HISTORY_LOG + 1);
});

test('applyDailyResult：同日重玩不重複累加天數', () => {
  const args = { today: '2026-06-10', yesterday: '2026-06-09', steps: 5000, correct: 3, score: 35 };
  const first = applyDailyResult({ total: 0, streak: 0, lastDate: null, log: [], days: 5 }, args);
  const second = applyDailyResult(first, { ...args, correct: 1, score: 10 });
  assert.equal(first.days, 6);
  assert.equal(second.days, 6);
});

test('revertDailyResult：撤銷當日時天數減一，當日無記錄時不變', () => {
  const hist = {
    total: 35,
    streak: 0,
    lastDate: null,
    log: [{ date: '2026-06-10', steps: 1000, correct: 3, score: 35 }],
    days: 40,
  };
  assert.equal(revertDailyResult(hist, { today: '2026-06-10', score: 35 }).days, 39);
  assert.equal(revertDailyResult(hist, { today: '2026-06-11', score: 0 }).days, 40);
});

test('revertDailyResult：天數不會低於 0', () => {
  const hist = {
    total: 35,
    streak: 0,
    lastDate: null,
    log: [{ date: '2026-06-10', steps: 1000, correct: 3, score: 35 }],
    days: 0,
  };
  assert.equal(revertDailyResult(hist, { today: '2026-06-10', score: 35 }).days, 0);
});

// ── 顯示用連勝（中斷後歸零）──────────────────────────────────────────────
test('effectiveStreak：lastDate 為今天或昨天時沿用 streak', () => {
  assert.equal(effectiveStreak({ streak: 7, lastDate: '2026-06-10' }, '2026-06-10', '2026-06-09'), 7);
  assert.equal(effectiveStreak({ streak: 7, lastDate: '2026-06-09' }, '2026-06-10', '2026-06-09'), 7);
});

test('effectiveStreak：lastDate 為 2 天前時顯示 0', () => {
  assert.equal(effectiveStreak({ streak: 7, lastDate: '2026-06-08' }, '2026-06-10', '2026-06-09'), 0);
});

test('effectiveStreak：從未達標（lastDate 為 null）時顯示 0', () => {
  assert.equal(effectiveStreak({ streak: 0, lastDate: null }, '2026-06-10', '2026-06-09'), 0);
});

test('effectiveStreak：今天步數不足但昨天達標，連勝仍保留', () => {
  const hist = applyDailyResult(
    { total: 0, streak: 4, lastDate: '2026-06-09', log: [] },
    { today: '2026-06-10', yesterday: '2026-06-09', steps: 1000, correct: 3, score: 35 }
  );
  assert.equal(effectiveStreak(hist, '2026-06-10', '2026-06-09'), 4);
  // 隔天再看：昨天（06-10）沒達標，連勝已斷
  assert.equal(effectiveStreak(hist, '2026-06-11', '2026-06-10'), 0);
});

test('effectiveStreak：hist 為 null / undefined 時回 0 而非拋錯', () => {
  assert.equal(effectiveStreak(null, '2026-06-10', '2026-06-09'), 0);
  assert.equal(effectiveStreak(undefined, '2026-06-10', '2026-06-09'), 0);
});

// ── isValidQuestion：題型白名單與長度上限 ────────────────────────────────
test('isValidQuestion：合法題目通過', () => {
  assert.equal(isValidQuestion(makeQuestion()), true);
});

test('isValidQuestion：題型不在白名單時不通過', () => {
  assert.equal(isValidQuestion({ ...makeQuestion(), type: '<script>' }), false);
  assert.equal(isValidQuestion({ ...makeQuestion(), type: 123 }), false);
});

test('isValidQuestion：空白題目、空白答案或空白選項不通過', () => {
  assert.equal(isValidQuestion({ ...makeQuestion(), q: '   ' }), false);
  assert.equal(isValidQuestion({ ...makeQuestion(), a: '', opts: ['', '3', '1', '4'] }), false);
  assert.equal(isValidQuestion({ ...makeQuestion(), opts: ['2', ' ', '1', '4'] }), false);
});

test('isValidQuestion：題目或選項超過長度上限時不通過，剛好等於上限時通過', () => {
  assert.equal(isValidQuestion({ ...makeQuestion(), q: '字'.repeat(MAX_QUESTION_LEN) }), true);
  assert.equal(isValidQuestion({ ...makeQuestion(), q: '字'.repeat(MAX_QUESTION_LEN + 1) }), false);
  const long = '選'.repeat(MAX_OPTION_LEN + 1);
  assert.equal(isValidQuestion({ ...makeQuestion(), opts: ['2', '3', '1', long] }), false);
});

// ── 純算式題驗算 ─────────────────────────────────────────────────────────
test('evaluateArithmetic：先乘除後加減、括號、負號', () => {
  assert.equal(evaluateArithmetic('8 × 11 − 5 × 4'), 68);
  assert.equal(evaluateArithmetic('(2 + 3) × 4'), 20);
  assert.equal(evaluateArithmetic('（2＋3）×4'), 20);
  assert.equal(evaluateArithmetic('100 ÷ 4 - 5'), 20);
  assert.equal(evaluateArithmetic('-3 + 10'), 7);
  assert.equal(evaluateArithmetic('1.5 * 2'), 3);
});

test('evaluateArithmetic：語法錯誤回傳 null', () => {
  assert.equal(evaluateArithmetic('3 +'), null);
  assert.equal(evaluateArithmetic('(1 + 2'), null);
  assert.equal(evaluateArithmetic('1 2'), null);
  assert.equal(evaluateArithmetic('3 & 4'), null);
  assert.equal(evaluateArithmetic(''), null);
});

test('checkArithmeticAnswer：純算式題答案正確回 true，允許單位與千分位', () => {
  assert.equal(checkArithmeticAnswer({ q: '8 × 11 − 5 × 4 = ？', a: '68' }), true);
  assert.equal(checkArithmeticAnswer({ q: '15 × 13 + 53 =?', a: '248' }), true);
  assert.equal(checkArithmeticAnswer({ q: '50 × 30 = ？', a: '1,500元' }), true);
});

test('checkArithmeticAnswer：純算式題答案錯誤回 false', () => {
  assert.equal(checkArithmeticAnswer({ q: '8 × 11 − 5 × 4 = ？', a: '412' }), false);
  assert.equal(checkArithmeticAnswer({ q: '2 + 2 = ？', a: '四' }), false);
  assert.equal(checkArithmeticAnswer({ q: '5 ÷ 0 = ？', a: '0' }), false);
});

test('checkArithmeticAnswer：應用題或無法解析的題目回 null（不適用）', () => {
  assert.equal(checkArithmeticAnswer({ q: '一本書420頁，每天讀35頁，幾天可以讀完？', a: '12天' }), null);
  assert.equal(checkArithmeticAnswer({ q: '3x = 12，x = ？', a: '4' }), null);
  assert.equal(checkArithmeticAnswer({ q: '2, 4, 6, ？', a: '8' }), null);
  assert.equal(checkArithmeticAnswer(null), null);
});

test('isValidQuestions：純算式題答案算錯時整組不通過', () => {
  const wrong = { type: '計算', q: '7 × 8 = ？', a: '54', opts: ['54', '56', '58', '64'] };
  const right = { ...wrong, a: '56' };
  assert.equal(isValidQuestions([right, makeQuestion('b？'), makeQuestion('c？')]), true);
  assert.equal(isValidQuestions([wrong, makeQuestion('b？'), makeQuestion('c？')]), false);
});

// ── 即時 AI 出題品質閘門 ─────────────────────────────────────────────────
const okQ = () => makeQuestion('天空是什麼顏色？');
const liveSet = (q) => [q, okQ(), okQ()];

test('refersToUnseenContent：引用題文以外的內容才算', () => {
  for (const q of [
    '剛才清單中的第三樣水果是什麼？',
    '剛剛看到的數字是多少？',
    '上述文章的主角是誰？',
    '上面的圖形有幾個角？',
    '前面提到的城市在哪裡？',
    '先前出現的顏色是哪一個？',
  ]) {
    assert.equal(refersToUnseenContent({ q }), true, q);
  }
  for (const q of [
    '請記住以下水果：蘋果、香蕉、葡萄。請問剛才說的第二種水果是什麼？',
    '請記住這串數字 3、8、5，剛才的第二個數字是多少？',
    '台灣最高的山是哪一座？',
    '8 × 7 = ？',
  ]) {
    assert.equal(refersToUnseenContent({ q }), false, q);
  }
});

test('refersToUnseenContent：非物件或 q 不是字串時回傳 false（結構交給 isValidQuestion）', () => {
  assert.equal(refersToUnseenContent(null), false);
  assert.equal(refersToUnseenContent({}), false);
  assert.equal(refersToUnseenContent({ q: 123 }), false);
});

test('isValidQuestions：題文引用沒看過的內容時整組不通過', () => {
  const bad = { type: '記憶', q: '剛才清單中的第三樣水果是什麼？', a: '香蕉', opts: ['香蕉', '蘋果', '葡萄', '西瓜'] };
  assert.equal(isValidQuestions(liveSet(bad)), false);
  const inline = { ...bad, q: '請記住：蘋果、葡萄、香蕉。剛才清單中的第三樣水果是什麼？' };
  assert.equal(isValidQuestions(liveSet(inline)), true);
});

test('isValidQuestions：「計算」題必須是純算式，應用題與帶前綴的算式不收', () => {
  const word = { type: '計算', q: '一顆蘋果 15 元，買 3 顆要多少元？', a: '45元', opts: ['45元', '40元', '35元', '50元'] };
  assert.equal(isValidQuestions(liveSet(word)), false, '應用題即使答案正確也無法驗算');
  const prefixed = { type: '計算', q: '請問 8 × 7 = ？', a: '56', opts: ['56', '54', '58', '64'] };
  assert.equal(isValidQuestions(liveSet(prefixed)), false);
  const pure = { type: '計算', q: '8 × 7 = ？', a: '56', opts: ['56', '54', '58', '64'] };
  assert.equal(isValidQuestions(liveSet(pure)), true);
  assert.equal(isValidQuestions(liveSet({ ...pure, a: '54' })), false);
});

test('isValidQuestions：非計算題型不要求純算式，但剛好是純算式時仍要算對', () => {
  const logic = { type: '邏輯', q: '3 + 4 = ？', a: '7', opts: ['7', '6', '8', '9'] };
  assert.equal(isValidQuestions(liveSet(logic)), true);
  assert.equal(isValidQuestions(liveSet({ ...logic, a: '8' })), false);
  // 已知限制：非計算題的答案對錯不在檢查範圍（數列答錯仍會通過）。
  const seq = { type: '數列', q: '2、4、8、16，下一個數是多少？', a: '24', opts: ['24', '32', '20', '18'] };
  assert.equal(isValidQuestions(liveSet(seq)), true);
});

test('describeQuestionsDefect：合法題組回傳 null，與 isValidQuestions 一致', () => {
  assert.equal(describeQuestionsDefect(liveSet(okQ())), null);
  assert.equal(isValidQuestions(liveSet(okQ())), true);
});

test('describeQuestionsDefect：題組層級的缺陷', () => {
  assert.deepEqual(describeQuestionsDefect(null), { rule: 'not_array' });
  assert.deepEqual(describeQuestionsDefect('x'), { rule: 'not_array' });
  assert.deepEqual(describeQuestionsDefect([okQ(), okQ()]), { rule: 'too_few' });
});

test('describeQuestionsDefect：各規則回報代碼、題號、題型與題文', () => {
  const cases = [
    ['structure', { type: '常識', q: '缺選項？', a: '2', opts: ['2', '3'] }],
    ['unseen_content', { type: '常識', q: '剛才清單中的第三樣水果是什麼？', a: '2', opts: ['2', '3', '1', '4'] }],
    ['calc_not_arithmetic', { type: '計算', q: '一顆蘋果 15 元，買 3 顆要多少元？', a: '45元', opts: ['45元', '40元', '35元', '50元'] }],
    ['arithmetic_wrong', { type: '計算', q: '7 × 8 = ？', a: '54', opts: ['54', '56', '58', '64'] }],
    ['arithmetic_wrong', { type: '邏輯', q: '3 + 4 = ？', a: '8', opts: ['7', '6', '8', '9'] }],
  ];
  for (const [rule, bad] of cases) {
    const qs = [okQ(), bad, okQ()];
    assert.deepEqual(describeQuestionsDefect(qs), { rule, index: 1, type: bad.type, q: bad.q }, rule);
    assert.equal(isValidQuestions(qs), false, rule);
  }
});

test('describeQuestionsDefect：只回報第一個缺陷；題文截斷；非物件題目不拋錯', () => {
  const longQ = { type: '計算', q: `${'字'.repeat(150)}？`, a: '2', opts: ['2', '3', '1', '4'] };
  const d = describeQuestionsDefect([longQ, { type: '計算', q: '7 × 8 = ？', a: '54', opts: ['54', '56', '58', '64'] }, okQ()]);
  assert.equal(d.index, 0);
  assert.equal(d.rule, 'calc_not_arithmetic');
  assert.equal(d.q.length, DEFECT_LOG_TEXT_LEN);
  assert.deepEqual(describeQuestionsDefect([null, okQ(), okQ()]), { rule: 'structure', index: 0, type: null, q: null });
  assert.deepEqual(describeQuestionsDefect([{ type: 5, q: 7 }, okQ(), okQ()]), { rule: 'structure', index: 0, type: null, q: null });
});

test('refersToUnseenContent：現有題庫與內建題庫命中數為 0', async () => {
  const { readFile } = await import('node:fs/promises');
  const { QB_FALLBACK } = await import('../js/fallback-questions.js');
  const bank = JSON.parse(await readFile(new URL('../questions.json', import.meta.url), 'utf8'));
  const hits = [];
  for (const src of [bank, QB_FALLBACK]) {
    for (const d of Object.keys(src)) for (const q of src[d]) if (refersToUnseenContent(q)) hits.push(q.q);
  }
  assert.deepEqual(hits, []);
});

test('checkArithmeticAnswer：題庫與內建題庫的純算式題全部算對', async () => {
  const { readFile } = await import('node:fs/promises');
  const { QB_FALLBACK } = await import('../js/fallback-questions.js');
  const bank = JSON.parse(await readFile(new URL('../questions.json', import.meta.url), 'utf8'));
  for (const b of [bank, QB_FALLBACK]) {
    for (const qs of Object.values(b)) {
      for (const q of qs) assert.notEqual(checkArithmeticAnswer(q), false, q.q);
    }
  }
});

// ── settleWithin：背景題庫的有限等待 ─────────────────────────────────────
test('settleWithin：promise 在時限內完成時回傳其值', async () => {
  assert.deepEqual(await settleWithin(Promise.resolve(42), 100), { done: true, value: 42 });
});

test('settleWithin：逾時回傳 done:false，不會一直等', async () => {
  const never = new Promise(() => {});
  const t0 = Date.now();
  assert.deepEqual(await settleWithin(never, 30), { done: false });
  assert.ok(Date.now() - t0 < 1000);
});

test('settleWithin：promise reject 時視為已完成且無值，不往外丟錯', async () => {
  assert.deepEqual(await settleWithin(Promise.reject(new Error('x')), 100), { done: true, value: undefined });
});

test('settleWithin：非 promise 值直接視為已完成', async () => {
  assert.deepEqual(await settleWithin('ok', 100), { done: true, value: 'ok' });
});

// ── JS／Python 共用驗證案例（tests/fixtures/validator-cases.json）──────────
// 同一份案例也由 test_generate_questions.py 對 describe_question_defect 斷言，防止兩邊規則漂移。
// 語意：這一題能不能進題庫（isValidQuestionBank 對單題的判斷）。
{
  const { readFileSync } = await import('node:fs');
  const cases = JSON.parse(readFileSync(new URL('./fixtures/validator-cases.json', import.meta.url), 'utf8'));

  test('共用驗證案例：至少涵蓋 12 種情境，且合法與不合法都有', () => {
    assert.ok(cases.length >= 12);
    assert.ok(cases.some((c) => c.valid) && cases.some((c) => !c.valid));
  });

  for (const c of cases) {
    test(`共用驗證案例（JS）：${c.name} → ${c.valid ? '收' : '不收'}`, () => {
      assert.equal(isValidBankQuestion(c.question), c.valid);
    });
  }

  test('isValidQuestionBank：單題判斷與 isValidBankQuestion 一致（套用到整份題庫）', () => {
    for (const c of cases) {
      const pool = Array.from({ length: MIN_PER_DIFFICULTY }, () => c.question);
      const bank = { hard: pool, medium: pool, easy: pool, super_easy: pool };
      assert.equal(isValidQuestionBank(bank), c.valid, c.name);
    }
  });
}

test('parseSteps：0 到 MAX_STEPS 的整數回傳數字', () => {
  assert.equal(parseSteps('0'), 0);
  assert.equal(parseSteps('4500'), 4500);
  assert.equal(parseSteps(String(MAX_STEPS)), MAX_STEPS);
  assert.equal(parseSteps(' 3000 '), 3000);
});

test('parseSteps：空白、非數字、負數、超過上限回 null', () => {
  for (const raw of ['', '   ', 'abc', '-1', String(MAX_STEPS + 1), undefined, null]) {
    assert.equal(parseSteps(raw), null, `輸入 ${JSON.stringify(raw)}`);
  }
});

test('parseSteps：沿用 parseInt 的寬鬆規則（小數取整數部分、數字後的文字忽略）', () => {
  assert.equal(parseSteps('4500.9'), 4500);
  assert.equal(parseSteps('12abc'), 12);
});
