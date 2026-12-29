import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseTrailerDirectorPlan,
  type TrailerDirectorRequest,
} from '../server/trailerDirector';

const request: TrailerDirectorRequest = {
  prompt: 'Presenta la plataforma de forma breve y atractiva.',
  durationSeconds: 15,
  aspectRatio: '16:9',
  includeText: true,
  includeCaptions: true,
  includeEffects: true,
};

function makePlan(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    title: 'AlExpressVEN',
    tagline: 'Explora el comercio local',
    scenes: [
      { id: 'one', durationMs: 5000, action: 'show_home', title: 'Conecta', subtitle: 'Una plataforma', transition: 'fade', emphasis: 'soft' },
      { id: 'two', durationMs: 5000, action: 'show_categories', title: 'Explora', subtitle: 'Encuentra categorías', transition: 'slide', emphasis: 'strong' },
      { id: 'three', durationMs: 5000, action: 'show_stores', title: 'Descubre', subtitle: 'Tiendas participantes', transition: 'zoom', emphasis: 'soft' },
    ],
    ...overrides,
  };
}

test('accepts a valid trailer plan and normalizes scene identifiers', () => {
  const plan = parseTrailerDirectorPlan(JSON.stringify(makePlan()), request);
  assert.equal(plan.version, 1);
  assert.equal(plan.aspectRatio, '16:9');
  assert.equal(plan.durationSeconds, 15);
  assert.deepEqual(plan.scenes.map((scene) => scene.id), ['s1', 's2', 's3']);
});

test('rejects actions outside the visual allowlist', () => {
  const value = makePlan();
  (value.scenes[0] as Record<string, unknown>).action = 'create_order';
  assert.throws(() => parseTrailerDirectorPlan(JSON.stringify(value), request), /INVALID_TRAILER_SCENE/);
});

test('rejects plans that exceed the requested duration', () => {
  const value = makePlan();
  (value.scenes[0] as Record<string, unknown>).durationMs = 15000;
  assert.throws(() => parseTrailerDirectorPlan(JSON.stringify(value), request), /INVALID_TRAILER_DURATION/);
});

test('removes text and effects when the request disables them', () => {
  const value = makePlan();
  const plan = parseTrailerDirectorPlan(JSON.stringify(value), {
    ...request,
    includeText: false,
    includeCaptions: false,
    includeEffects: false,
  });
  assert.equal(plan.scenes[0].title, '');
  assert.equal(plan.scenes[0].subtitle, '');
  assert.equal(plan.scenes[0].transition, 'cut');
  assert.equal(plan.scenes[0].emphasis, 'none');
});

test('sanitizes control characters and limits generated text length', () => {
  const value = makePlan();
  (value.scenes[0] as Record<string, unknown>).title = 'Hola\u0000'.padEnd(100, 'x');
  const plan = parseTrailerDirectorPlan(JSON.stringify(value), request);
  assert.equal(plan.scenes[0].title.length, 72);
  assert.equal(plan.scenes[0].title.includes('\u0000'), false);
});
