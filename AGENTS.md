# AGENTS.md

規則見 `CLAUDE.md`。結構與設定見 `README.md`。

## Cursor Cloud 補充

- 本地預覽：`python3 -m http.server 8000`，開 `http://localhost:8000/`。`js/config.js` 的 `AI_PROXY_URL` 為空時自動用題庫，不需要 `GEMINI_API_KEY`。
- 基底映像沒有 `python` 指令，一律用 `python3`。
- 沒有 linter；語法檢查用 `node --check <file>`。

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
