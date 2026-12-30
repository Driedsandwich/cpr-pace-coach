import { describe, expect, it } from 'vitest';
import { coachingCue } from '../src/coaching.js';
import type { Landmark } from '../src/detector.js';
import { PracticeSession } from '../src/session.js';

// Smooth sinusoidal wrist motion; excursion is in shoulder widths.
function practice(bpm: number, fps: number, excursion: number) {
  const session = new PracticeSession(), cues = new Set<string>();
  for (let i = 0; i <= fps * 20; i++) {
    const t = i * 1000 / fps, y = 0.6 + 0.1 * excursion * Math.sin(2 * Math.PI * bpm * t / 60000);
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 1 }));
    ([[11, 0.4, 0.3], [12, 0.6, 0.3], [13, 0.44, 0.45], [14, 0.56, 0.45], [15, 0.48, y], [16, 0.52, y]] as const)
      .forEach(([id, x, py]) => { landmarks[id] = { x, y: py, visibility: 1 }; });
    const live = session.addFrame({ timestampMs: t, landmarks });
    if (live.recentRateCpm !== null) cues.add(coachingCue(live));
  }
  return { rate: session.finish().json.rate, cues };
}

describe('motion faster than 200 per minute', () => {
  for (const fps of [30, 60]) for (const excursion of [0.25, 0.5]) {
    it.each([200, 210, 220, 240, 260])(`reads %i /min as too fast at ${fps} fps, excursion ${excursion}`, bpm => {
      const { rate, cues } = practice(bpm, fps, excursion);
      expect(Math.abs(rate.averageCpm! - bpm)).toBeLessThan(3);
      expect(rate.inTargetCount).toBe(0);
      expect(cues).toEqual(new Set(['Slow down a little']));
    });
  }

  // Beyond the shortest accepted interval, peaks are skipped but never into the band.
  it.each([310, 330, 360])('never puts %i /min in the target band', bpm => {
    const { rate, cues } = practice(bpm, 60, 0.5);
    expect(rate.averageCpm!).toBeGreaterThan(149);
    expect(rate.inTargetCount).toBe(0);
    expect(cues).toEqual(new Set(['Slow down a little']));
  });

  it.each([90, 110, 130])('still measures %i /min', bpm => {
    const { rate } = practice(bpm, 30, 0.25);
    expect(Math.abs(rate.averageCpm! - bpm)).toBeLessThan(1);
    expect(rate.inTargetCount).toBe(bpm === 110 ? rate.evaluableCount : 0);
  });
});
