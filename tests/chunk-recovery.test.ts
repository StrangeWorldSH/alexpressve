import test from 'node:test';
import assert from 'node:assert/strict';
import { attemptChunkRecovery, isChunkLoadError } from '../src/lib/chunkRecovery.ts';

test('recognizes common stale lazy-chunk and preload failures', () => {
  assert.equal(isChunkLoadError('Failed to fetch dynamically imported module'), true);
  assert.equal(isChunkLoadError('Loading chunk 42 failed'), true);
  assert.equal(isChunkLoadError('vite:preloadError'), true);
  assert.equal(isChunkLoadError('Firebase permission-denied'), false);
});

test('does not attempt browser recovery in a non-browser test environment', () => {
  assert.equal(attemptChunkRecovery('Failed to fetch dynamically imported module'), false);
  assert.equal(attemptChunkRecovery('ordinary rendering error'), false);
});
