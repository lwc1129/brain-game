// AI 出題 proxy（api/questions.js）測試。
// 涵蓋：CORS、method / difficulty 驗證、限流 429、log，
// 以及成功 / 失敗的 Gemini 呼叫路徑（以 mock fetch 模擬）。
// 純函式（限流、IP、prompt、題組驗證）的測試在 tests/proxy-pure.test.mjs。
// 執行：node --test tests/
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import handler, {
  buildPrompt,
  GEMINI_MAX_OUTPUT_TOKENS,
  GEMINI_TIMEOUT_MS,
  GEMINI_MAX_ATTEMPTS,
  GEMINI_RETRY_DELAY_MS,
  GEMINI_RETRY_MIN_BUDGET_MS,
  shouldRetryGemini,
  isValidQuestions,
  LIVE_QUESTION_TYPES,
  parseQuestionsText,
  QUESTION_CACHE_SETS,
  QUESTION_TYPES,
  RESPONSE_SCHEMA,
  addCachedSet,
  pickCachedSet,
  resetQuestionCache,
  taipeiDateKey,
} from '../api/questions.js';
import { QUESTION_TYPES as LOGIC_QUESTION_TYPES } from '../js/logic.js';

// 題目快取是模組層級狀態，每個測試前重設，避免先前成功的請求讓後面的測試命中快取。
beforeEach(() => resetQuestionCache());

// ── 測試輔助 ───────────────────────────────────────────────────────────────
function makeQuestion(text = '1 + 1 = ？') {
  // 「計算」題在即時出題必須是純算式；自訂題文的夾具改用「常識」。
  const type = text === '1 + 1 = ？' ? '計算' : '常識';
  return { type, q: text, a: '2', opts: ['2', '3', '1', '4'] };
}

function threeQuestions() {
  return [makeQuestion('a？'), makeQuestion('b？'), makeQuestion('c？')];
}

function makeReq({
  method = 'POST',
  origin = 'https://gameofbrain.nocodedaddy.tw',
  body = { difficulty: 'easy' },
  ip = '203.0.113.1',
} = {}) {
  return {
    method,
    headers: { origin, 'x-forwarded-for': ip },
    socket: { remoteAddress: ip },
    body,
  };
}

function makeRes() {
  return {
    statusCode: null,
    headers: {},
    body: undefined,
    ended: false,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(obj) {
      this.body = obj;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
  };
}

// 以固定回應暫時替換 global fetch，回傳還原函式。
function stubFetch(impl) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return () => {
    globalThis.fetch = original;
  };
}

function geminiOk(questions) {
  return async () => ({
    ok: true,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify(questions) }] } }],
    }),
  });
}

// 每個 handler 測試使用獨立 IP，避免共用模組級限流狀態互相干擾。
let _ipSeq = 0;
function freshIp() {
  _ipSeq += 1;
  return `198.51.100.${_ipSeq}`;
}

// ── handler：CORS 與前置驗證 ───────────────────────────────────────────────
test('handler：OPTIONS 預檢回 204', async () => {
  const req = makeReq({ method: 'OPTIONS', ip: freshIp() });
  const res = makeRes();
  await handler(req, res);
  assert.equal(res.statusCode, 204);
  assert.equal(res.ended, true);
});

test('handler：非 POST 回 405', async () => {
  const req = makeReq({ method: 'GET', ip: freshIp() });
  const res = makeRes();
  await handler(req, res);
  assert.equal(res.statusCode, 405);
});

test('handler：difficulty 不合法回 400', async () => {
  const req = makeReq({ body: { difficulty: 'nope' }, ip: freshIp() });
  const res = makeRes();
  await handler(req, res);
  assert.equal(res.statusCode, 400);
});

test('handler：正式網域 gameofbrain.nocodedaddy.tw 在預設白名單內，並回傳該來源', async () => {
  const req = makeReq({ method: 'OPTIONS', origin: 'https://gameofbrain.nocodedaddy.tw', ip: freshIp() });
  const res = makeRes();
  await handler(req, res);
  assert.equal(res.statusCode, 204);
  assert.equal(res.headers['access-control-allow-origin'], 'https://gameofbrain.nocodedaddy.tw');
});

test('handler：已移除的舊來源 lwc1129.github.io 回 403 且不設 CORS header', async () => {
  for (const method of ['OPTIONS', 'POST']) {
    const req = makeReq({ method, origin: 'https://lwc1129.github.io', ip: freshIp() });
    const res = makeRes();
    await handler(req, res);
    assert.equal(res.statusCode, 403, method);
    assert.equal(res.headers['access-control-allow-origin'], undefined, method);
  }
});

test('handler：自訂網域的近似來源一律拒絕（必須完整相等）', async () => {
  const lookalikes = [
    'http://gameofbrain.nocodedaddy.tw',
    'https://gameofbrain.nocodedaddy.tw/',
    'https://gameofbrain.nocodedaddy.tw.evil.example',
    'https://evil.gameofbrain.nocodedaddy.tw',
    'https://nocodedaddy.tw',
    'https://gameofbrain.nocodedaddy.tw:8443',
  ];
  for (const origin of lookalikes) {
    const req = makeReq({ method: 'OPTIONS', origin, ip: freshIp() });
    const res = makeRes();
    await handler(req, res);
    assert.equal(res.statusCode, 403, origin);
    assert.equal(res.headers['access-control-allow-origin'], undefined, origin);
  }
});

test('handler：CORS 來源不在白名單時回 403 且不設 CORS header', async () => {
  const req = makeReq({ method: 'OPTIONS', origin: 'https://evil.example', ip: freshIp() });
  const res = makeRes();
  await handler(req, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.headers['access-control-allow-origin'], undefined);
});

// 處理順序：先檢查來源，再檢查 method 與難度。來源不合法時不論其他欄位，一律 403。
for (const [name, overrides] of [
  ['難度不合法', { body: { difficulty: 'nope' } }],
  ['缺少難度', { body: {} }],
  ['method 不是 POST', { method: 'GET' }],
]) {
  test(`handler：來源不合法且${name}時回 403（先檢查來源）`, async () => {
    const req = makeReq({ origin: 'https://evil.example', ip: freshIp(), ...overrides });
    const res = makeRes();
    const orig = console.warn;
    console.warn = () => {};
    try {
      await handler(req, res);
    } finally {
      console.warn = orig;
    }
    assert.equal(res.statusCode, 403);
    assert.deepEqual(res.body, { error: 'origin not allowed' });
  });
}

test('handler：origin 被拒絕時記錄結構化 warn log', async () => {
  const logs = [];
  const orig = console.warn;
  console.warn = (msg) => logs.push(msg);
  try {
    const req = makeReq({ method: 'POST', origin: 'https://evil.example', ip: freshIp() });
    const res = makeRes();
    await handler(req, res);
    assert.equal(res.statusCode, 403);
    assert.equal(logs.length, 1);
    const entry = JSON.parse(logs[0]);
    assert.equal(entry.level, 'warn');
    assert.ok(entry.ts);
    assert.equal(entry.msg, 'origin not allowed');
    assert.deepEqual(entry.ctx, { origin: 'https://evil.example' });
  } finally {
    console.warn = orig;
  }
});

test('handler：rate limit 觸發時記錄結構化 warn log', async () => {
  const prev = process.env.GEMINI_API_KEY;
  const prevMax = process.env.RATE_LIMIT_MAX;
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.RATE_LIMIT_MAX = '1';
  const restore = stubFetch(geminiOk(threeQuestions()));
  const ip = freshIp();
  const logs = [];
  const orig = console.warn;
  console.warn = (msg) => logs.push(msg);
  try {
    await handler(makeReq({ ip }), makeRes());
    const blocked = makeRes();
    await handler(makeReq({ ip }), blocked);
    assert.equal(blocked.statusCode, 429);
    const rlLog = logs.find((m) => {
      try {
        return JSON.parse(m).msg === 'rate limit exceeded';
      } catch {
        return false;
      }
    });
    assert.ok(rlLog, '應有 rate limit warn log');
    const entry = JSON.parse(rlLog);
    assert.equal(entry.level, 'warn');
    assert.ok(entry.ts);
    assert.equal(entry.msg, 'rate limit exceeded');
    assert.deepEqual(entry.ctx, { clientKey: ip, remaining: 0 });
  } finally {
    restore();
    console.warn = orig;
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    else delete process.env.GEMINI_API_KEY;
    if (prevMax !== undefined) process.env.RATE_LIMIT_MAX = prevMax;
    else delete process.env.RATE_LIMIT_MAX;
  }
});

// ── handler：金鑰與 Gemini 呼叫 ─────────────────────────────────────────────
test('handler：未設定 GEMINI_API_KEY 回 503', async () => {
  const prev = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const req = makeReq({ ip: freshIp() });
    const res = makeRes();
    await handler(req, res);
    assert.equal(res.statusCode, 503);
  } finally {
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
  }
});

test('handler：成功取得題目回 200 與題組', async () => {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  const restore = stubFetch(geminiOk(threeQuestions()));
  try {
    const req = makeReq({ ip: freshIp() });
    const res = makeRes();
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.questions.length, 3);
    assert.ok(res.body.questions[0].opts.includes(res.body.questions[0].a));
  } finally {
    restore();
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    else delete process.env.GEMINI_API_KEY;
  }
});

test('handler：Gemini 回非 2xx 時回 502', async () => {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  const errors = [];
  const origErr = console.error;
  console.error = (msg) => errors.push(msg);
  const restore = stubFetch(async () => ({
    ok: false,
    status: 503,
    statusText: 'Service Unavailable',
    json: async () => ({}),
  }));
  try {
    const req = makeReq({ ip: freshIp() });
    const res = makeRes();
    await handler(req, res);
    assert.equal(res.statusCode, 502);
    const entry = JSON.parse(errors.find((m) => m.includes('Gemini 回應非 2xx')) || '{}');
    assert.equal(entry.level, 'error');
    assert.equal(entry.ctx.status, 503);
    assert.equal(entry.ctx.statusText, 'Service Unavailable');
    assert.equal(entry.ctx.diffKey, 'easy');
  } finally {
    restore();
    console.error = origErr;
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    else delete process.env.GEMINI_API_KEY;
  }
});

// ── handler：限流 ─────────────────────────────────────────────────────────
test('handler：同一來源超過上限時回 429 並帶 Retry-After', async () => {
  const prev = process.env.GEMINI_API_KEY;
  const prevMax = process.env.RATE_LIMIT_MAX;
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.RATE_LIMIT_MAX = '2';
  const restore = stubFetch(geminiOk(threeQuestions()));
  const ip = freshIp();
  try {
    for (let i = 0; i < 2; i++) {
      const res = makeRes();
      await handler(makeReq({ ip }), res);
      assert.equal(res.statusCode, 200);
    }
    const blocked = makeRes();
    await handler(makeReq({ ip }), blocked);
    assert.equal(blocked.statusCode, 429);
    assert.ok(Number(blocked.headers['retry-after']) >= 0);
    assert.equal(blocked.headers['x-ratelimit-remaining'], '0');
  } finally {
    restore();
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    else delete process.env.GEMINI_API_KEY;
    if (prevMax !== undefined) process.env.RATE_LIMIT_MAX = prevMax;
    else delete process.env.RATE_LIMIT_MAX;
  }
});

test('handler：限流在呼叫 Gemini 前生效（429 不應觸發 fetch）', async () => {
  const prev = process.env.GEMINI_API_KEY;
  const prevMax = process.env.RATE_LIMIT_MAX;
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.RATE_LIMIT_MAX = '1';
  let fetchCalls = 0;
  const restore = stubFetch(async () => {
    fetchCalls += 1;
    return geminiOk(threeQuestions())();
  });
  const ip = freshIp();
  try {
    await handler(makeReq({ ip }), makeRes());
    const blocked = makeRes();
    await handler(makeReq({ ip }), blocked);
    assert.equal(blocked.statusCode, 429);
    assert.equal(fetchCalls, 1, '被限流的請求不應再打 Gemini');
  } finally {
    restore();
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    else delete process.env.GEMINI_API_KEY;
    if (prevMax !== undefined) process.env.RATE_LIMIT_MAX = prevMax;
    else delete process.env.RATE_LIMIT_MAX;
  }
});

// ── handler：difficulty 與 origin 邊界 ─────────────────────────────────────
for (const diff of ['hard', 'medium', 'easy', 'super_easy']) {
  test(`handler：合法 difficulty「${diff}」回 200`, async () => {
    const prev = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'test-key';
    const restore = stubFetch(geminiOk(threeQuestions()));
    try {
      const res = makeRes();
      await handler(makeReq({ body: { difficulty: diff }, ip: freshIp() }), res);
      assert.equal(res.statusCode, 200);
    } finally {
      restore();
      if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
      else delete process.env.GEMINI_API_KEY;
    }
  });
}

test('handler：缺省 difficulty 回 400', async () => {
  const req = makeReq({ body: {}, ip: freshIp() });
  const res = makeRes();
  await handler(req, res);
  assert.equal(res.statusCode, 400);
});

test('handler：POST 來源不在白名單時回 403', async () => {
  const req = makeReq({ method: 'POST', origin: 'https://evil.example', ip: freshIp() });
  const res = makeRes();
  await handler(req, res);
  assert.equal(res.statusCode, 403);
});

test('handler：Gemini 回傳 garbage JSON 時回 502', async () => {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  const restore = stubFetch(async () => ({
    ok: true,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: 'not json at all' }] } }],
    }),
  }));
  try {
    const res = makeRes();
    await handler(makeReq({ ip: freshIp() }), res);
    assert.equal(res.statusCode, 502);
  } finally {
    restore();
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    else delete process.env.GEMINI_API_KEY;
  }
});

test('handler：Gemini 回傳結構不符時回 502', async () => {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  const bad = makeQuestion();
  bad.a = '不在選項中';
  const restore = stubFetch(geminiOk([bad, makeQuestion(), makeQuestion()]));
  try {
    const res = makeRes();
    await handler(makeReq({ ip: freshIp() }), res);
    assert.equal(res.statusCode, 502);
  } finally {
    restore();
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    else delete process.env.GEMINI_API_KEY;
  }
});

test('handler：Gemini 回傳 markdown 包裝的 JSON 時回 200', async () => {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  const wrapped = '```json\n' + JSON.stringify(threeQuestions()) + '\n```';
  const restore = stubFetch(async () => ({
    ok: true,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: wrapped }] } }],
    }),
  }));
  try {
    const res = makeRes();
    await handler(makeReq({ ip: freshIp() }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.questions.length, 3);
  } finally {
    restore();
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    else delete process.env.GEMINI_API_KEY;
  }
});

// ── handler：Gemini 呼叫例外（逾時 / 網路錯誤）──────────────────────────
async function runWithFetch(impl) {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  const errors = [];
  const origErr = console.error;
  const origLog = console.log;
  console.error = (msg) => errors.push(msg);
  console.log = () => {};
  const restore = stubFetch(impl);
  try {
    const res = makeRes();
    await handler(makeReq({ ip: freshIp() }), res);
    return { res, errors };
  } finally {
    restore();
    console.error = origErr;
    console.log = origLog;
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    else delete process.env.GEMINI_API_KEY;
  }
}

test('handler：Gemini fetch 逾時時回 502 並記錄 TimeoutError', async () => {
  const { res, errors } = await runWithFetch(async () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  });
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: 'generation failed' });
  const entry = JSON.parse(errors.find((m) => m.includes('Gemini 呼叫例外')) || '{}');
  assert.equal(entry.level, 'error');
  assert.ok(entry.ts);
  assert.equal(entry.msg, 'Gemini 呼叫例外');
  assert.deepEqual(entry.ctx, {
    diffKey: 'easy',
    errorName: 'TimeoutError',
    error: 'The operation was aborted due to timeout',
    timeoutMs: GEMINI_TIMEOUT_MS,
  });
});

test('handler：Gemini 網路錯誤時回 502 而非未處理例外', async () => {
  const { res, errors } = await runWithFetch(async () => {
    throw new TypeError('fetch failed');
  });
  assert.equal(res.statusCode, 502);
  const entry = JSON.parse(errors.find((m) => m.includes('Gemini 呼叫例外')) || '{}');
  assert.equal(entry.ctx.errorName, 'TypeError');
  assert.equal(entry.ctx.error, 'fetch failed');
});

test('handler：Gemini 回應 body 不是 JSON 時回 502', async () => {
  const { res, errors } = await runWithFetch(async () => ({
    ok: true,
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON');
    },
  }));
  assert.equal(res.statusCode, 502);
  assert.ok(errors.some((m) => m.includes('Gemini 呼叫例外')));
});

test('handler：呼叫 Gemini 時帶上逾時 signal', async () => {
  let seenSignal;
  const { res } = await runWithFetch(async (_url, init) => {
    seenSignal = init?.signal;
    return geminiOk(threeQuestions())();
  });
  assert.equal(res.statusCode, 200);
  assert.ok(seenSignal instanceof AbortSignal);
  assert.equal(seenSignal.aborted, false);
});

// ── Gemini 503 重試 ──────────────────────────────────────────────────────
const gemini503 = () => ({ ok: false, status: 503, statusText: 'Service Unavailable', json: async () => ({}) });

test('shouldRetryGemini：只有 503、未達嘗試上限、剩餘時間足夠才重試', () => {
  const enough = GEMINI_RETRY_MIN_BUDGET_MS;
  assert.equal(shouldRetryGemini(503, 1, enough), true);
  // 邊界：剩餘時間剛好等於下限可重試，少 1ms 不行
  assert.equal(shouldRetryGemini(503, 1, enough - 1), false);
  // 已達嘗試上限
  assert.equal(shouldRetryGemini(503, GEMINI_MAX_ATTEMPTS, enough), false);
  // 其他狀態碼一律不重試
  for (const status of [400, 401, 403, 404, 429, 500, 502, 504]) {
    assert.equal(shouldRetryGemini(status, 1, enough), false, String(status));
  }
});

test('重試常數：最多 2 次，且等待加上最低剩餘時間仍在總時限內', () => {
  assert.equal(GEMINI_MAX_ATTEMPTS, 2);
  assert.ok(GEMINI_RETRY_DELAY_MS > 0);
  assert.ok(GEMINI_RETRY_DELAY_MS + GEMINI_RETRY_MIN_BUDGET_MS < GEMINI_TIMEOUT_MS);
});

test('handler：Gemini 第一次回 503、重試成功時回 200，且只多呼叫一次', async () => {
  let calls = 0;
  const { res, errors } = await runWithFetch(async () => {
    calls += 1;
    return calls === 1 ? gemini503() : geminiOk(threeQuestions())();
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.questions.length, 3);
  assert.equal(calls, 2);
  const entry = JSON.parse(errors.find((m) => m.includes('Gemini 回應非 2xx')));
  assert.equal(entry.ctx.attempt, 1);
  assert.equal(entry.ctx.willRetry, true);
});

test('handler：Gemini 連續兩次 503 時回 502，不再試第三次', async () => {
  let calls = 0;
  const { res, errors } = await runWithFetch(async () => {
    calls += 1;
    return gemini503();
  });
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: 'generation failed' });
  assert.equal(calls, GEMINI_MAX_ATTEMPTS);
  const entries = errors.filter((m) => m.includes('Gemini 回應非 2xx')).map((m) => JSON.parse(m).ctx);
  assert.deepEqual(entries.map((c) => [c.attempt, c.willRetry]), [[1, true], [2, false]]);
});

test('handler：Gemini 回 400 或 429 時不重試', async () => {
  for (const status of [400, 429]) {
    let calls = 0;
    const { res, errors } = await runWithFetch(async () => {
      calls += 1;
      return { ok: false, status, statusText: 'x', json: async () => ({}) };
    });
    assert.equal(res.statusCode, 502);
    assert.equal(calls, 1, String(status));
    assert.equal(JSON.parse(errors.find((m) => m.includes('Gemini 回應非 2xx'))).ctx.willRetry, false);
  }
});

test('handler：重試時逾時 signal 只拿剩餘時間，逾時仍回 502', async () => {
  let calls = 0;
  const { res, errors } = await runWithFetch(async (_url, init) => {
    calls += 1;
    if (calls === 1) return gemini503();
    assert.ok(init.signal instanceof AbortSignal);
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  });
  assert.equal(res.statusCode, 502);
  assert.equal(calls, 2);
  assert.ok(errors.some((m) => m.includes('Gemini 呼叫例外')));
});

test('GEMINI_TIMEOUT_MS：必須小於前端 FETCH_TIMEOUT_MS，proxy 才會先放棄並留下 log', async () => {
  const { FETCH_TIMEOUT_MS } = await import('../js/ai.js');
  assert.ok(GEMINI_TIMEOUT_MS > 0);
  assert.ok(GEMINI_TIMEOUT_MS < FETCH_TIMEOUT_MS);
});

test('GEMINI_TIMEOUT_MS：必須小於 vercel.json 的 maxDuration，函式才不會先被 Vercel 砍掉', async () => {
  const { readFile } = await import('node:fs/promises');
  const vercel = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const maxDuration = vercel?.functions?.['api/questions.js']?.maxDuration;
  assert.equal(typeof maxDuration, 'number');
  assert.ok(GEMINI_TIMEOUT_MS < maxDuration * 1000);
});

// ── Gemini 請求設定與 prompt 品質 ─────────────────────────────────────────
test('QUESTION_TYPES：proxy 與前端共用同一份白名單', () => {
  assert.equal(QUESTION_TYPES, LOGIC_QUESTION_TYPES);
});

test('handler：Gemini 請求將 thinking 降到最低、放寬輸出上限並帶 responseSchema', async () => {
  let body;
  const { res } = await runWithFetch(async (_url, init) => {
    body = JSON.parse(init.body);
    return geminiOk(threeQuestions())();
  });
  assert.equal(res.statusCode, 200);
  const cfg = body.generationConfig;
  assert.equal(cfg.maxOutputTokens, GEMINI_MAX_OUTPUT_TOKENS);
  assert.ok(GEMINI_MAX_OUTPUT_TOKENS >= 1024);
  // Gemini 3 系列已棄用 thinkingBudget（帶上會回 400），改用 thinkingLevel。
  assert.deepEqual(cfg.thinkingConfig, { thinkingLevel: 'MINIMAL' });
  assert.ok(!('thinkingBudget' in cfg.thinkingConfig));
  assert.equal(cfg.responseMimeType, 'application/json');
  assert.deepEqual(cfg.responseSchema, RESPONSE_SCHEMA);
});

test('handler：Gemini 請求打到 gemini-3.5-flash-lite 模型端點', async () => {
  let calledUrl;
  const { res } = await runWithFetch(async (url) => {
    calledUrl = url;
    return geminiOk(threeQuestions())();
  });
  assert.equal(res.statusCode, 200);
  assert.ok(String(calledUrl).includes('/models/gemini-3.5-flash-lite:generateContent'));
  assert.ok(!String(calledUrl).includes('gemini-2.5-flash'));
});

test('RESPONSE_SCHEMA：3 題、4 選項、題型限白名單、必填欄位齊全', () => {
  assert.equal(RESPONSE_SCHEMA.type, 'ARRAY');
  assert.equal(RESPONSE_SCHEMA.minItems, 3);
  assert.equal(RESPONSE_SCHEMA.maxItems, 3);
  const item = RESPONSE_SCHEMA.items;
  assert.deepEqual(item.required, ['type', 'q', 'a', 'opts']);
  assert.deepEqual(item.properties.type.enum, LIVE_QUESTION_TYPES);
  assert.equal(item.properties.opts.minItems, 4);
  assert.equal(item.properties.opts.maxItems, 4);
});

test('buildPrompt：困難題不要求「技術」題目，強調用字淺白', () => {
  const p = buildPrompt('hard');
  assert.ok(!p.includes('技術'));
  assert.ok(p.includes('淺白'));
});

test('buildPrompt：四個難度描述互不相同', () => {
  const prompts = ['hard', 'medium', 'easy', 'super_easy'].map((d) => buildPrompt(d, []));
  assert.equal(new Set(prompts).size, 4);
});

test('handler：Gemini 回傳算錯的純算式題時回 502', async () => {
  const wrong = { type: '計算', q: '7 × 8 = ？', a: '54', opts: ['54', '56', '58', '64'] };
  const { res, errors } = await runWithFetch(geminiOk([wrong, makeQuestion('b？'), makeQuestion('c？')]));
  assert.equal(res.statusCode, 502);
  assert.ok(errors.some((m) => m.includes('isValidQuestions 驗證失敗')));
  // log 需帶出是哪條規則、哪一題，才能分辨模型壞題與規則誤擋
  const entry = JSON.parse(errors.find((m) => m.includes('isValidQuestions 驗證失敗')));
  assert.deepEqual(entry.ctx.defect, { rule: 'arithmetic_wrong', index: 0, type: '計算', q: '7 × 8 = ？' });
  assert.equal(entry.ctx.count, 3);
  assert.equal(entry.ctx.types.length, 3);
});

// ── 題目快取 ─────────────────────────────────────────────────────────────
test('taipeiDateKey：以台灣時間換日（UTC 16:00 已是台灣隔天）', () => {
  assert.equal(taipeiDateKey(new Date('2026-06-10T15:59:59Z')), '2026-06-10');
  assert.equal(taipeiDateKey(new Date('2026-06-10T16:00:00Z')), '2026-06-11');
});

test('pickCachedSet：題組未累積滿時回傳 null，滿了才隨機挑一組', () => {
  const store = new Map();
  const key = '2026-06-10:easy';
  assert.equal(pickCachedSet(store, key, 2), null);
  addCachedSet(store, key, '2026-06-10', ['a'], 2);
  assert.equal(pickCachedSet(store, key, 2), null);
  addCachedSet(store, key, '2026-06-10', ['b'], 2);
  assert.deepEqual(pickCachedSet(store, key, 2, () => 0), ['a']);
  assert.deepEqual(pickCachedSet(store, key, 2, () => 0.99), ['b']);
});

test('addCachedSet：超過上限不再加入，且會清掉非今天的舊鍵', () => {
  const store = new Map([['2026-06-09:easy', [['old']]]]);
  for (let i = 0; i < 4; i++) addCachedSet(store, '2026-06-10:easy', '2026-06-10', [String(i)], 3);
  assert.equal(store.get('2026-06-10:easy').length, 3);
  assert.ok(!store.has('2026-06-09:easy'));
});

function countingGemini() {
  let calls = 0;
  let n = 0;
  const impl = async () => {
    calls += 1;
    n += 1;
    return geminiOk([makeQuestion(`${n}a？`), makeQuestion(`${n}b？`), makeQuestion(`${n}c？`)])();
  };
  return { impl, calls: () => calls };
}

async function callHandler(difficulty = 'easy') {
  const res = makeRes();
  await handler(makeReq({ ip: freshIp(), body: { difficulty } }), res);
  return res;
}

test('handler：累積滿 QUESTION_CACHE_SETS 組後，同難度不再呼叫 Gemini 並標記 X-Cache: HIT', async () => {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  const origLog = console.log;
  const logs = [];
  console.log = (m) => logs.push(m);
  const g = countingGemini();
  const restore = stubFetch(g.impl);
  try {
    for (let i = 0; i < QUESTION_CACHE_SETS; i++) {
      const res = await callHandler('easy');
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['x-cache'], 'MISS');
    }
    assert.equal(g.calls(), QUESTION_CACHE_SETS);
    const hit = await callHandler('easy');
    assert.equal(hit.statusCode, 200);
    assert.equal(hit.headers['x-cache'], 'HIT');
    assert.equal(g.calls(), QUESTION_CACHE_SETS, '命中快取不應再呼叫 Gemini');
    assert.equal(hit.body.questions.length, 3);
    const entry = JSON.parse(logs.find((m) => m.includes('題目快取命中')));
    assert.equal(entry.level, 'info');
    assert.ok(entry.ts);
    assert.equal(entry.msg, '題目快取命中');
    assert.deepEqual(entry.ctx, {
      diffKey: 'easy',
      cacheKey: `${taipeiDateKey()}:easy`,
      sets: QUESTION_CACHE_SETS,
    });
    // 其他難度各自累積，不共用快取
    const other = await callHandler('hard');
    assert.equal(other.headers['x-cache'], 'MISS');
    assert.equal(g.calls(), QUESTION_CACHE_SETS + 1);
  } finally {
    restore();
    console.log = origLog;
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    else delete process.env.GEMINI_API_KEY;
  }
});

test('handler：Gemini 失敗的結果不會進快取', async () => {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  const origErr = console.error;
  const origLog = console.log;
  console.error = () => {};
  console.log = () => {};
  const restore = stubFetch(async () => ({ ok: false, status: 503, statusText: 'x', json: async () => ({}) }));
  try {
    for (let i = 0; i < QUESTION_CACHE_SETS + 1; i++) {
      assert.equal((await callHandler('medium')).statusCode, 502);
    }
  } finally {
    restore();
    console.error = origErr;
    console.log = origLog;
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    else delete process.env.GEMINI_API_KEY;
  }
});

test('handler：快取命中仍受限流保護（限流在快取之前）', async () => {
  const prev = { key: process.env.GEMINI_API_KEY, max: process.env.RATE_LIMIT_MAX };
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.RATE_LIMIT_MAX = '1';
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  const restore = stubFetch(countingGemini().impl);
  try {
    // 先用不同 IP 把快取累積滿，確保第二個請求「本來可以命中快取」
    for (let i = 0; i < QUESTION_CACHE_SETS; i++) await callHandler('easy');
    const ip = freshIp();
    const first = makeRes();
    await handler(makeReq({ ip }), first);
    const second = makeRes();
    await handler(makeReq({ ip }), second);
    assert.equal(first.statusCode, 200);
    assert.equal(first.headers['x-cache'], 'HIT');
    assert.equal(second.statusCode, 429);
  } finally {
    restore();
    console.log = origLog;
    console.warn = origWarn;
    for (const [k, env] of [['key', 'GEMINI_API_KEY'], ['max', 'RATE_LIMIT_MAX']]) {
      if (prev[k] !== undefined) process.env[env] = prev[k];
      else delete process.env[env];
    }
  }
});

// ── parseQuestionsText：模型輸出解析 ──────────────────────────────────────
test('parseQuestionsText：純 JSON 陣列直接解析', () => {
  assert.deepEqual(parseQuestionsText('[{"q":"a"}]'), [{ q: 'a' }]);
});

test('parseQuestionsText：markdown 包裝時擷取 [...] 區段', () => {
  assert.deepEqual(parseQuestionsText('```json\n[1,2,3]\n```'), [1, 2, 3]);
});

test('parseQuestionsText：無法解析時回傳 undefined', () => {
  assert.equal(parseQuestionsText('not json at all'), undefined);
  assert.equal(parseQuestionsText('prefix [broken, json'), undefined);
  assert.equal(parseQuestionsText('[1, 2,]'), undefined);
  assert.equal(parseQuestionsText(''), undefined);
});

test('parseQuestionsText：合法 JSON 但不是陣列時照樣回傳，交給 isValidQuestions 判斷', () => {
  assert.equal(parseQuestionsText('null'), null);
  assert.deepEqual(parseQuestionsText('{"a":1}'), { a: 1 });
});

test('handler：模型回傳 JSON null 時記錄「驗證失敗」而非「解析失敗」（重構前後行為一致）', async () => {
  const { res, errors } = await runWithFetch(async () => ({
    ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: 'null' }] } }] }),
  }));
  assert.equal(res.statusCode, 502);
  assert.ok(errors.some((m) => m.includes('isValidQuestions 驗證失敗')));
  const entry = JSON.parse(errors.find((m) => m.includes('isValidQuestions 驗證失敗')));
  assert.deepEqual(entry.ctx.defect, { rule: 'not_array' });
  assert.ok(!errors.some((m) => m.includes('JSON 解析失敗')));
});
