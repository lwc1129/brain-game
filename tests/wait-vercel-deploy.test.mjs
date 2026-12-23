/**
 * scripts/wait_vercel_deploy.sh 的行為測試。
 * 以假的 gh 指令依序回傳預先寫好的 commit status，不發真實網路請求。
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { delimiter, dirname, join } from 'node:path';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'wait_vercel_deploy.sh');
const vercel = (state, description = '') => JSON.stringify({ statuses: [{ context: 'Vercel', state, description }] });
const FAIL = null; // 這一次查詢讓 gh 失敗

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wait-vercel-'));
  // 第 n 次呼叫讀 n.json；檔案不存在就當作 gh 失敗。每次的參數記到 calls。
  writeFileSync(
    join(dir, 'gh'),
    '#!/usr/bin/env bash\necho "$*" >> "$FAKE_DIR/calls"\nn=$(wc -l < "$FAKE_DIR/calls" | tr -d " ")\ncat "$FAKE_DIR/$n.json" 2>/dev/null\n',
    { mode: 0o755 }
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(responses, env = {}) {
  responses.forEach((r, i) => r !== FAIL && writeFileSync(join(dir, `${i + 1}.json`), r));
  const r = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: {
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      FAKE_DIR: dir,
      GITHUB_REPOSITORY: 'o/r',
      COMMIT_SHA: 'abc123',
      VERCEL_WAIT_MAX_ATTEMPTS: String(responses.length),
      VERCEL_WAIT_SLEEP_SECONDS: '0',
      ...env,
    },
  });
  const calls = existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') : [];
  return { code: r.status, out: r.stdout, err: r.stderr, calls };
}

describe('wait_vercel_deploy.sh', () => {
  test('已部署完成：查一次就成功，且查的是指定的 commit', () => {
    const r = run([vercel('success')]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.calls, ['api repos/o/r/commits/abc123/status']);
  });

  test('還沒有狀態、pending、查詢失敗都繼續等，直到 success', () => {
    const r = run(['{"statuses":[]}', vercel('pending'), FAIL, '不是 JSON', vercel('success')]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.calls.length, 5);
  });

  for (const state of ['failure', 'error']) {
    test(`${state}：立即失敗、不再等待，並印出原因`, () => {
      const r = run([vercel(state, 'Deployment rate limited'), vercel('success')]);
      assert.equal(r.code, 1);
      assert.equal(r.calls.length, 1);
      assert.match(r.out, /::error::.*abc123.*Deployment rate limited/);
    });
  }

  test('等到上限仍是 pending：失敗並說明逾時', () => {
    const r = run([vercel('pending'), vercel('pending')]);
    assert.equal(r.code, 1);
    assert.equal(r.calls.length, 2);
    assert.match(r.out, /::error::.*逾時/);
  });

  test('只看 context 為 Vercel 的狀態，其他檢查成功不算數', () => {
    const r = run(['{"statuses":[{"context":"Vercel – other","state":"success"}]}']);
    assert.equal(r.code, 1);
  });

  test('缺少 COMMIT_SHA：直接失敗，不查詢', () => {
    const r = run([vercel('success')], { COMMIT_SHA: '' });
    assert.notEqual(r.code, 0);
    assert.equal(r.calls.length, 0);
  });
});
