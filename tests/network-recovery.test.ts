import test from 'node:test';
import assert from 'node:assert/strict';
import { getApiRetryDelayMs, isRetryableApiMethod, isTransientApiStatus } from '../src/lib/networkRecovery.ts';

test('only GET and HEAD are eligible for automatic retries', () => {
  assert.equal(isRetryableApiMethod('GET'), true);
  assert.equal(isRetryableApiMethod('head'), true);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal(isRetryableApiMethod(method), false);
});

test('transient HTTP statuses are recognized without retrying client errors', () => {
  for (const status of [408, 425, 429, 500, 502, 503, 504]) assert.equal(isTransientApiStatus(status), true);
  for (const status of [200, 400, 401, 403, 404, 405, 409, 422]) assert.equal(isTransientApiStatus(status), false);
});

test('retry delay grows progressively, is capped, and adds bounded jitter', () => {
  assert.equal(getApiRetryDelayMs(0, () => 0), 400);
  assert.equal(getApiRetryDelayMs(1, () => 0), 800);
  assert.equal(getApiRetryDelayMs(2, () => 0), 1_600);
  assert.equal(getApiRetryDelayMs(8, () => 0), 2_400);
  assert.equal(getApiRetryDelayMs(0, () => 1), 650);
  assert.equal(getApiRetryDelayMs(-5, () => 0), 400);
});
