#!/usr/bin/env bash
# 等指定 commit 的 Vercel 部署完成，供 smoke-prod.yml 在部署後測 API 之前呼叫。
# 依據是 Vercel 寫在該 commit 上的 GitHub commit status（context 為 Vercel）。
#
# 用法：COMMIT_SHA=<sha> GITHUB_REPOSITORY=<owner/repo> GH_TOKEN=<token> scripts/wait_vercel_deploy.sh
# 選填：VERCEL_WAIT_MAX_ATTEMPTS、VERCEL_WAIT_SLEEP_SECONDS
#
# 只有 success 才 exit 0。failure／error（例如 Vercel 的每日部署額度用完）立即 exit 1，
# 因為這時線上仍是舊版 API；一直沒有結果則等到上限後 exit 1。
set -euo pipefail

: "${COMMIT_SHA:?缺少 COMMIT_SHA}"
: "${GITHUB_REPOSITORY:?缺少 GITHUB_REPOSITORY}"
max="${VERCEL_WAIT_MAX_ATTEMPTS:-40}"
pause="${VERCEL_WAIT_SLEEP_SECONDS:-15}"

i=1
while [ "$i" -le "$max" ]; do
  # 查詢失敗（網路、API 暫時錯誤）不算部署失敗，下一輪再查。
  if body="$(gh api "repos/${GITHUB_REPOSITORY}/commits/${COMMIT_SHA}/status")" \
    && line="$(jq -r '[.statuses[] | select(.context == "Vercel")][0] // {} | "\(.state // "none") \(.description // "")"' <<<"$body")"; then
    state="${line%% *}"
    detail="${line#* }"
  else
    state=unknown
    detail='查詢 commit status 失敗'
  fi
  echo "第 ${i}/${max} 次：Vercel ${state} ${detail}"
  case "$state" in
    success) exit 0 ;;
    failure | error)
      echo "::error::commit ${COMMIT_SHA} 的 Vercel 部署失敗，線上仍是舊版 API：${detail}"
      exit 1
      ;;
  esac
  if [ "$i" -lt "$max" ]; then sleep "$pause"; fi
  i=$((i + 1))
done
echo "::error::等待 commit ${COMMIT_SHA} 的 Vercel 部署逾時（查詢 ${max} 次、間隔 ${pause} 秒），無法確認線上是新版 API"
exit 1
