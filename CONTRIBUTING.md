# 協作規範

這個 repo 用輕量版 GitHub Flow：只有一條長期分支 `main`，其他都是短命分支，改完開 PR、合併後就刪掉。

## 誰在改

- 頭哥是唯一的人類維護者，負責看 PR 和合併。
- 程式多半由 AI 工具（Claude Code、Codex、Cursor）開分支、開 PR。
- Codex 自動 review 可以先看過，最後由頭哥決定合不合。

## 分支

- `main` 永遠保持可用、可部署。不要直接 push 到 `main`，也不要 force push。
- 從最新的 `main` 開分支，名稱格式：`<AI名稱>/<類型>/<簡短說明>`
  - AI 名稱：`claude`、`codex`、`cursor`；頭哥自己改的用 `linus`
  - 類型：`feat`（新功能）、`fix`（修錯）、`refactor`（重構）、`chore`（雜務、設定、文件）
  - 簡短說明用英文小寫加連字號
- 範例：`claude/feat/export-csv`、`codex/fix/safari-layout`、`cursor/refactor/api-client`、`linus/fix/typo`
- 一個分支只做一件事，做完盡快開 PR，不要讓分支長期掛著。

## Commit 訊息

格式：`<類型>: <做了什麼>`

- `feat: 新增匯出 CSV`
- `fix: 修正 Safari 版面跑掉`
- `refactor: 拆出 API client`
- `chore: 更新套件版本`

## Pull Request

- PR 盡量控制在 300–400 行以內，太大就拆成幾個。
- 說明照範本填三段：變更內容、測試方式、截圖或補充。
- 開 PR 前先同步最新的 `main`。有衝突由開 PR 的一方解決。
- 先由 Codex review 看過（有的話），再由頭哥合併。AI 不自己合併。

## 合併

- 只用 **Squash and merge**：一個 PR 在 `main` 上只留一個 commit，歷史好讀、好退版。
- 合併後在 PR 頁面按「Delete branch」刪掉分支。repo 不開自動刪分支，以免刪到 `dev` 這類長期分支。

## 緊急修正

- 分支一樣用 `<AI名稱>/fix/<簡短說明>`。
- PR 標題前加 `[HOTFIX]`。
- 可以先合併、之後再補測試。

## 不要提交的檔案

`.env`、金鑰與 token、`node_modules/`、`.DS_Store`。這些已經列在 `.gitignore`。
