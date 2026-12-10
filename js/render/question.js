import { escapeHtml, qSourceTagClass, qSourceLabel, sourceBannerHtml } from './helpers.js';
import { getDiff, POINTS_PER_CORRECT, QUESTIONS_PER_DAY } from '../logic.js';

function questionCardHtml(q, i, diff, aiGenerated, answered, ans) {
  const ok = answered && ans === q.a;
  const safeQ = escapeHtml(q.q);
  const safeA = escapeHtml(q.a);
  const opts = q.opts
    .map((o) => {
      const safeO = escapeHtml(o);
      let c = 'q-opt';
      if (answered) {
        if (o === q.a) c += ' correct';
        else if (o === ans) c += ' wrong';
      }
      return `<button class="${c}" data-i="${i}" data-o="${safeO}" ${answered ? 'disabled' : ''}>${safeO}</button>`;
    })
    .join('');
  const res = answered
    ? `<div class="q-result show ${ok ? 'ok' : 'fail'}" role="status">${ok ? `✓ 答對了！+${POINTS_PER_CORRECT}分` : '✗ 正確答案是「' + safeA + '」'}</div>`
    : '';
  const tag = qSourceTagClass(aiGenerated);
  const label = qSourceLabel(aiGenerated);
  return `<section class="question-card ${answered ? 'done' : ''}" aria-labelledby="qt${i}">
    <div class="q-header"><div class="q-num" id="qn${i}">第 ${i + 1} 題 / ${QUESTIONS_PER_DAY}</div><div class="${tag}">${label}｜${diff.label}</div></div>
    <div class="q-text" id="qt${i}">${safeQ}</div>
    <div class="q-options" role="group" aria-labelledby="qn${i}">${opts}</div>${res}</section>`;
}

// day：今日進度；summary：summarizeDay(day) 的結果。
export function buildQuestionHtml(day, summary) {
  const diff = getDiff(day.steps);
  const qH = day.questions
    .map((q, i) => {
      const ans = day.answers[i];
      return questionCardHtml(q, i, diff, day.aiGenerated, ans !== undefined, ans);
    })
    .join('');
  const finishBtn = summary.allAnswered
    ? `<button class="btn-main" id="finishBtn" style="background:var(--accent);">完成！查看今日成果</button>`
    : '';
  return `
    <div class="card steps-summary">
      <div class="steps-summary-row">
        <span class="steps-summary-label">今日步數</span>
        <span class="steps-summary-value">${Number(day.steps).toLocaleString()} 步</span>
      </div>
      <div class="steps-summary-diff">${diff.label}</div>
    </div>
    ${sourceBannerHtml(day.aiGenerated)}
    ${qH}
    ${finishBtn}`;
}

// 已作答的題目由 answerQuestion 擋下（原樣回傳），這裡不再重複判斷。
export function bindQuestionEvents(onAnswer, onFinish) {
  document.querySelectorAll('.q-opt:not([disabled])').forEach((b) => {
    b.addEventListener('click', () => onAnswer(parseInt(b.dataset.i, 10), b.dataset.o));
  });
  const fb = document.getElementById('finishBtn');
  if (fb) fb.addEventListener('click', onFinish);
}
