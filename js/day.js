// 當日狀態：「一天」的形狀與所有轉移（Issue #83）。
// 純函式：只依賴 logic.js，不碰 DOM、localStorage、網路、亂數、時鐘；
// 每個轉移都回傳新物件，不修改傳入的值。
//
// 一天的形狀與不變條件：
//   steps        整數或 null（null 代表還沒開始）
//   questions    題目陣列或 null；有值時長度恰為 QUESTIONS_PER_DAY
//   answers      字串陣列（可有空位，未作答為 undefined）；已作答的題號不可再改
//   completed    布林；為真時每一題都已作答
//   aiGenerated  布林；今天的題目是否由 AI 出題
import {
  applyDailyResult,
  computeScore,
  countCorrect,
  QUESTIONS_PER_DAY,
  revertDailyResult,
} from './logic.js';

// 唯一的「空白的一天」定義；返回主頁就是回到它。
export function emptyDay() {
  return { steps: null, questions: null, answers: [], completed: false, aiGenerated: false };
}

// 從 localStorage 讀出的值是否為合法的一天：合法就補齊缺少的欄位回傳（保留未知欄位），
// 不合法回 null，由呼叫端記 log。
export function normalizeDay(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const questionsOk =
    raw.questions == null || (Array.isArray(raw.questions) && raw.questions.length === QUESTIONS_PER_DAY);
  const answersOk = raw.answers === undefined || Array.isArray(raw.answers);
  if (!questionsOk || !answersOk) return null;
  const day = { ...emptyDay(), ...raw };
  // 亂序作答時陣列有空位，存檔時 JSON 會把空位變成 null；讀回時還原成未作答
  if (raw.answers) day.answers = raw.answers.map((a) => (a === null ? undefined : a));
  return day;
}

// 放入步數與題目、清空作答。不洗牌：選項順序由呼叫端決定。
export function startDay(day, { steps, questions, aiGenerated }) {
  return { ...day, steps, questions, answers: [], completed: false, aiGenerated: Boolean(aiGenerated) };
}

// 作答一題。該題已作答、當天已完成或題號不合法時原樣回傳同一個物件（不是錯誤）。
export function answerQuestion(day, index, option) {
  const outOfRange = !day.questions || !Number.isInteger(index) || index < 0 || index >= day.questions.length;
  if (day.completed || outOfRange || day.answers[index] !== undefined) return day;
  const answers = [...day.answers];
  answers[index] = option;
  return { ...day, answers };
}

// 唯一的「這一天成績如何」來源。marks 是每題是否答對。
export function summarizeDay(day) {
  const questions = day.questions ?? [];
  const answeredCount = questions.filter((_, i) => day.answers[i] !== undefined).length;
  const allAnswered =
    questions.length === QUESTIONS_PER_DAY &&
    day.answers.length === QUESTIONS_PER_DAY &&
    answeredCount === QUESTIONS_PER_DAY;
  const correct = questions.length ? countCorrect(day.answers, questions) : 0;
  return {
    answeredCount,
    allAnswered,
    correct,
    score: computeScore(correct),
    marks: questions.map((q, i) => day.answers[i] === q.a),
  };
}

// 完成當天：全部作答完才生效，標記完成並把成績寫進歷史。
// 未全部作答或已完成時原樣回傳，result 為 null。
export function finishDay(day, hist, { today, yesterday }) {
  const summary = summarizeDay(day);
  if (day.completed || !summary.allAnswered) return { day, hist, result: null };
  const nextHist = applyDailyResult(hist, {
    today,
    yesterday,
    steps: day.steps,
    correct: summary.correct,
    score: summary.score,
  });
  return { day: { ...day, completed: true }, hist: nextHist, result: summary };
}

// 重新挑戰：以當天自己的成績撤銷歷史，回到空白的一天。
export function retryDay(day, hist, { today }) {
  return { day: emptyDay(), hist: revertDailyResult(hist, { today, score: summarizeDay(day).score }) };
}
