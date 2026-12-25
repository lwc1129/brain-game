// AI 出題 proxy（api/questions.js）的處理順序測試。
// 順序：來源 → OPTIONS／HTTP 方法 → 難度 → 限流 → API key → 快取 → Gemini。
// 做法：讓一個請求同時觸發相鄰兩關，斷言由前一關回應；兩關對調時測試就會失敗。
// 「來源最先」「限流在快取之前」「命中快取不呼叫 Gemini」在 tests/proxy.test.mjs。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import handler, { QUESTION_CACHE_SETS, resetQuestionCache } from '../api/questions.js';

const ENV_KEYS = ['GEMINI_API_KEY', 'RATE_LIMIT_MAX', 'RATE_LIMIT_WINDOW_MS', 'ALLOWED_ORIGINS'];
const original = {};
let geminiCalls;

beforeEach(() => {
  original.env = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  original.fetch = globalThis.fetch;
  original.log = console.log;
  original.warn = console.warn;
  for (const k of ENV_KEYS) delete process.env[k];
  console.log = () => {};
  console.warn = () => {};
  resetQuestionCache();
  geminiCalls = 0;
  const questions = ['a？', 'b？', 'c？'].map((q) => ({ type: '常識', q, a: '2', opts: ['2', '3', '1', '4'] }));
  globalThis.fetch = async () => {
    geminiCalls += 1;
    return {
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(questions) }] } }] }),
    };
  };
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (original.env[k] === undefined) delete process.env[k];
    else process.env[k] = original.env[k];
  }
  globalThis.fetch = original.fetch;
  console.log = original.log;
  console.warn = original.warn;
});

// 限流狀態是模組層級的，每次取新 IP 才不會互相干擾。
let ipSeq = 0;
function freshIp() {
  ipSeq += 1;
  return `192.0.2.${ipSeq}`;
}

async function call({ method = 'POST', body = { difficulty: 'easy' }, ip = freshIp() } = {}) {
  const res = {
    statusCode: null,
    headers: {},
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json() {
      return this;
    },
    end() {
      return this;
    },
  };
  const headers = { origin: 'https://gameofbrain.nocodedaddy.tw', 'x-forwarded-for': ip };
  await handler({ method, headers, socket: { remoteAddress: ip }, body }, res);
  return res;
}

test('處理順序：HTTP 方法在難度之前（預檢沒有 body 仍回 204，GET 回 405）', async () => {
  // 用 null 而不是 undefined：undefined 會套用 call() 的預設 body，請求就帶了合法難度。
  assert.equal((await call({ method: 'OPTIONS', body: null })).statusCode, 204);
  assert.equal((await call({ method: 'GET', body: { difficulty: 'nope' } })).statusCode, 405);
});

test('處理順序：難度在限流之前（不合法的難度回 400，且不佔用限流次數）', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.RATE_LIMIT_MAX = '1';
  const ip = freshIp();
  const invalid = { ip, body: { difficulty: 'nope' } };
  assert.equal((await call(invalid)).statusCode, 400);
  assert.equal((await call({ ip })).statusCode, 200, '前一個不合法的請求不應用掉額度');
  assert.equal((await call({ ip })).statusCode, 429, '額度此時應已用完');
  assert.equal((await call(invalid)).statusCode, 400, '額度用完後，不合法的難度仍應回 400');
});

test('處理順序：限流在 API key 檢查之前（未設定 key 時超過上限仍回 429）', async () => {
  process.env.RATE_LIMIT_MAX = '1';
  const ip = freshIp();
  assert.equal((await call({ ip })).statusCode, 503);
  assert.equal((await call({ ip })).statusCode, 429);
});

test('處理順序：API key 檢查在快取之前（快取已滿但未設定 key 時回 503）', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  for (let i = 0; i < QUESTION_CACHE_SETS; i++) await call();
  assert.equal((await call()).headers['x-cache'], 'HIT', '前提：這個請求本來會命中快取');
  assert.equal(geminiCalls, QUESTION_CACHE_SETS);

  delete process.env.GEMINI_API_KEY;
  const res = await call();
  assert.equal(res.statusCode, 503);
  assert.equal(res.headers['x-cache'], undefined);
  assert.equal(geminiCalls, QUESTION_CACHE_SETS);
});
