# brain-game：每日認知挑戰

給長者的每日腦力訓練小遊戲：輸入今日步數決定題目難度（走得多→題目簡單），
每天 3 題，答題累積分數與連續達標天數。部署於 GitHub Pages。

## 專案結構

```
index.html                  頁面骨架（不含樣式與邏輯）
manifest.webmanifest        PWA 安裝資訊（名稱、圖示）
sw.js                       Service Worker：離線快取（PRECACHE 需涵蓋所有網站檔案）
assets/                     圖示與分享預覽圖
css/styles.css              樣式（rem 單位、響應式斷點、無障礙焦點樣式）
js/
  config.js                 執行期設定（CI 注入 GA ID 與 AI proxy 網址）
  logic.js                  純函式遊戲邏輯（可在 Node 直接測試）
  day.js                    當日狀態：「一天」的形狀與開始、作答、完成、重新挑戰等轉移（純函式）
  fallback-questions.js     內建 120 題 fallback 題庫
  storage.js                localStorage 存取（含近期出題記錄、字體偏好）
  ai.js                     AI 出題（一律經由後端 proxy，前端無金鑰）
  analytics.js              GA4 事件
  logger.js                 結構化錯誤 log（logError）
  app.js                    狀態流程與畫面切換（進入點）
  render/                   各畫面的 HTML 產生與事件繫結（步數、題目、完成頁、載入中）
tests/
  *.test.mjs                單元測試（邏輯、當日狀態、proxy、AI、storage、analytics、render），
                            以及架構守門、部署閘門、Slack 失敗通知、等待 Vercel 部署的測試
  integration/              整合測試（遊戲流程 profile + proxy 序列）
  e2e/                      瀏覽器端到端 smoke test（Playwright）
  fixtures/                 畫面輸出基準、JS／Python 共用的題目驗證案例
scripts/build_site.sh       組出 GitHub Pages 要公開的 _site/（只含網站執行期檔案）
scripts/wait_vercel_deploy.sh  等指定 commit 的 Vercel 部署完成（smoke-prod.yml 使用）
api/questions.js            Vercel Serverless Function：Gemini API 代理（金鑰保管處）
vercel.json                 Vercel 設定：API 執行時間上限；非 API 路徑轉到正式網域
generate_questions.py       題庫擴充腳本（合併＋去重＋上限）
question_gate.py            每週新題的答案把關（程式驗算＋模型重解），由上一支腳本使用
seed_questions.py           一次性種題腳本（把各難度補滿到 300 題，可重現）
rebalance_questions.py      一次性重平衡腳本（跨難度去重、題型上限、補題）
eval/                       題庫 prompt 的難度評估工具（手動執行，不影響正式題庫）
test_generate_questions.py  題庫腳本單元測試
test_question_gate.py       新題答案把關的單元測試
question_fixtures.py        上面兩個測試檔共用的假題目與假模型
test_difficulty_eval.py     難度評估工具與 prompt 規格的單元測試
docs/architecture-review.md 架構盤點（2026-12，記錄當時狀態）
questions.json              動態題庫（可由 GitHub Actions 擴充，見「題庫」一節）
```

## 安全性：Gemini API key 的處理

- **前端與部署產物中沒有任何金鑰。** AI 出題經由 `api/questions.js`
  （Vercel Serverless Function）代理，金鑰存在 Vercel 環境變數，
  並以 `ALLOWED_ORIGINS` 限制來源（預設只允許正式網域 `https://gameofbrain.nocodedaddy.tw`）。
  這個來源檢查只擋其他網站從瀏覽器呼叫，不是身分驗證；成本上限靠限流、題目快取與 Google 端的用量上限。
- **Rate limiting**：proxy 對每個來源（IP）實施滑動視窗限流（預設：60 秒內最多 30 次），
  於呼叫 Gemini 前先擋，防止 API 配額被洗版。回應帶有
  `X-RateLimit-Limit`、`X-RateLimit-Remaining`、`Retry-After` 標頭。
  限流為單 Vercel 實例防護；若需跨實例全域限流，可改接 KV / Redis。
- `js/config.js` 的 `AI_PROXY_URL` 是可公開的 proxy 網址；未設定時，
  前端自動改用題庫出題，遊戲功能完整可用。GitHub repository variable
  `AI_PROXY_URL` 可在部署時覆寫它。
- 每週題庫更新（GitHub Actions）在伺服器端使用 `secrets.GEMINI_API_KEY`，不經前端。

### AI proxy 設定（一次性）

1. 到 [Google AI Studio](https://aistudio.google.com/apikey) 申請 API key
   （舊 key 若曾被舊版部署流程寫進前端，請作廢重發）。
2. 到 [vercel.com/new](https://vercel.com/new) 匯入本 repo，
   Framework Preset 選「Other」，並在 Environment Variables 加上必填與選填變數，按 Deploy：

   | 環境變數 | 必填 | 說明 |
   |---|---|---|
   | `GEMINI_API_KEY` | 必填 | Google AI Studio API key（使用 `gemini-3.5-flash-lite` 模型） |
   | `ALLOWED_ORIGINS` | 選填 | 允許的前端來源，逗號分隔；預設 `https://gameofbrain.nocodedaddy.tw`。有設定時會完全取代預設值 |
   | `RATE_LIMIT_MAX` | 選填 | 單一 IP 於視窗內最多請求數；預設 `30` |
   | `RATE_LIMIT_WINDOW_MS` | 選填 | 限流視窗長度（毫秒）；預設 `60000` |

3. 把部署後的網域（例如 `https://brain-game-xxx.vercel.app`）加上
   `/api/questions` 路徑，到 GitHub repo 的 **Settings → Secrets and variables → Actions → Variables**，
   新增 Repository variable `AI_PROXY_URL`（名稱需與 `.github/workflows/deploy.yml` 一致）。
   `js/config.js` 請保持提交時的空白預設值，不要直接編輯——
   deploy workflow 會在部署時自動注入此值；GitHub Pages 只在此變數存在時才會啟用 AI 出題。

之後每次 push，Vercel 會自動重新部署 API；GitHub Pages 照常部署遊戲本體。

## 題庫

- `questions.json` 共 1200 題（hard / medium / easy / super_easy 各 300 題），
  最初由 `seed_questions.py` 產生（參數化模板＋人工編寫內容，固定種子可重現），
  之後經 `rebalance_questions.py` 重平衡，並由每週排程加入 AI 題（2026-11-08 為最後一次）。
- 內建 fallback 題庫 120 題（各難度 30 題），questions.json 載入失敗時離線可玩。
- 題庫可由 GitHub Actions 呼叫 Gemini「擴充」：新題與舊題合併、
  以正規化後的題目文字（忽略空白、全半形與標點差異）跨難度去重，同一題只留在較難的難度；
  單一題型達到該難度上限的 35%（105 題）時不再收新題；每難度上限 300 題（超過時淘汰最舊）。
  新題入庫前要先過答案把關：純算式與星期推算由程式驗算，其餘讓模型不看答案重解，
  答案不一致、無解或有多個答案就丟棄；留下的題目再重解一次當抽查，
  錯誤率超過 2%（一批約 32～40 題，等於錯 1 題）或重解呼叫失敗，整批不入庫。
  即時 AI 出題沒有這道把關。
  **每週排程目前暫停**，只能手動執行；原因與恢復條件寫在
  `.github/workflows/update_questions.yml` 開頭（見 Issue #46）。
- 前端記錄每個難度最近 240 題（約 80 天份量），抽題時優先排除，降低重複感。
- 選項順序在出題時隨機打亂。

## 無障礙（目標客群：長者）

- 字體大小切換（標準／大／特大），偏好存於 localStorage，整體以 rem 縮放。
- 響應式版面：手機單欄、平板與桌機加寬，桌機選項雙欄。
- ARIA：landmark、表單 label、`role="group"`、作答結果與載入狀態 `role="status"`。
- 可見的鍵盤焦點樣式（`:focus-visible`）、按鈕觸控目標至少 48px。
- 尊重 `prefers-reduced-motion`。

## 開發

純靜態網站，無建置步驟。本地預覽：

```bash
python3 -m http.server 8000   # 開啟 http://localhost:8000
```

執行測試：

```bash
npm test                                         # 單元 + 整合測試
npm run test:e2e                                 # 瀏覽器 e2e（需先 npm install --no-save playwright）
python3 -m unittest test_generate_questions test_question_gate test_difficulty_eval -v   # 題庫腳本
```

CI（`.github/workflows/test.yml`）會在 PR 時跑上述三組測試，
並驗證 `questions.json` 符合前端題庫 schema；push 到 `main` 時由部署流程先呼叫同一組測試。

## 部署

- push 到 `main` 後由 `.github/workflows/deploy.yml` 先跑測試，**通過才**部署至 GitHub Pages；
  只上傳 `scripts/build_site.sh` 組出的 `_site/`，測試、eval、Python 腳本與 `api/` 不公開。
- 部署成功後，`.github/workflows/smoke-prod.yml` 會實際打正式站（Pages 首頁與 AI proxy 出題），
  失敗時通知 Slack。同一個檢查每天台灣時間 09:05 也會跑一次，也可以手動執行。
  部署後那一次會先等同一個 commit 的 Vercel 部署成功才測 API；Vercel 部署失敗或等待逾時，smoke 就失敗。
  每日與手動執行不等待，只確認線上那一版能出題。
  注意：Vercel 的 API 部署不受這個測試閘門控制，合併後仍會自動上線。
- `.github/workflows/update_questions.yml` 可手動執行來擴充題庫
  （原本的每週排程暫停中，見上方「題庫」一節）。
