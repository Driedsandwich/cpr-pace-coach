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
