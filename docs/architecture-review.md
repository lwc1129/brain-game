# brain-game 架構盤點

- 盤點基準：`origin/main` @ `563374e`（2026-12-08 fetch）
- 基準狀態：`npm test` 245 個測試全過（本機實跑）。e2e 與 Python 測試本次未跑。
- 本文件描述現況與規劃。授權以各子單為準：路徑 A 的子單由 Linus 於 2026-12-09 授權 Claude Code 自行施工、CI 全綠即合併；其餘依 `CLAUDE.md` 逐單核准。

---

## 1. 現況盤點

### 1.1 規模

| 區塊 | 檔案 | 行數 |
|---|---|---|
| 前端執行期 | `js/*.js`（8 檔）＋ `js/render/*.js`（5 檔） | 約 1,445 |
| 後端 proxy | `api/questions.js` | 426 |
| 題庫腳本（Python） | `generate_questions.py` 699、`seed_questions.py` 718、`rebalance_questions.py` 146 | 1,563 |
| 難度評估 | `eval/*.py`（6 檔） | 約 1,245 |
| 測試 | `tests/**`（JS）＋ `test_*.py` | 約 4,400 |
| 資料 | `questions.json` | 13,210（資料檔，不計入程式） |

沒有任何程式檔超過 1000 行。最大的是測試檔 `tests/proxy.test.mjs`（982 行）。

### 1.2 模組結構與相依（由腳本從 import 算出）

腳本掃描所有 `.js` / `.mjs` / `.py` 的 import，結果：**檔案層級循環相依 0 個**。

```mermaid
graph TD
  subgraph 前端["前端（GitHub Pages）"]
    app[app.js<br/>進入點・狀態・流程]
    render[render/*<br/>step・question・complete・loading・helpers]
    ai[ai.js]
    storage[storage.js]
    analytics[analytics.js]
    logic[logic.js<br/>純函式]
    fallback[fallback-questions.js]
    logger[logger.js]
    config[config.js]
  end
  subgraph 後端["後端（Vercel）"]
    api[api/questions.js]
  end
  subgraph Python["題庫腳本／評估（GitHub Actions・手動）"]
    gen[generate_questions.py]
    seed[seed_questions.py]
    reb[rebalance_questions.py]
    evalm[eval/*]
  end

  app --> render
  app --> ai
  app --> storage
  app --> analytics
  app --> logic
  app --> fallback
  app --> logger
  render --> logic
  render --> logger
  ai --> logic
  ai --> storage
  ai --> config
  ai --> logger
  storage --> config
  storage --> logger
  analytics --> config
  analytics --> logger
  api -->|"跨部署單元 import"| logic
  seed --> gen
  reb --> gen
  reb --> seed
  evalm --> gen
```

模組層級 import 矩陣（不含測試；數字是 import 邊數）：

| 來源 ＼ 目標 | logic | storage | ai | analytics | render | fallback | logger | config | generate | seed |
|---|---|---|---|---|---|---|---|---|---|---|
| `js/app.js` | 1 | 1 | 1 | 1 | 4 | 1 | 1 | | | |
| `js/render/*` | 4 | | | | （內部 3） | | 1 | | | |
| `js/ai.js` | 1 | 1 | | | | | 1 | 1 | | |
| `js/storage.js` | | | | | | | 1 | 1 | | |
| `js/analytics.js` | | | | | | | 1 | 1 | | |
| `api/questions.js` | 1 | | | | | | | | | |
| `seed_questions.py` | | | | | | | | | 1 | |
| `rebalance_questions.py` | | | | | | | | | 1 | 1 |
| `eval/*` | | | | | | | | | 4 | |

被依賴最多的檔案（括號內為不含測試的數字）：

| 檔案 | 被 import 次數 |
|---|---|
| `js/logic.js` | 11（7） |
| `generate_questions.py` | 8（6） |
| `js/logger.js` | 5（5） |
| `eval/rubric.py` | 4（3） |
| `js/config.js` | 4（3） |
| `js/storage.js` | 4（2） |
| `js/render/helpers.js` | 4（3） |

觀察：

- 相依方向乾淨：`logic.js`、`logger.js`、`config.js` 是葉節點，不 import 任何專案檔案；沒有下層依賴上層。
- `app.js` 沒有任何測試直接 import 它。它的流程只靠 e2e 與 `tests/integration/game-flow.test.mjs` 以純函式「重演」來覆蓋。
- `generate_questions.py` 是一支 CLI 腳本，同時被 6 個檔案當函式庫 import。
- import 圖看不到的隱性相依：`questions.json`（`app.js` fetch、`sw.js` 預快取、Python 讀寫、CI 驗證）、`tests/fixtures/validator-cases.json`（JS 與 Python 共用）、`scripts/build_site.sh` ↔ `sw.js` 的 `PRECACHE`。

### 1.3 資料流 A：輸入步數 → 作答 → 完成 → 儲存

```mermaid
sequenceDiagram
  participant U as 使用者
  participant R as render/*
  participant A as app.js
  participant AI as ai.js
  participant L as logic.js
  participant S as storage.js（localStorage）

  Note over A: 啟動：fetchQuestionBank() 背景下載<br/>init() → loadTodayData / loadHistory → render()
  U->>R: 輸入步數（step.js bindStepInput）
  R->>AI: debounce 400ms → prefetchAiQuestions
  U->>R: 按開始（bindStartButton）
  R->>A: handleStartGame → startGame
  alt AI 啟用且拿到題目
    A->>AI: fetchAiQuestions
    A->>L: shuffleOptions
  else 其他情況
    A->>A: waitForBank（最多 3 秒）→ pickFromBank
    A->>S: loadRecentQuestionTexts / recordRecentQuestions
    A->>L: pickQuestions
  end
  A->>S: saveTodayData
  U->>R: 作答（question.js bindQuestionEvents）
  R->>A: onAnswer → _data.answers[i]
  A->>S: saveTodayData
  U->>R: 按完成
  R->>A: onFinish
  A->>L: countCorrect / computeScore / applyDailyResult
  A->>S: saveTodayData ＋ saveHistory
```

實際呼叫鏈（行號已抽查）：

1. `js/app.js:343` `fetchQuestionBank()`、`:344` `init()`（`:317-333`）。
2. `render()`（`app.js:154-165`）依 `_data.completed` / `_data.steps` 分派到三個畫面。
3. `renderStep()`（`:167-181`）→ `bindStepInput`（`render/step.js:49-65`）→ `prefetchAiQuestions`（`ai.js:64-67`）。
4. `handleStartGame()`（`app.js:183-211`）直接讀 DOM `#si`、驗證、鎖按鈕 → `startGame()`（`:213-240`）。
5. `startGame` 內：`fetchAiQuestions`（`ai.js:53-62`）或 `waitForBank`（`app.js:76-79`）＋ `pickFromBank`（`:81-86`）→ `saveTodayData`（`storage.js:68-70`）。
6. `renderQ()`（`app.js:242-280`）的 `onAnswer` / `onFinish` → `applyDailyResult`（`logic.js:131-147`）→ `saveTodayData` ＋ `saveHistory`（`storage.js:85-87`）。
7. `renderComplete()`（`app.js:282-315`）：返回主頁（`:295-301`）、重新挑戰（`:302-312`）。

狀態擁有者：

| 狀態 | 記憶體 | localStorage key（前綴 `brain-game:`） | 寫入點 |
|---|---|---|---|
| 今日日期 | `NOW` / `TODAY`（`app.js:42-43`） | — | `syncToday`（`app.js:128-140`） |
| 題庫 | `QB`（`app.js:45`） | — | `fetchQuestionBank`（`app.js:67`） |
| 當日進度 | `_data`（`app.js:46`） | `today:<日期>` | `app.js:233, 249, 275, 299, 309` |
| 歷史與連勝 | `_hist`（`app.js:47`） | `history` | `app.js:276, 310` |
| 近期出過的題 | — | `recent:<難度>` | `storage.js:102-109` |
| AI 題快取 | `_inflight`（`ai.js:12`） | `ai-cache:<日期>:<難度>:v<n>` | `ai.js:43` |
| AI 來源旗標 | `_data.aiGenerated` | `ai-flag:ai-cache:…` | `storage.js:142`、`app.js:216, 224, 144` |
| 重新挑戰版本 | — | `ai-retry:<日期>` | `app.js:306` |

### 1.4 資料流 B：AI 出題與退回題庫

```mermaid
flowchart TD
  F[ai.js fetchAiQuestions] -->|AI_PROXY_URL 為空| N[回 null]
  F -->|localStorage 有快取| C[回快取]
  F --> P[POST proxy，13 秒逾時]
  P --> H[api/questions.js handler]
  H --> O{origin 白名單} -->|否| E403[403]
  O --> M{OPTIONS / 非 POST} --> D{難度白名單} -->|否| E400[400]
  D --> RL{限流} -->|超過| E429[429]
  RL --> K{有 API key} -->|否| E503[503]
  K --> QC{當日快取滿 5 組} -->|命中| OK[200]
  QC --> G[callGemini：prompt → Gemini（12 秒，503 重試一次）→ 解析 → describeQuestionsDefect]
  G -->|失敗| E502[502]
  G --> OK
  OK --> V{前端再驗 isValidQuestions} -->|通過| W[writeAiCache → 回題目]
  V -->|否| N
  E403 & E400 & E429 & E503 & E502 --> N
  N --> B[app.js waitForBank ≤3 秒 → pickFromBank]
  B -->|questions.json 未到或無效| FB[QB_FALLBACK 內建 120 題]
```

呼叫鏈：`ai.js:22-51` → `api/questions.js:329-426`（handler）→ `:300-327`（callGemini）→ `:238-281`（requestGemini）→ `:286-298`（parseQuestionsText）→ `js/logic.js:311-330`（describeQuestionsDefect）。

### 1.5 已經統一得不錯的部分（後續方案要沿用）

| 項目 | 位置 | 鎖住它的測試 |
|---|---|---|
| proxy 與前端共用同一份 validator 與題型白名單 | `api/questions.js:15` import `js/logic.js` | `tests/proxy.test.mjs:757-758` |
| JS 與 Python 共用驗證案例 | `tests/fixtures/validator-cases.json` | `tests/logic.test.mjs:685-710`、`test_generate_questions.py:219-233` |
| 長度上限與題型白名單跨語言一致 | `js/logic.js:18,27-28` ↔ `generate_questions.py:37,42-43` | `test_generate_questions.py:208-216` |
| `escapeHtml` 只有一份 | `js/render/helpers.js:3-10` | `tests/render-helpers.test.mjs` |
| 結構化 log 欄位一致（`level`/`ts`/`msg`/`ctx`） | `js/logger.js`、`api/questions.js:231`、`generate_questions.py:405`、`sw.js:34` | — |
| 逾時串接：Gemini 12s < 前端 13s < Vercel 15s | `api/questions.js:45`、`js/ai.js:11`、`vercel.json` | `tests/proxy.test.mjs:742-753` |
| 部署內容：e2e 與 deploy 共用 `build_site.sh` | `scripts/build_site.sh` | `tests/e2e/smoke.e2e.mjs:227-245` |
| 正式網址在分享連結、`index.html`、`vercel.json` 一致 | `js/render/complete.js:8` | `tests/render-elder-ux.test.mjs:32-50` |
| eval 重用正式路徑的 prompt、模型、過濾器 | `eval/run_generation.py:24-34` | `test_difficulty_eval.py` |
| render 模組只收資料與 callback，不碰 storage / ai | `js/render/*` | import 矩陣可見 |
| localStorage 只經過 `storage.js` | `js/storage.js:5-30` | `tests/storage.test.mjs` |

### 1.6 查證狀態

- 自己查證：相依圖與矩陣（腳本）、`npm test` 結果、`app.js` / `ai.js` / `storage.js` 全文、`api/questions.js` 的 handler 與 prompt 段、上表列出行號的抽查。
- 來自子代理、未逐一核對：`render/*.js` 內部行號、`eval/*.py` 內部行號、`README.md` 逐行比對、`seed_questions.py` 去重行為。

---

## 2. 問題清單

### 2.1 判定標準的總結果

| 標準 | 結果 |
|---|---|
| 超過 1000 行的檔案 | 無。最接近的是測試檔 `tests/proxy.test.mjs`（982 行）；執行期最大 `api/questions.js`（426 行） |
| 循環相依 | 無（腳本計算，見 1.2） |
| 下層依賴上層 | 無。`logic.js`、`logger.js`、`config.js` 為葉節點；`render/*` 不 import `storage` / `ai` |
| 職責混雜 | 有：`js/app.js`（P5）、`generate_questions.py`（P6） |
| 同一套邏輯寫多份 | 有：P1、P2、P6、P7、P10 |
| 文件與程式不一致 | 有：P4、P8 |

整體判斷：這不是一個需要重新切模組的 codebase。問題集中在三處：前端當日狀態沒有單一擁有者、同一個事實（常數、規則）在多處各寫一份、幾個「宣稱被測試鎖住」的地方其實沒鎖住。

### 2.2 優先序

評分方式（`engineering:tech-debt`）：優先分數 =（影響 + 風險）×（6 − 修復成本），三項各 1–5 分。

| # | 問題 | 類型 | 影響 | 風險 | 成本 | 分數 | 備註 |
|---|---|---|---|---|---|---|---|
| P1 | `api/questions.js` 重複定義常數、繞過自己的 `logJson` | 程式碼 | 2 | 3 | 1 | 25 | |
| P2 | 跨語言常數只有一半被測試鎖住 | 測試 | 2 | 3 | 1 | 25 | |
| P3 | e2e「site-files」測試在換網域後失效 | 測試 | 2 | 3 | 1 | 25 | 屬修正，不是重構 |
| P4 | proxy 處理順序「origin 先於難度」未被測試鎖住 | 測試／文件 | 2 | 3 | 1 | 25 | 屬補測試 |
| P5 | 前端當日狀態沒有單一擁有者，`app.js` 無單元測試 | 架構 | 4 | 4 | 3 | 24 | 影響最大 |
| P6 | `eval` 複製了正式 Gemini 呼叫；`generate_questions.py` 身兼 CLI 與函式庫 | 程式碼 | 3 | 3 | 2 | 24 | 被 Issue #46 擋住 |
| P7 | 遊戲規則（題數、計分、門檻）寫死在 UI 文案 | 程式碼 | 2 | 3 | 2 | 20 | |
| P8 | 文件與程式不一致 | 文件 | 2 | 2 | 1 | 20 | 併入 Issue #40 |
| P9 | JS 與 Python 的字串長度語意不同 | 程式碼 | 1 | 2 | 1 | 15 | 需要決定語意 |
| P10 | `seed_questions.py` 有第三份單題規則 | 程式碼 | 1 | 1 | 1 | 10 | |
| P11 | `question.js` 把 `aiGenerated` 塞進難度物件 | 程式碼 | 1 | 1 | 1 | 10 | 併入 P5 或 P7 |

P5 分數不是最高，但影響與風險都是最高；高分的 P1–P4 是成本低的收斂與補洞，適合先做，也能替 P5 先建好安全網。

### 2.3 逐項說明

**P1：`api/questions.js` 重複定義常數、繞過自己的 log 函式。** `api/questions.js:15` 已經從 `js/logic.js` import 驗證器與題型白名單，但 `:19-20` 又自己定義了一份 `DIFFICULTIES`（Set）與 `QUESTIONS_PER_DAY`，和 `js/logic.js:4,7` 是兩份獨立的值，沒有測試比對。同一個檔案在 `:231-234` 定義了 `logJson`，但 handler 有 4 處自己寫 `console.*(JSON.stringify({level, ts, msg, ctx}))`（`:347-354`、`:372-379`、`:389-396`、`:407-419`），違反 `CLAUDE.md`「後端用 `logJson`」的慣例，也讓 handler 多出約 30 行雜訊。修法是直接 import `DIFFICULTIES` / `QUESTIONS_PER_DAY`、四處改呼叫 `logJson`。行為不變，log 輸出格式也不變（欄位與順序相同）。

**P2：跨語言常數只有一半被鎖住。** `test_generate_questions.py:208-216` 已用讀 `js/logic.js` 原始碼的方式鎖住長度上限與題型白名單，這是好的做法。但同樣跨語言重複的 `DIFFICULTIES`（`js/logic.js:4` ↔ `generate_questions.py:33`）與 `MIN_PER_DIFFICULTY`（`js/logic.js:8` ↔ `generate_questions.py:47`）沒有被鎖；模型名稱在 `api/questions.js:21` 與 `generate_questions.py:67` 各寫一份，兩邊測試各自斷言字面值（`tests/proxy.test.mjs:778-786`、`test_generate_questions.py:757`），彼此不比對。修法是沿用既有的「Python 測試讀 JS 原始碼」做法，把這三個值加進同一個測試。

**P3：e2e site-files 測試失效。** `tests/e2e/smoke.e2e.mjs:194` 的 regex 只認 `./` 與 `https://lwc1129.github.io/brain-game/` 開頭的引用。PR #72 把 `index.html` 的 og:image 改成 `https://gameofbrain.nocodedaddy.tw/...` 之後，這個測試仍然通過，但已經不檢查 og:image 了，測試名稱「含 og:image」與實際不符。這是測試失去保護力、而不是程式有錯，屬於修正類，要和重構分開 PR。

**P4：處理順序沒有完全被鎖住。** `CLAUDE.md:20` 說「origin → 難度白名單 → 限流 → 快取 → Gemini」都有測試鎖住。實際上限流先於 Gemini、限流先於快取有測試（`tests/proxy.test.mjs:481`、`:920`），但「origin 先於難度」沒有：所有 403 測試都帶合法難度（`makeReq` 預設 `difficulty: 'easy'`，`tests/proxy.test.mjs:49-50`），所有 400 測試都帶合法 origin。另外 `:383` 的 API key 檢查（回 503）夾在限流與快取之間，`CLAUDE.md` 沒有寫。修法是補一個「不合法 origin ＋ 不合法難度 → 403」的測試；文件措辭併入 Issue #40。

**P5：前端當日狀態沒有單一擁有者。** 這是影響最大的一項。當日進度 `_data` 是 `js/app.js:46` 的模組層級可變變數，五種狀態轉移（開始、作答、完成、返回主頁、重新挑戰）分散在 `startGame`（`:213-240`）與三個 render callback 裡（`:247-256`、`:257-278`、`:295-312`），各自直接改欄位、各自呼叫 `saveTodayData`（共 5 處）。「空白的一天」這個預設物件寫了三份：`js/storage.js:53`、`js/app.js:298`、`js/app.js:308`。`aiGenerated` 這個欄位有兩個來源：`_data` 本身與 localStorage 的 `ai-flag:*`，靠 `syncAiGeneratedFlag`（`:142-145`）事後補齊。`handleStartGame`（`:191-202`）直接讀寫 `render/step.js` 產生的 DOM 元素（`#si`、`#startBtn`），讓 render 與 app 的邊界不清。

後果是：`app.js` 沒有任何測試能直接 import（它在載入時就執行 `init()`，`:343-345`），所以整合測試只能自己重演流程，例如 `tests/integration/game-flow.test.mjs:139` 手寫一份「與 app.js onBack 對齊」的重置物件。哪天 `app.js` 的行為變了，這個測試不會跟著失敗。Issue #33（返回主頁重複計分）就是發生在這一段。

可能的「code judo」：把五種轉移收成一個純函式的當日狀態模組（輸入目前狀態與事件，輸出新狀態），由它擁有空白狀態的定義與 `aiGenerated` 規則；`app.js` 只剩「呼叫轉移 → 存檔 → 重繪」一條路徑。這樣整合測試就能直接測真正的轉移，而不是測副本。具體形狀在第三階段比較。

**P6：Gemini 呼叫被複製一份；題庫腳本身兼 CLI 與函式庫。** `eval/run_generation.py:79-96` 的 `call_gemini_once` 與 `generate_questions.py:641-664` 的 `call_gemini` 除了 prompt 來源以外逐行相同，`eval/README.md:14` 宣稱「same model / call settings」，但這是靠複製維持的，沒有測試。`generate_questions.py` 同時是每週 workflow 的 CLI（`main`，`:667-695`）和被 `seed`、`rebalance`、`eval` 共 6 個檔案 import 的函式庫，裡面包了 prompt、解析、驗證、合併、SDK 呼叫、寫檔六種職責；CLI 錯誤路徑用 `print(..., file=sys.stderr)`（`:670, 680, 688`）而不是同檔的 `log_structured`。修法是讓 `call_gemini` 接受 prompt 參數、eval 直接呼叫它，並把 CLI 錯誤改走 `log_structured`。**Issue #46 正在改 `generate_questions.py` 的 prompt 段**，這一項必須等它。

**P7：遊戲規則寫死在 UI 文案。** 規則的擁有者是 `js/logic.js`（`getDiff` 門檻 `:48-53`、`STREAK_STEP_GOAL` `:11`、`computeScore` `:105-107`、`QUESTIONS_PER_DAY` `:7`），但 UI 文案各自寫死同樣的數字：`render/step.js:22` 的說明文字寫了全部門檻與計分；`render/question.js:25` 寫死「/ 3」、`:20` 寫死「+10分」；`js/storage.js:59,137` 寫死 `=== 3`。同一個檔案 `render/question.js:38` 卻有正確使用 `QUESTIONS_PER_DAY`。改門檻或計分時，文案不會跟著變。修法是文案從 `logic.js` 的常數組出來，並由 `logic.js` 輸出難度門檻表，讓 `getDiff` 與說明文字讀同一份。

**P8：文件與程式不一致。** 已核對的過時處：`generate_questions.py:13` 仍說 schema「與 index.html 內 QB 物件一致」（QB 已不在 `index.html`）；`js/logic.js:30` 說 `MAX_STEPS`「與 index.html #si 對齊」（`#si` 在 `render/step.js:12`）；`CLAUDE.md:20` 見 P4；`CLAUDE.md:25` 說單題驗證「必須與 logic.js 一致」，實際只有題庫規則一致，即時出題規則刻意更嚴格（`js/logic.js:311-330`）。子代理另外回報 `README.md` 專案結構漏列 `sw.js`、`vercel.json`、`eval/`、`rebalance_questions.py` 等（未逐行核對）。這些全部屬於 Issue #40 的範圍，不另開單。

**P9：字串長度語意不同。** `js/logic.js:186-188` 用 `v.length`（UTF-16 code unit），`generate_questions.py` 的 `describe_question_defect` 用 `len()`（code point）。含 emoji 等補充平面字元的題目在接近 200 / 80 字上限時兩邊判斷會不同。目前題庫 1200 題裡含補充平面字元的是 0 題（腳本實測），所以實際風險低；但共用案例 `validator-cases.json` 沒有這種案例，一旦加進去就會有一邊失敗，必須先決定以哪一邊為準。

**P10：第三份單題規則。** `seed_questions.py:671-678` 的 `check_question_shape` 用 assert 寫了一份簡化的結構規則，`main` 在每題跑完它之後，接著又對整份題庫跑完整的 `validate_questions`（`:709`），所以它是多餘的。`rebalance_questions.py:132-135` 也同樣疊用兩者。可以刪掉，改為只靠 `validate_questions`。另外 `seed_questions.py:10` 說去重「與 generate 一致」，但 `main` 的 `seen` 是每個難度各自重置（`:693`），沒有跨難度去重；它是一次性腳本，只修註解即可。

**P11：難度物件被塞進不相干的欄位。** `render/question.js:34` 用 `{ ...diff, aiGenerated: data.aiGenerated }` 把出題來源塞進難度物件，`:22-23` 再從 `diff.aiGenerated` 讀出來。這是臨時拼湊的物件形狀，讀者會以為出題來源是難度的一部分。在 P5 或 P7 改到這個檔案時順手修正。

### 2.4 不列為問題的項目

- 檔案大小：沒有檔案超過 1000 行，不需要拆檔。`tests/proxy.test.mjs`（982 行）接近門檻，建議在守門測試裡列入觀察。
- 三份難度描述（`api/questions.js:168-173`、`generate_questions.py:110-134`、`eval/rubric.py:21-45`）：用途不同（即時、週題庫、評分），且屬於 Issue #46 的校準範圍，這次不動。
- `eval/prompts_old.py` 與 `generate_questions.py` 逐字重複：這是刻意凍結的舊版快照（檔案開頭有說明），不是問題。
- 只有測試在用的 export：屬於可測性設計，保留。完全沒人用的 export 只有 3 個（`storage.js:122` 的 `getAiRetryVersion`、`render/complete.js:5`、`render/step.js:4`），屬於細節，不開單。

### 2.5 查證狀態

- 自己查證：P1、P3、P4、P5、P6（兩段程式並排比對）、P7、P9（含題庫實測）、P10、P11 的行號與內容；P2 的測試位置。
- 來自子代理、未逐一核對：P8 中 `README.md` 的逐行比對。

---

## 3. 重構方向

### 3.1 要解的問題

主軸是 P5：當日狀態沒有單一擁有者。P1–P4、P6、P7 不論選哪個方案都要做，排在 3.4。

選擇標準（依序）：

1. 每份狀態只有一個擁有者。
2. 每件事只有一種做法。
3. 呼叫端需要知道的最少。

並沿用 1.5 已經統一好的 seam：`logic.js` 是可在 Node 測試的純函式層；`render/*` 只收資料與 callback；localStorage 只經過 `storage.js`。

### 3.2 三個方案

**方案 A：只收斂、不改結構。**
做 P1–P4、P7；`app.js` 只把「空白的一天」抽成一個函式（例如 `emptyDay()`），三處預設物件與整合測試都改用它。五種狀態轉移仍留在 `app.js` 的 callback 裡。

- 優點：改動最小，大約一兩個小 PR，幾乎零風險。
- 缺點：P5 的根本問題還在。轉移邏輯仍然只能靠 e2e 測，整合測試仍然在重演副本，只是副本少了一份。

**方案 B：當日狀態改由純函式模組擁有（推薦）。**
新增一個當日狀態模組，和 `logic.js` 同層、同樣是純函式。它擁有「一天」這份資料的形狀與全部轉移：

| 轉移 | 輸入 | 輸出 |
|---|---|---|
| 空白的一天 | — | 一天 |
| 開始 | 一天、步數、題目、出題來源 | 一天 |
| 作答 | 一天、題號、選項 | 一天（已作答的題號不可改） |
| 完成 | 一天、歷史、日期 | 一天、歷史、本次結果（答對數、得分） |
| 返回主頁 | — | 空白的一天（歷史不動） |
| 重新挑戰 | 一天、歷史、日期 | 空白的一天、撤銷後的歷史 |

`app.js` 保留所有副作用（fetch、storage、analytics、DOM、計時器），每個 callback 只剩「呼叫轉移 → 存檔 → 送 analytics → 重繪」同一條路徑。`applyDailyResult` / `revertDailyResult` 不搬家，由「完成」與「重新挑戰」呼叫。整合測試改為直接呼叫這個模組，刪掉手寫的副本。`render/question.js` 的 P11 一併修掉：出題來源從「一天」讀，不再塞進難度物件。

- 優點：P5 的四個症狀（五處分散轉移、三份預設值、整合測試重演副本、render 物件拼湊）同時消失；概念數只增加一個模組；完全沿用既有「純函式在 Node 測、app.js 做編排」的分層。
- 缺點：要動 `app.js` 的每個 callback，是本次最大的單一改動；新增執行期檔案要同步 `sw.js` 的 `PRECACHE`（`build_site.sh` 整包複製 `js/`，不用改）。換日、等題庫、AI 退回題庫這些編排邏輯仍留在 `app.js`，仍只靠 e2e 覆蓋。

**方案 C：遊戲控制器物件。**
把 `_data`、`_hist`、`QB`、`TODAY`、`_starting` 全部收進一個以參數注入依賴（storage、ai、題庫、時鐘、analytics）建立的控制器物件，對外提供開始、作答、完成、返回、重新挑戰、換日等方法，回傳畫面要用的資料。`app.js` 只剩開機與 DOM 綁定。

- 優點：連編排邏輯（換日、AI 逾時退回題庫、等題庫、重複按開始）都能在 Node 用假依賴測試，覆蓋面最大。
- 缺點：引入依賴注入這一層，對一個沒有 build、沒有框架的 345 行檔案來說是新的概念；改動面最大，`app.js` 幾乎重寫；呼叫端要知道控制器的生命週期與注入方式，違反「呼叫端知道的最少」。

### 3.3 比較與推薦

| 標準 | A | B | C |
|---|---|---|---|
| 每份狀態一個擁有者 | ✗ `_data` 仍由各 callback 直接改 | ✓ 「一天」的形狀與轉移只在一處 | ✓ 全部狀態在控制器 |
| 每件事一種做法 | △ 預設值統一，轉移仍分散 | ✓ | ✓ |
| 呼叫端需要知道的最少 | ✓ 不變 | ✓ 純函式，無生命週期 | ✗ 要知道注入與生命週期 |
| 新增概念 | 0 | 1 個模組 | 1 個模組 ＋ 依賴注入 |
| 可測性 | 不變 | 轉移可單元測試 | 轉移與編排都可測 |
| 改動與風險 | 小 | 中 | 大 |
| 沿用既有 seam | ✓ | ✓ 與 `logic.js` 同模式 | △ 新模式 |

**推薦 B。** 它用一個和 `logic.js` 同模式的純函式模組解掉 P5 的全部症狀，不引入新模式。C 多出來的價值（編排邏輯可測）目前已由 e2e 覆蓋，而它的代價是新的依賴注入概念與幾乎重寫 `app.js`；如果之後編排邏輯再出 bug，可以在 B 的基礎上再往 C 走，B 不會擋路。A 太保守，等於承認 Issue #33 那類問題會再發生。

### 3.4 不論方案都要做的項目

| 項目 | 內容 | 相依 |
|---|---|---|
| P1 | `api/questions.js` 改 import 共用常數、四處改用 `logJson` | 無 |
| P2 | 跨語言常數測試補上難度清單、最少題數、模型名稱 | 無 |
| P3 | e2e site-files 測試改認正式網域（修正類） | 無 |
| P4 | 補「不合法 origin ＋ 不合法難度 → 403」測試 | 無 |
| P7 | UI 文案改從 `logic.js` 常數組出；`logic.js` 輸出難度門檻表 | 與 B 會碰同一批 render 檔，要排順序 |
| P6 + P10 | eval 改呼叫正式 `call_gemini`；CLI 錯誤改走 `log_structured`；刪 `check_question_shape` | 被 Issue #46 擋住 |
| P9 | Python 長度改以 UTF-16 計算，共用案例加 emoji 案例 | 已決定以 JS 為準；會碰 `generate_questions.py`，被 Issue #46 擋住 |
| P8 | 文件不一致 | 併入 Issue #40 |

### 3.5 待決定的刻意行為變更

**`ai-flag` 這份第二來源要不要刪。** 出題來源目前存在兩處：「一天」的 `aiGenerated` 欄位，和 localStorage 的 `ai-flag:*`；`app.js:142-145` 在載入與換日時用後者補前者。git 紀錄顯示這是 2026-06（`65fc1a1`）為當時沒有可靠保存 `aiGenerated` 的舊資料加的。推論（未實測）：現行程式在開始出題時一定會把 `aiGenerated` 寫進「一天」並存檔，舊格式的每日資料也早已被 7 天清理刪除，所以補旗標在單一分頁下不再改變任何結果；只有多分頁同時操作這類邊角情況可能不同。刪掉它可以讓出題來源只有一個擁有者。這是刻意的行為變更，要由你決定。

---

## 4. 模組邊界

本章用 `codebase-design` 的詞彙：**模組**（有介面與實作的任何東西）、**介面**（呼叫端必須知道的全部，含不變條件與錯誤模式）、**接縫**（介面所在的位置）、**深度**（每學一單位介面能用到多少行為）。

已定案的前提：採方案 B；新模組獨立成檔；P7 排在 B 之後；刪除 `ai-flag` 排在 B 的最後。

### 4.1 新模組：當日狀態（`js/day.js`）

**依賴類別：** 純計算、無 I/O（`codebase-design` 的第 1 類）。只 import `js/logic.js`。不碰 DOM、localStorage、網路、亂數、時鐘。測試直接呼叫介面，不需要任何替身。

**資料形狀：「一天」**

| 欄位 | 型別 | 不變條件 |
|---|---|---|
| `steps` | 整數或 `null` | `null` 代表還沒開始；否則 0 ≤ steps ≤ `MAX_STEPS` |
| `questions` | 題目陣列或 `null` | 與 `steps` 同時為 `null` 或同時有值；有值時長度恰為 `QUESTIONS_PER_DAY` |
| `answers` | 字串陣列（可有空位） | 長度不超過題數；已作答的題號不可再改 |
| `completed` | 布林 | 為真時每一題都已作答 |
| `aiGenerated` | 布林 | 出題來源的唯一擁有者（刪除 `ai-flag` 之後） |

**介面（7 個函式）**

| 函式 | 輸入 → 輸出 | 行為與錯誤模式 |
|---|---|---|
| `emptyDay()` | → 一天 | 唯一的「空白的一天」定義。取代 `storage.js:53`、`app.js:298`、`app.js:308` 三份。「返回主頁」直接用它，不另設函式。 |
| `normalizeDay(raw)` | 任意值 → 一天或 `null` | 從 localStorage 讀出的值是否為合法的一天；合法就補齊缺欄位回傳，不合法回 `null`（由呼叫端記 log）。取代 `storage.js:56-60` 的形狀判斷與寫死的 `=== 3`。 |
| `startDay(day, { steps, questions, aiGenerated })` | → 一天 | 放入步數與題目、清空作答。不洗牌（亂數留在 `app.js`）。 |
| `answerQuestion(day, index, option)` | → 一天 | 該題已作答或當天已完成時原樣回傳同一個物件（不是錯誤）。取代 `render/question.js:60` 的防呆。 |
| `summarizeDay(day)` | → `{ answeredCount, allAnswered, correct, score, marks }` | 唯一的「這一天成績如何」來源。`marks` 是每題對錯的布林陣列。取代 `app.js:259-260, 283-288` 與 `render/question.js:37-39` 的重算。 |
| `finishDay(day, hist, { today, yesterday })` | → `{ day, hist, result }` | 全部作答完才生效：標記完成、呼叫 `applyDailyResult`；`result` 是 `summarizeDay` 的結果。未全部作答時原樣回傳、`result` 為 `null`。 |
| `retryDay(day, hist, { today })` | → `{ day, hist }` | 用當天自己的成績呼叫 `revertDailyResult`，回傳空白的一天。不再需要呼叫端把分數傳進來（現在由 `app.js:305` 從閉包帶入）。 |

**刻意不放進介面的：**

- 歷史狀態機（`applyDailyResult` / `revertDailyResult`）：留在 `js/logic.js`，被 7 個地方依賴，搬家沒有好處。`day.js` 只呼叫它。
- 返回主頁：就是 `emptyDay()`，獨立成函式會變成只轉手的淺模組（刪除測試：刪掉它，複雜度不會出現在任何呼叫端）。
- 重新挑戰時的副作用（換 AI 快取版本、清 in-flight 請求、送 analytics）：這些是 I/O，留在 `app.js`。

**深度檢查：** 7 個函式擋住目前散在 `app.js`、`storage.js`、`render/question.js`、整合測試四處的狀態規則（預設值、形狀驗證、作答防呆、計分與對錯、完成與撤銷的配對）。刪除測試：刪掉 `day.js`，這些規則會回到至少三個呼叫端。

### 4.2 接縫

```mermaid
graph LR
  subgraph 純函式層
    logic[logic.js<br/>規則・歷史・驗證]
    day[day.js<br/>一天的形狀與轉移]
  end
  app[app.js<br/>唯一的可變狀態與副作用]
  storage[storage.js]
  render[render/*]
  day --> logic
  app -->|"轉移"| day
  app --> storage
  storage -->|"normalizeDay"| day
  app -->|"一天＋摘要"| render
  render -->|"使用者意圖（callback）"| app
```

**接縫 1：`app.js` ↔ `day.js`。** `app.js` 仍是唯一持有可變狀態的模組（`_data`、`_hist`、`QB`、`TODAY`、`_starting`），但所有對「一天」與歷史的修改都改成「呼叫轉移 → 交給同一個 `commit`」。`commit` 是 `app.js` 內部唯一一條「指派 → 存檔 → 重繪」路徑，取代目前 5 處 `saveTodayData` 與 2 處 `saveHistory`。analytics 事件維持在原本的位置與時機送出（行為不變）。

**接縫 2：`storage.js` ↔ `day.js`（沿用既有接縫）。** `loadTodayData(today)` 的介面不變（仍回傳一天、不合法時記 log 並回空白的一天），只是實作改呼叫 `normalizeDay` 與 `emptyDay`。`app.js` 與 `tests/storage.test.mjs` 不受影響。

**接縫 3：`render/*` ↔ `app.js`（沿用既有接縫，收窄）。** 維持「render 只收資料與 callback」的現行做法，收窄兩處：

- `render/question.js` 改收「一天」與 `summarizeDay` 的結果，出題來源從 `day.aiGenerated` 讀，不再把它塞進難度物件（P11）。
- `render/step.js` 的開始按鈕改為回報「使用者想用這個步數開始」：讀輸入、驗證、顯示錯誤、在等待期間鎖住與解鎖按鈕，都在 `step.js` 內完成；`app.js` 收到的是已驗證的步數。這樣 `app.js` 不再碰 `#si`、`#startBtn`（`app.js:191-202, 208-209`）。輸入驗證目前在 `step.js:55` 與 `app.js:192` 各寫一次，改為 `logic.js` 新增的 `parseSteps(raw)`（回傳整數或 `null`），兩處共用。

**接縫 4：`day.js` ↔ 測試。** 介面就是測試面。`tests/integration/game-flow.test.mjs` 改為呼叫 `day.js` 的轉移，刪掉手寫的副本（`:139` 一帶）；`logic.test.mjs` 中只為了覆蓋 `countCorrect` / `computeScore` 而存在的測試，在 `summarizeDay` 有測試後若變成重複就刪掉（取代，不疊加）。

**不新增的接縫：** 不為 storage、ai、analytics 做注入用的介面。它們目前各只有一個實作（`codebase-design`：「一個轉接器只是假設中的接縫」），這也是方案 C 被否決的原因。

### 4.3 P1、P7 之後各模組的對外公開內容

| 模組 | 新增 | 移除或改變 |
|---|---|---|
| `js/logic.js` | `parseSteps(raw)`；難度門檻表（每個難度的步數上限、標籤、訊息），`getDiff` 改讀這張表；`POINTS_PER_CORRECT`（10）、`PERFECT_BONUS`（5），`computeScore` 改用它們 | `getDiff` 的回傳形狀不變 |
| `js/day.js`（新） | 4.1 的 7 個函式 | — |
| `js/storage.js` | — | `loadTodayData` 介面不變、實作委派給 `day.js`；刪除 `ai-flag` 時移除 `isAiGeneratedForDiff`，`writeAiCache` 不再寫旗標；不再 export `getAiRetryVersion`（目前沒人用） |
| `js/app.js` | — | 刪除 `syncAiGeneratedFlag`（`ai-flag` 那張單）；callback 改走 `commit` |
| `js/render/step.js` | 開始按鈕回報已驗證的步數；說明文字從門檻表與計分常數組出 | `bindStartButton` 簽章改變；`showStepError` 改為模組內部 |
| `js/render/question.js` | 「第 N 題 / 總題數」「+N 分」從常數組出 | 改收一天與摘要；不再讀 `diff.aiGenerated` |
| `js/render/complete.js` | 對錯圓點從 `summarizeDay().marks` 組出 | 改收一天與摘要 |
| `api/questions.js` | — | 刪除本地的 `DIFFICULTIES`、`QUESTIONS_PER_DAY`，改 import；handler 四處 log 改用 `logJson` |
| `sw.js` | `PRECACHE` 加入 `./js/day.js` | — |

說明文字的門檻顯示（「2000-4000 中等」等）必須和現在逐字相同，由對拍基準鎖住（見 4.4）。

### 4.4 安全網與守門測試

**動手前先錄的對拍基準：**

| 基準 | 錄什麼 | 保護哪些 PR |
|---|---|---|
| 狀態流程基準 | 用 e2e（Playwright）跑一遍「開始 → 答 3 題 → 完成 → 返回主頁 → 重玩完成 → 重新挑戰」，每一步之後記下 localStorage 的 `today:<日期>` 與 `history` 內容 | `day.js` 的所有 PR |
| 畫面文字基準 | 把現行 `buildStepHtml`、`buildQuestionHtml`、`buildCompleteHtml`、`buildShareText` 在固定輸入下的輸出存成快照 | P7、接縫 3 |
| proxy log 基準 | 現有 `tests/proxy.test.mjs` 已斷言 log 的欄位，P1 前確認四處被改的 log 都有被斷言到，缺的先補 | P1 |

**守門測試（擋住回退）：** 一個掃描原始碼的測試，允許清單從現況開始，每個 PR 調降，最後到零。

| 規則 | 現況 | 目標 |
|---|---|---|
| `js/logic.js`、`js/day.js` 不 import 任何非純函式模組，不出現 `document`、`localStorage`、`fetch` | 0 | 0（鎖住） |
| `js/render/*` 不 import `storage.js`、`ai.js`、`analytics.js` | 0 | 0（鎖住） |
| `api/` 只 import `js/logic.js` | 0 | 0（鎖住） |
| `js/app.js` 中 `saveTodayData(` 的呼叫數 | 5 | 1（只在 `commit` 內） |
| `js/app.js` 中直接 `document.getElementById('si'` / `'startBtn'` 的次數 | 3 | 0 |
| `api/questions.js` 中 `logJson` 以外直接呼叫 `console.log/warn/error` 的次數 | 4 | 0 |
| 執行期與測試檔行數 | 全部 < 1000（最大 982） | 全部 < 1000（鎖住） |

---

## 5. PR 拆分計畫

### 5.1 原則

- 重構與修正／補測試分開 PR（`CLAUDE.md`「PR」一節）。每個 PR 只做一件事，可單獨合併、單獨 revert。
- 先建安全網（對拍基準、守門測試），再動程式。
- 共用模組先由一個呼叫端採用驗證，再遷移其他呼叫端；先遷呼叫端、再刪舊介面，不留相容層。
- 風險最高、最大的檔案（`js/app.js`）排在同類遷移的最後。
- 會碰 `generate_questions.py` 的項目一律被 Issue #46 擋住。
- 執行路徑依全域派工規範：**A** = Claude Code 自己做；**C** = 開 issue 由阿福派工（建議執行者 Cursor 或 Codex）。R4 在主線關鍵路徑上（擋住 R6、R7、R8），開單時改為 A。

### 5.2 PR 清單

| PR | 類型 | 內容 | 主要檔案 | 被誰擋 | 路徑 |
|---|---|---|---|---|---|
| R0 | docs | 本盤點文件 | `docs/architecture-review.md` | — | A |
| R1 | fix(test) | e2e site-files 改認正式網域（P3） | `tests/e2e/smoke.e2e.mjs` | — | C |
| R2 | test | proxy「origin 先於難度」測試；補齊 handler 四處 log 的斷言（P4、P1 安全網） | `tests/proxy.test.mjs` | — | C |
| R3 | test | 跨語言常數測試加難度清單、最少題數、模型名稱（P2） | `test_generate_questions.py` | — | C |
| R4 | test | 守門測試，允許清單取現況（4.4） | 新檔 `tests/architecture-guard.test.mjs` | — | A |
| R5 | test | 對拍基準：e2e 狀態流程基準＋畫面文字快照（4.4） | 新檔 `tests/e2e/day-flow.e2e.mjs`、`tests/render-snapshot.test.mjs`、`tests/fixtures/render-snapshots.json` | — | A |
| R6 | refactor | `api/questions.js` 改 import 共用常數、四處 log 改 `logJson`；守門 4→0（P1） | `api/questions.js`、守門允許清單 | R2、R4 | C |
| R7 | refactor | 新增 `js/day.js` 與單元測試；第一個呼叫端 `storage.loadTodayData`；`sw.js` PRECACHE；README 結構 | `js/day.js`、`tests/day.test.mjs`、`js/storage.js`、`sw.js`、`README.md` | R4、R5 | A |
| R8 | refactor | 開始按鈕接縫：`logic.parseSteps`、`step.js` 自管輸入與鎖定；守門 3→0 | `js/logic.js`、`js/render/step.js`、`js/app.js`（僅 `handleStartGame`）、守門允許清單 | R4、R5 | A |
| R9 | refactor | 整合測試改呼叫 `day.js`，刪手寫副本 | `tests/integration/game-flow.test.mjs`、`tests/logic.test.mjs`（刪重複） | R7 | C |
| R10 | refactor | `app.js` 全部轉移改走 `day.js` 與 `commit`；`question.js`、`complete.js` 改收一天與摘要（P5、P11）；守門 5→1 | `js/app.js`、`js/render/question.js`、`js/render/complete.js`、守門允許清單 | R7、R8 | A |
| R11 | refactor（**行為變更**） | 刪除 `ai-flag`（3.5） | `js/app.js`、`js/storage.js`、`tests/storage.test.mjs`、`tests/ai.test.mjs` | R10 | A |
| R12 | refactor | 遊戲規則文案改從 `logic.js` 常數組出；門檻表（P7） | `js/logic.js`、`js/render/step.js`、`js/render/question.js`、`js/storage.js:137` | R5、R8、R10 | C |
| R13 | refactor | eval 改呼叫正式 `call_gemini`；CLI 錯誤改 `log_structured`；刪 `check_question_shape`（P6、P10） | `generate_questions.py`、`eval/run_generation.py`、`seed_questions.py`、`rebalance_questions.py` | Issue #46 | C |
| R14 | refactor（**行為變更**） | Python 長度改以 UTF-16 計；共用案例加 emoji 案例（P9） | `generate_questions.py`、`tests/fixtures/validator-cases.json` | Issue #46、R13 | C |
| — | docs | P8 文件不一致 | — | — | 留言補到 Issue #40 |

### 5.3 平行與相依

```mermaid
graph LR
  R1
  R3
  R2 --> R6
  R4 --> R6
  R4 --> R7
  R5 --> R7
  R4 --> R8
  R5 --> R8
  R7 --> R9
  R7 --> R10
  R8 --> R10
  R10 --> R11
  R10 --> R12
  R8 --> R12
  R5 --> R12
  I46[Issue #46] --> R13 --> R14
```

| 波次 | 可同時進行 | 檔案是否重疊 |
|---|---|---|
| 1 | R0、R1、R2、R3、R4、R5 | 互不重疊（R4、R5 只新增檔案） |
| 2 | R6、R7、R8 | 程式檔互不重疊；R6 與 R8 都會調降守門允許清單的不同行，後合併的要 rebase |
| 3 | R9、R10 | 互不重疊 |
| 4 | R11、R12 | 都會碰 `js/storage.js`（不同函式）；建議 R11 先合 |
| 擋住 | R13 → R14 | 等 Issue #46 |

回退順序：依相依反向。R10 合併後不能單獨 revert R7（`app.js` 會失去 `day.js`），要先 revert R10。其他 PR 都可以單獨 revert。

### 5.4 波及範圍（blast radius）

**R7 能安全的唯一關鍵事實：** `normalizeDay` 必須接受現行 `loadTodayData` 接受的每一種舊資料，並且行為一致。這些資料存在長者手機的 localStorage 裡，grep 看不到。已實跑確認（證明等級 4，腳本見 5.5）：現行實作會**保留未知欄位**（`{ ...def, ...saved }`），並把缺少的 `answers` 補成空陣列。`normalizeDay` 的介面必須明寫這兩點，`tests/storage.test.mjs` 既有的 6 個 `loadTodayData` 測試必須原封不動通過。

**R11 的關鍵事實（刪除 `ai-flag`）：** 第三章推論「單一分頁下刪除不改變結果」需要修正。實跑發現（證明等級 4）：當 AI 快取被截斷或損壞、重抓又失敗時，`fetchAiQuestions` 回 `null`，`app.js` 改用題庫出題並記 `aiGenerated = false`；但 `ai-flag` 仍為真，重新載入後 `syncAiGeneratedFlag`（`app.js:142-145`）會把題庫題**標成 AI 出題**。所以 `ai-flag` 不只是多餘的第二來源，它在這個情況下會產生錯誤標示；刪除它會修正這個邊角錯誤。R11 仍是刻意的行為變更，issue 要逐條寫明。

**其他風險：**

| 風險 | 位置 | 機率 × 代價 | 怎麼檢查 |
|---|---|---|---|
| 新檔 `js/day.js` 漏列 `sw.js` PRECACHE，離線時白畫面 | `sw.js:7-31` | 低 × 高 | e2e `pwa-precache`（`tests/e2e/smoke.e2e.mjs:227-245`）會走遍 `js/` 目錄，漏列就失敗（證明等級 2） |
| 升級瞬間新 `app.js` 已快取、`day.js` 抓取失敗後離線，模組載入失敗 | `sw.js:85-95` | 極低 × 高 | 快取未命中時會繼續等網路（`:91-93`），只有「新 app.js 已存、day.js 從未成功抓到、隨後離線」才會發生；任何新增模組都有同樣風險，不是本計畫特有 |
| R6 合併後 Vercel 不經測試閘門直接部署 API | `CLAUDE.md`「目前沒有的東西」 | 中 × 中 | 合併前三組測試必須本機全綠；合併後看 `smoke` 是否綠 |
| R6 難度檢查由 `Set.has` 改陣列 `includes`，語意不同 | `api/questions.js:19, 361` | 已排除 | 實跑 14 種輸入（含 `'constructor'`、`'__proto__'`、陣列、`null`）結果全部一致（證明等級 4） |
| R8 改變按鈕鎖定時機，造成重複出題 | `js/app.js:183-211` | 低 × 中 | e2e `double-start`（`smoke.e2e.mjs:265`）已鎖住 |
| R10 改變 analytics 事件順序或內容 | `js/app.js:234, 250, 261, 304, 313` | 低 × 低 | R5 基準不含 GA；R10 的 issue 要求事件名稱與參數逐一比對，不改時機 |
| R12 說明文字與現在不逐字相同 | `js/render/step.js:22` | 中 × 低 | R5 畫面文字快照 |
| R3 與 Issue #46 同改 `test_generate_questions.py` | — | 中 × 低 | 不同測試類別，衝突時 rebase 即可；不設為被擋 |

**已排除：**

- `build_site.sh` 不用改：`js/` 整個目錄複製（`scripts/build_site.sh:11`）。
- `tests/storage.test.mjs` 對 `ai-flag:*` 鍵的清理測試（`:102, :113`）在 R11 後仍有效：`pruneOldDailyKeys` 用日期 regex 清所有每日鍵，使用者手機上殘留的舊旗標會在 7 天內被清掉。
- `api/questions.js` 只 import `js/logic.js`；R7、R10 新增的 `day.js` 不會被 proxy 載入，Vercel 部署不受影響。

### 5.5 證明腳本

腳本只 import repo 內的真實模組並以記憶體替身取代 localStorage 與 fetch，不修改 repo。結果：

```
F1 loadTodayData 保留未知欄位: true | answers 補成 []
F2 fetchAiQuestions 回傳: null → app.js 會改用題庫、aiGenerated=false
F2 isAiGeneratedForDiff 仍為: true → 重新載入後 syncAiGeneratedFlag 會把題庫題標成 AI
F3 Set.has 與 includes 全部一致: true
```

F1 會寫進 R7 的單元測試，F2 會寫進 R11 的單元測試，作為合併前的檢查。

---

## 6. Spec 與 issue

spec 已作為母單 Issue #75 的內文開立，子單為 Issue #76 到 Issue #90（代號 R0 到 R14 依序對應），相依關係以 GitHub 原生 blocked-by 設定。

| 代號 | Issue | 代號 | Issue | 代號 | Issue |
|---|---|---|---|---|---|
| R0 | Issue #76 | R5 | Issue #81 | R10 | Issue #86 |
| R1 | Issue #77 | R6 | Issue #82 | R11 | Issue #87 |
| R2 | Issue #78 | R7 | Issue #83 | R12 | Issue #88 |
| R3 | Issue #79 | R8 | Issue #84 | R13 | Issue #89 |
| R4 | Issue #80 | R9 | Issue #85 | R14 | Issue #90 |

既有 issue 的調整：Issue #73 設為被 Issue #78、Issue #82 擋住；Issue #40 設為被 Issue #83 擋住，並留言說明範圍調整。
