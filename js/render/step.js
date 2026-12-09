import { statRowHtml, historyRowsHtml } from './helpers.js';
import { MAX_STEPS, parseSteps } from '../logic.js';

export const PREFETCH_DEBOUNCE_MS = 400;

function stepSectionHtml() {
  return `
    <section class="card" aria-labelledby="stepTitle">
      <h2 class="stitle" id="stepTitle">👟 今天走了幾步？</h2>
      <div class="step-row">
        <label for="si" class="visually-hidden">今日步數</label>
        <input type="number" id="si" placeholder="例：4500" min="0" max="${MAX_STEPS}" inputmode="numeric" aria-describedby="stepErr db">
        <span class="step-unit" aria-hidden="true">步</span>
      </div>
      <div id="stepErr" class="form-error" role="alert"></div>
      <div id="db" class="diff-badge" style="display:none;" aria-live="polite"></div>
      <button class="btn-main" id="startBtn">開始今日挑戰</button>
    </section>`;
}

function footnoteHtml() {
  return `<div class="fnote">&lt;2000步 困難｜2000-4000 中等｜4000-6000 簡單｜&gt;6000 超簡單<br>每答對一題 +10 分，全對額外 +5 分<br>步數達3000以上計入連續達標天數</div>`;
}

export function buildStepHtml(hist) {
  const histH = hist.log.length ? statRowHtml(hist) : '';
  const logH = hist.log.length
    ? `<section class="history-card" aria-label="最近記錄"><h2 class="stitle">📅 最近記錄</h2>${historyRowsHtml(hist)}</section>`
    : '';
  return `${histH}${stepSectionHtml()}${logH}${footnoteHtml()}`;
}

// 步數不合法時的頁內提示（取代 alert：原生對話框字小，也不跟著字體縮放）。
export const STEP_ERROR_MSG = `請輸入 0 到 ${MAX_STEPS.toLocaleString()} 之間的步數`;

function showStepError(msg = STEP_ERROR_MSG) {
  const el = document.getElementById('stepErr');
  el.textContent = msg;
  el.classList.add('show');
  document.getElementById('si').focus();
}

function clearStepError() {
  const el = document.getElementById('stepErr');
  el.textContent = '';
  el.classList.remove('show');
}

export function bindStepInput(prefetch, getDiff, aiEnabled) {
  let prefetchTimer = null;
  document.getElementById('si').addEventListener('input', function () {
    clearStepError();
    const v = parseSteps(this.value);
    const db = document.getElementById('db');
    if (v !== null) {
      const d = getDiff(v);
      db.innerHTML = `難度：<strong>${d.label}</strong>　${d.msg}`;
      db.style.display = 'flex';
      if (aiEnabled()) {
        clearTimeout(prefetchTimer);
        prefetchTimer = setTimeout(() => prefetch(d.key), PREFETCH_DEBOUNCE_MS);
      }
    } else db.style.display = 'none';
  });
}

// 開始按鈕：讀取並驗證步數、顯示錯誤、等待出題期間鎖住按鈕與輸入框，都在這裡處理；
// onStart 只會收到已驗證的步數。onRerender 回傳 true 代表主程式已改畫其他畫面，不再開始。
export function bindStartButton(onStart, onRerender) {
  const btn = document.getElementById('startBtn');
  const input = document.getElementById('si');
  btn.addEventListener('click', async () => {
    if (onRerender()) return;
    const steps = parseSteps(input.value);
    if (steps === null) {
      showStepError();
      return;
    }
    // 等待期間鎖住，讓長輩知道已經按到了，也避免改步數造成難度與題目不一致。
    btn.disabled = true;
    input.disabled = true;
    try {
      await onStart(steps);
    } finally {
      // 成功時已換到題目畫面；只有仍停在步數頁時才需要解鎖。
      if (btn.isConnected) btn.disabled = false;
      if (input.isConnected) input.disabled = false;
    }
  });
}
