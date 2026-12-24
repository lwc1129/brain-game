# brain-game 開發規則

給台灣長者的每日認知挑戰。前端：GitHub Pages + Vanilla JS（ES modules，無 build、無 npm 依賴）。
後端：Vercel Serverless `api/questions.js`（Gemini proxy）。

## 動手前

- 先 `git fetch`，確認工作基準是 `origin/main`。本檔若與程式不一致，以程式與測試為準，並回報。
- 改程式、commit、push、開 PR、合併都需要 Linus 明確核准。唯讀查詢不用問。
- 一律從 `main` 開分支、用 PR 合回，不直接 push `main`。

## 測試（合併前三組都要過）

- `npm test`
- `npm run test:e2e`（需先 `npm install --no-save playwright`）
- `python3 -m unittest test_generate_questions test_difficulty_eval -v`

## 不可削弱的防線（除另有註明外都有測試鎖住，改動時測試必須仍然通過）

- `api/questions.js` 的處理順序：origin → OPTIONS／HTTP 方法 → 難度白名單 → 限流 → API key 是否設定 → 快取 → Gemini。測試只鎖住「origin 最先」與「限流在快取之前」，改動其他順序時測試不會失敗。
- `GEMINI_API_KEY` 只存在 Vercel 環境變數與 GitHub Actions secret。`js/config.js` 提交時兩個值必須是空字串。
- 進入 prompt 的任何參數先過白名單。prompt 最後一行要求「只回傳 JSON」。
- AI 回應先過 `isValidQuestions`（定義在 `js/logic.js`，proxy 與前端共用）才能使用。
- AI 來源字串進 DOM 前一律 `escapeHtml()`（`js/render/helpers.js`）。
- `generate_questions.py` 的單題驗證規則必須與 `js/logic.js` 的題庫規則 `isValidBankQuestion` 一致（有一致性測試）。即時出題的 `isValidQuestions` 刻意更嚴格，不在此限。

## 寫程式的慣例

- 錯誤路徑要留結構化 log，欄位為 `level`、`ts`、`msg`、`ctx`：後端用 `logJson(level, msg, ctx)`，前端用 `js/logger.js` 的 `logError(context, error)`。不留沒有 log 的 catch。
- 新的純函式、新的 request 參數、新的 `isValid*` 都要有測試（合法、非法、邊界）。測試不發真實網路請求。
- 新增前端執行期檔案時，同步更新 `scripts/build_site.sh` 與 `sw.js` 的 `PRECACHE`。
- 調整 `api/questions.js`、`js/ai.js`、`js/storage.js`、`js/app.js` 頂端的具名常數前，先讀該常數旁的註解。

## PR

- 重構與功能／修正分開 PR。描述這次變更的文件修改跟著同一個 PR 走，不另開。
- 合併後才算完成：`Deploy to GitHub Pages` 這次執行裡的 `test`、`deploy`、`smoke` 三段都綠（`smoke` 會實際對正式站 `/api/questions` 出題）。缺任何一段就回報「未驗證」。
- 待辦放 GitHub Issue，PR 本文用 `Closes #N`。本檔不列待辦、不記狀態。

## 目前沒有的東西（不要當成已存在）

- 沒有異常偵測與自動修復。`smoke-prod.yml` 只在部署後與每天一次打正式站；其餘時間的 502 只能從 Vercel 執行紀錄得知（Hobby 方案保留約 1 小時）。
- 測試閘門只擋 GitHub Pages。Vercel 的 API 在合併後一律自動部署，不看測試結果。
- 沒有 AI 自動審查 PR 的 workflow。
- CI 不測真實 Gemini、真實手機、PWA 安裝。

## poteto-mode 批次授權與紅線（摘要，詳見 Notion Agent Operating Guide）
- 批次授權：使用者核准「特定 Spec ＋ 特定 feature/* 分支 ＋ 目標 Repo」後，該分支內的檔案讀寫、測試與本地 git commit 視為已授權，免逐動 Preflight。
- sub-agents 視為同一 Implementation Agent 的臨時子工作緒。
- 不可豁免（必須停下取得人工核准）：push／merge 到 main、修改 .env 或金鑰、動 Supabase 正式資料、Production 部署、對外發信或付費。
- grill-me／to-spec／poteto-mode 迴圈期間，暫時免「單一唯一下一步」與 SOP-32 執行卡；規格產出或完工交付驗收時恢復。

## Git 協作規範（Claude Code、Codex、Cursor 都要遵守）

這段規則適用於所有 AI 工具和頭哥本人。若和本檔其他地方的分支命名或合併規則衝突，以這段為準。完整說明見 `CONTRIBUTING.md`。

- 永遠不要直接 push 到 `main`，也不要 force push。所有改動都走「分支 + PR」。
- 從最新的 `main` 開分支，名稱格式是 `<AI名稱>/<類型>/<簡短說明>`：
  - AI 名稱：`claude`、`codex`、`cursor`；頭哥自己改的用 `linus`。
  - 類型：`feat`（新功能）、`fix`（修錯）、`refactor`（重構）、`chore`（雜務、設定、文件）。
  - 例如 `claude/feat/export-csv`、`codex/fix/safari-layout`、`linus/fix/typo`。
- 一個分支只做一件事，做完就開 PR，不要讓分支長期掛著。
- Commit 訊息格式：`<類型>: <做了什麼>`，例如 `fix: 修正 Safari 版面跑掉`。
- PR 盡量控制在 300–400 行以內，太大就拆成幾個。PR 說明照範本填「變更內容／測試方式／截圖或補充」。
- 開 PR 前先同步最新的 `main`；有衝突由開 PR 的一方解決。
- PR 由頭哥合併（Codex review 可以先看過），一律用 Squash and merge。AI 不自己合併。
- 緊急修正：分支一樣用 `<AI名稱>/fix/...`，PR 標題前加 `[HOTFIX]`，可以先合併、之後再補測試。
- 不要提交 `.env`、金鑰、`node_modules/`、`.DS_Store`。
