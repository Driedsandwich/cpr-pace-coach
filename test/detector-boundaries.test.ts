import { expect, it } from 'vitest';
import { coachingCue } from '../src/coaching.js';
import { PracticeSession } from '../src/session.js';
import { synthesize } from '../src/synth.js';

const { landmarks } = synthesize({ durationMs: 1000 }).frames[0]!;
const down = landmarks.map((p, i) => i === 15 || i === 16 ? { ...p, y: p.y + 0.10 } : p);

it('keeps exactly 250 ms visible on a fractional frame clock', () => {
  const s = new PracticeSession();
  s.addFrame({ timestampMs: 6.004, landmarks });
  expect(s.detector.snapshot(256.004).missingLandmarks).toBe(false);
  const live = s.addFrame({ timestampMs: 256.004, landmarks });
  expect(live.observedMs).toBeCloseTo(250, 9);
  expect(s.detector.snapshot(506.005).missingLandmarks).toBe(true);
});

// The three-sample median stays high through the first low sample at each peak.
function pulses(startTimeMs: number, period: number, count: number, config = {}) {
  const s = new PracticeSession({ startTimeMs, ...config });
  for (let t = 0; t <= 350 + (count - 1) * period; t += 50) {
    const high = t >= 200 && (t - 200) % period < 100;
    s.addFrame({ timestampMs: startTimeMs + t, landmarks: high ? down : landmarks });
  }
  return s;
}

it('accepts peaks exactly at a 300 ms minimum even across a clock precision change', () => {
  const s = pulses(0.002, 300, 2, { minIntervalMs: 300 });
  expect(s.detector.validIntervalsMs).toEqual([300]);
  expect(s.finish().json.compressionCount).toBe(2);
});

it('excludes a two-second peak gap from both cadence and active time', () => {
  const s = pulses(0.008, 2000, 2);
  const result = s.finish().json;
  expect(result.compressionCount).toBe(2);
  expect(result.pauses.totalMs).toBe(2000);
  expect(result.activity.activeMs).toBe(0);
  expect(result.rate.averageCpm).toBeNull();
});

it('clears the live window at two seconds of stillness on a fractional clock', () => {
  const s = pulses(3.123, 550, 5);
  expect(s.detector.snapshot().recentRateCpm).not.toBeNull();
  for (let t = 2600; t <= 4500; t += 100) s.addFrame({ timestampMs: 3.123 + t, landmarks });
  const live = s.detector.snapshot();
  expect(live.recentRateCpm).toBeNull();
  expect(live.pauses[0]?.ongoing).toBe(true);
});

it('keeps the inclusive upper endpoint in live feedback and the average', () => {
  const s = pulses(0.008, 500, 5);
  expect(coachingCue(s.detector.snapshot())).toBe('Keep a steady rhythm');
  expect(s.finish().json.rate.averageCpm).toBe(120);
});

it('keeps the inclusive lower endpoint on a 30 Hz sampling grid', () => {
  const s = new PracticeSession();
  const { frames } = synthesize({ durationMs: 12000, bpm: 100, fps: 30 });
  const cues = frames.map(f => s.addFrame(f)).filter(r => r.recentRateCpm !== null).map(r => coachingCue(r));
  expect(new Set(cues)).toEqual(new Set(['Keep a steady rhythm']));
});

it('generates the final sample exactly once on and around a 30 Hz frame boundary', () => {
  const frameMs = 1000 / 30;
  for (const durationMs of [frameMs - 0.001, frameMs, frameMs + 0.001]) {
    const { frames } = synthesize({ fps: 30, durationMs });
    expect(frames.map(f => f.timestampMs)).toEqual(
      durationMs > frameMs ? [0, frameMs, durationMs] : [0, durationMs],
    );
  }
});
