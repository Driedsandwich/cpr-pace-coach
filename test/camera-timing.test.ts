/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from 'vitest';
import type { PoseLandmarker } from '@mediapipe/tasks-vision';
import { coachingCue } from '../src/coaching.js';
import { synthesize } from '../src/synth.js';
import { LivePractice, type LiveState } from '../web/runtime.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  { useFrameCallback: true, bpm: 102, fps: 20, origin: 0 },
  { useFrameCallback: false, bpm: 102, fps: 20, origin: 0 },
  { useFrameCallback: true, bpm: 100, fps: 25, origin: 3 },
  { useFrameCallback: false, bpm: 110, fps: 30, origin: 3 },
  { useFrameCallback: true, bpm: 119, fps: 30.5, origin: 0 },
  { useFrameCallback: false, bpm: 119, fps: 30.5, origin: 0 },
])('keeps camera cadence on target despite uneven render timing at $fps fps (decoded-frame callback: $useFrameCallback)', ({ useFrameCallback, bpm, fps, origin }) => {
  const { frames } = synthesize({ bpm, fps, durationMs: 15000 });
  let now = 0;
  let render: FrameRequestCallback | undefined;
  let present: VideoFrameRequestCallback | undefined;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { render = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { render = undefined; });
  const video = {
    readyState: 2, videoWidth: 480, videoHeight: 480, currentTime: origin,
    requestVideoFrameCallback: useFrameCallback
      ? (callback: VideoFrameRequestCallback) => { present = callback; return 1; }
      : undefined,
    cancelVideoFrameCallback: () => { present = undefined; },
  };
  let landmarks = frames[0]!.landmarks;
  const pose = { detectForVideo: vi.fn(() => ({ landmarks: [landmarks] })) };
  const published: LiveState[] = [];
  const onError = vi.fn();
  const practice = new LivePractice(
    'camera', video as unknown as HTMLVideoElement, pose as unknown as PoseLandmarker,
    (state) => published.push(state), vi.fn(), onError,
  );
  practice.start();
  for (const [index, frame] of frames.entries()) {
    landmarks = frame.landmarks;
    const mediaTime = origin + Math.round(frame.timestampMs * 1000) / 1e6;
    const renderDelay = fps > 30 ? (index % 5) * 2 : ((index * 7) % 10) * 5;
    now = frame.timestampMs + renderDelay;
    video.currentTime = useFrameCallback ? origin + now / 1000 : mediaTime;
    present?.(now, { mediaTime } as VideoFrameCallbackMetadata);
    render?.(now);
  }
  practice.dispose();

  expect(onError).not.toHaveBeenCalled();
  const measured = published.filter(({ snapshot }) => snapshot?.recentRateCpm != null);
  expect(measured.length).toBeGreaterThan(20);
  expect(Math.min(...measured.map(({ snapshot }) => snapshot!.recentRateCpm!))).toBeGreaterThanOrEqual(100);
  expect(new Set(measured.map(({ snapshot }) => coachingCue(snapshot)))).toEqual(new Set(['Keep a steady rhythm']));
  if (fps > 30) {
    const sampled = pose.detectForVideo.mock.calls.length;
    expect(sampled).toBeGreaterThanOrEqual(440);
    expect(sampled).toBeLessThanOrEqual(451);
  } else {
    expect(pose.detectForVideo).toHaveBeenCalledTimes(frames.length);
  }
});

it.each([499999, 600001])('keeps a measured %i microsecond period outside the target', (periodUs) => {
  let now = 0;
  let render: FrameRequestCallback;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { render = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const video = { readyState: 2, videoWidth: 480, videoHeight: 480, currentTime: 0 };
  const { frames } = synthesize({ durationMs: 3000, bpm: 120, fps: 20 });
  let points = frames[0]!.landmarks;
  const pose = { detectForVideo: () => ({ landmarks: [points] }) };
  const cues = new Set<string>();
  const practice = new LivePractice(
    'camera', video as unknown as HTMLVideoElement, pose as unknown as PoseLandmarker,
    ({ snapshot }) => { if (snapshot?.recentRateCpm != null) cues.add(coachingCue(snapshot)); },
    vi.fn(), vi.fn(),
  );
  practice.start();
  for (const [i, frame] of frames.entries()) {
    points = frame.landmarks;
    const us = Math.round(i * periodUs / 10);
    video.currentTime = us / 1e6;
    now = us / 1000 + 5;
    render!(now);
  }
  practice.dispose();
  expect(cues).toEqual(new Set([periodUs < 500000 ? 'Slow down a little' : 'Push faster']));
});

it('keeps the video interval when frames catch up after a camera stall', () => {
  let now = 0;
  let render: FrameRequestCallback;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { render = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const video = { readyState: 0, videoWidth: 480, videoHeight: 480, currentTime: 0 };
  const rest = synthesize({ durationMs: 1 }).frames[0]!.landmarks;
  const down = rest.map((p, i) => i === 15 || i === 16 ? { ...p, y: p.y + 0.1 } : p);
  let points = rest;
  const pose = { detectForVideo: () => ({ landmarks: [points] }) };
  const end = vi.fn();
  const practice = new LivePractice(
    'camera', video as unknown as HTMLVideoElement, pose as unknown as PoseLandmarker,
    vi.fn(), end, message => { throw Error(message); },
  );
  practice.start();
  now = 300;
  render!(now);
  video.readyState = 2;
  // Delivery is late on the first frame and the second peak only.
  for (const t of [0, 50, 100, 150, 200, 449, 599, 649, 699]) {
    points = [50, 100, 449, 599].includes(t) ? down : rest;
    video.currentTime = (400 + t) / 1000;
    now = 400 + t + (t === 0 || t === 649 ? 8 : 0);
    render!(now);
  }
  practice.finish();
  const result = end.mock.calls[0]![0].session;
  expect(result.compressionCount).toBe(2);
  expect(result.rate.inTargetCount).toBe(0);
  expect(result.rate.averageCpm).toBeCloseTo(60000 / 499, 9);
});
