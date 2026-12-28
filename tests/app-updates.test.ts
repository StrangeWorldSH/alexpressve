import test from 'node:test';
import assert from 'node:assert/strict';

test('version endpoint is generated only by production build configuration', async () => {
  const fs = await import('node:fs');
  const config = fs.readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
  assert.match(config, /alexpressve-build-version/);
  assert.match(config, /fileName: 'version\.json'/);
  assert.match(config, /__AEV_BUILD_ID__/);
});

test('update monitor avoids automatic reload in packaged Capacitor runtime', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../src/lib/appUpdates.ts', import.meta.url), 'utf8');
  assert.match(source, /isNativePackagedRuntime\(\).*return/);
  assert.match(source, /MIN_IDLE_BEFORE_RELOAD_MS/);
  assert.match(source, /hasActiveUserInput\(\)/);
  assert.match(source, /cache: 'no-store'/);
});
