import { expect, it } from 'vitest';
import { PracticeSession } from '../src/session.js';
import { synthesize } from '../src/synth.js';

it.each([90000.123, 123000.1234])('completes at the exact endpoint from fractional start %f', (startTimeMs) => {
  const session = new PracticeSession({ startTimeMs });
  const endTimeMs = startTimeMs + session.durationMs;
  const { frames } = synthesize({ pauses: [{ startMs: 0, endMs: 120000 }] });
  for (const frame of frames) session.addFrame({ ...frame, timestampMs: startTimeMs + frame.timestampMs });

  const { json } = session.finish(endTimeMs);
  expect(json.durationMs).toBe(120000);
  expect(json.completed).toBe(true);
  expect(json.pauses.intervals).toEqual([{ startMs: 0, endMs: 120000, durationMs: 120000 }]);
  expect(json.pauses.totalMs).toBe(120000);
  expect(json.activity.observedMs).toBe(120000);
  expect(json.arms.observedMs).toBe(120000);
});

it('keeps the representable time just before the endpoint incomplete', () => {
  const session = new PracticeSession({ startTimeMs: 4096.07 });
  const { json } = session.finish(124096.06999999999);
  expect(json.completed).toBe(false);
  expect(json.durationMs).toBeLessThan(120000);
  expect(json.activity.unknownMs).toBe(json.durationMs);
});

it('reports exactly two minutes of unknown time without frames at a fractional origin', () => {
  const startTimeMs = 86400.01;
  const session = new PracticeSession({ startTimeMs });
  const { json } = session.finish(startTimeMs + session.durationMs);
  expect(json.completed).toBe(true);
  expect(json.activity.unknownMs).toBe(120000);
});

it.each([
  { startTimeMs: 2 ** 45 - 117189.99609375, stepMs: 32 },
  { startTimeMs: 2 ** 61, stepMs: 512 },
])('preserves a partial pause when the absolute endpoint rounds down ($startTimeMs)', ({ startTimeMs, stepMs }) => {
  const session = new PracticeSession({ startTimeMs, maxFrameGapMs: 600 });
  const limit = startTimeMs + session.durationMs;
  const pauseStart = limit - 2048;
  const { landmarks } = synthesize({ durationMs: 1000 }).frames[0]!;
  for (let timestampMs = pauseStart; timestampMs <= limit; timestampMs += stepMs) {
    session.addFrame({ timestampMs, landmarks });
  }

  const { json } = session.finish();
  expect(json.completed).toBe(true);
  expect(json.durationMs).toBe(120000);
  expect(json.pauses.intervals).toEqual([{
    startMs: pauseStart - startTimeMs,
    endMs: limit - startTimeMs,
    durationMs: 2048,
  }]);
  expect(json.pauses.totalMs).toBe(2048);
  expect(json.activity.observedMs).toBe(2048);
  expect(json.activity.unknownMs).toBe(120000 - 2048);
});

it('keeps the straight-arm fraction consistent when the observed duration rounds up', () => {
  const startTimeMs = 2 ** 61;
  const session = new PracticeSession({ startTimeMs, maxFrameGapMs: 600 });
  const durationMs = startTimeMs + session.durationMs - startTimeMs;
  const { frames } = synthesize({
    durationMs, fps: 1000 / 512,
    pauses: [{ startMs: 0, endMs: durationMs }],
    bent: [{ startMs: 0, endMs: durationMs / 2 }],
  });
  for (const frame of frames) session.addFrame({ ...frame, timestampMs: startTimeMs + frame.timestampMs });

  const { json } = session.finish();
  expect(json.completed).toBe(true);
  expect(json.arms.observedMs).toBe(120000);
  expect(json.arms.bothStraightMs).toBe(durationMs / 2);
  expect(json.arms.bothStraightFraction).toBe(json.arms.bothStraightMs / json.arms.observedMs);
});

it.each([
  { startTimeMs: 2 ** 45 - 117190.00390625, stepMs: 125, pauseMs: 2000 },
  { startTimeMs: 2 ** 60, stepMs: 256, pauseMs: 2048 },
])('keeps the final observed pause inside a rounded-up endpoint ($startTimeMs)', ({ startTimeMs, stepMs, pauseMs }) => {
  const session = new PracticeSession({ startTimeMs, maxFrameGapMs: 300 });
  const end = startTimeMs + 120000;
  const { landmarks } = synthesize({ durationMs: 1000 }).frames[0]!;
  for (let offset = pauseMs; offset >= 0; offset -= stepMs) {
    session.addFrame({ timestampMs: end - offset, landmarks });
  }

  const { json } = session.finish();
  expect(json.completed).toBe(true);
  expect(json.pauses.intervals).toEqual([{ startMs: 120000 - pauseMs, endMs: 120000, durationMs: pauseMs }]);
  expect(json.pauses.totalMs).toBe(pauseMs);
  expect(json.activity.observedMs).toBe(pauseMs);
  expect(json.activity.unknownMs).toBe(120000 - pauseMs);
});

it.each([
  { firstPeak: 60000, lastPeak: 60000, activeMs: 0 },
  { firstPeak: 2000, lastPeak: 118000, activeMs: 116000 },
])('fits leading and trailing pauses around $activeMs ms of activity at a rounded-up endpoint', ({ firstPeak, lastPeak, activeMs }) => {
  const startTimeMs = 2 ** 45 - 117190.00390625;
  const session = new PracticeSession({ startTimeMs });
  const { landmarks } = synthesize({ durationMs: 1000 }).frames[0]!;
  const down = landmarks.map((p, i) => i === 15 || i === 16 ? { ...p, y: p.y + 0.07 } : p);
  for (let t = 0; t <= 120000; t += 125) {
    // Two down frames before each whole-second peak, then return to rest.
    const moving = t >= firstPeak - 250 && t < lastPeak && t % 1000 >= 750;
    session.addFrame({ timestampMs: startTimeMs + t, landmarks: moving ? down : landmarks });
  }

  const { json } = session.finish();
  expect(json.completed).toBe(true);
  expect(json.pauses.totalMs).toBe(120000 - activeMs);
  expect(json.pauses.intervals).toEqual([
    { startMs: 0, endMs: firstPeak, durationMs: firstPeak },
    { startMs: lastPeak, endMs: 120000, durationMs: 120000 - lastPeak },
  ]);
  expect(json.activity.activeMs).toBe(activeMs);
  expect(json.activity.chestCompressionFraction).toBe(activeMs / 120000);
  expect(json.activity.observedCompressionFraction).toBe(activeMs / 120000);
});
