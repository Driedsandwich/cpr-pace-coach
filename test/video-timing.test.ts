import { afterEach, expect, it, vi } from 'vitest';
import type { PoseLandmarker } from '@mediapipe/tasks-vision';
import { analyzeVideoFile } from '../src/video.js';
import { synthesize } from '../src/synth.js';

afterEach(() => vi.unstubAllGlobals());

it.each([
  { fps: 30.5, n: 1 }, { fps: 30.5, n: 4 }, { fps: 30, n: 13 }, { fps: 29.97, n: 15 },
])('excludes the file endpoint after $n frames at $fps fps', async ({ fps, n }) => {
  class Video extends EventTarget {
    videoWidth = 480; videoHeight = 480; readyState = 2;
    duration = n / fps;
    src = ''; time = 0;
    load() { if (this.src) this.dispatchEvent(new Event('loadeddata')); }
    pause() {}
    removeAttribute() { this.src = ''; }
    get currentTime() { return this.time; }
    set currentTime(t: number) { this.time = t; this.dispatchEvent(new Event('seeked')); }
  }
  const video = new Video();
  vi.stubGlobal('document', { createElement: () => video });
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
  const { landmarks } = synthesize({ durationMs: 1 }).frames[0]!;
  const down = landmarks.map((p, i) => i === 15 || i === 16 ? { ...p, y: p.y + 0.1 } : p);
  for (const delta of [-1e-6, 0, 1e-6]) {
    video.duration = n / fps + delta;
    video.time = 0;
    let seen = 0;
    const pose = { detectForVideo() {
      // Only one low sample returns before the exact endpoint. Duplicating
      // it would confirm a peak that has not yet reversed in the median.
      const i = seen++;
      return { landmarks: [i === n - 3 || i === n - 2 ? down : landmarks] };
    } };
    const { json } = await analyzeVideoFile(new File([], 'test'), pose as unknown as PoseLandmarker, { fps });
    expect(json.compressionCount).toBe(delta > 0 && n >= 4 ? 1 : 0);
    expect(seen).toBe(n + Number(delta > 0));
    expect(video.time).toBeLessThan(video.duration);
    expect(json.activity.unknownMs).toBeCloseTo(video.duration * 1000 - (seen - 1) * 1000 / fps, 8);
  }
});
