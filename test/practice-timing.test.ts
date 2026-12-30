/// <reference types="vite/client" />
import type { PoseLandmarker } from '@mediapipe/tasks-vision';
import { afterEach, expect, it, vi } from 'vitest';
import { coachingCue } from '../src/coaching.js';
import type { Landmark } from '../src/detector.js';
import { parseSessionResult, PracticeSession } from '../src/session.js';
import { synthesize } from '../src/synth.js';
import { analyzeVideoFile } from '../src/video.js';
import { LivePractice } from '../web/runtime.js';

function poseAt(wristY: number): Landmark[] {
  const points = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 0 }));
  for (const [side, x] of [0.36, 0.64].entries()) {
    points[11 + side] = { x, y: 0.23, visibility: 1 };
    points[13 + side] = { x, y: (0.23 + wristY) / 2, visibility: 1 };
    points[15 + side] = { x, y: wristY, visibility: 1 };
  }
  return points;
}

const rest = poseAt(0.52);
const down = poseAt(0.64);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('exports both rests in a session with one wrist movement on a rounded clock', () => {
  const start = 2 ** 46 - 39000.0078125;
  const session = new PracticeSession({ startTimeMs: start });
  for (let offset = 0; offset <= 120000; offset += 80) {
    session.addFrame({
      timestampMs: start + offset,
      landmarks: offset === 36800 || offset === 36880 ? down : rest,
    });
  }
  const json = parseSessionResult(JSON.parse(JSON.stringify(session.finish().json)));
  expect(json.completed).toBe(true);
  expect(json.compressionCount).toBe(1);
  expect(json.pauses.intervals).toEqual([
    { startMs: 0, endMs: 36960, durationMs: 36960 },
    { startMs: 36960, endMs: 120000, durationMs: 83040 },
  ]);
});

it('preserves the last visible rest in a mostly unobserved session', () => {
  const start = 2 ** 59 + 256;
  for (const early of [false, true]) {
    const session = new PracticeSession({ startTimeMs: start });
    const end = start + 120000 - (early ? 128 : 0);
    for (let t = end - 2304; t <= end; t += 128) {
      session.addFrame({ timestampMs: t, landmarks: rest });
    }
    const { json } = session.finish();
    expect(json.completed).toBe(!early);
    expect(json.pauses.intervals).toEqual([
      { startMs: json.durationMs - 2304, endMs: json.durationMs, durationMs: 2304 },
    ]);
    expect(json.activity.unknownMs).toBe(json.durationMs - 2304);
  }
});

it('treats a two-second rest as a rest regardless of the frame-clock origin', () => {
  for (const offset of [0, 0.017]) {
    const session = new PracticeSession({ startTimeMs: offset });
    for (let grid = 0; grid <= 2440; grid += 40) {
      session.addFrame({
        timestampMs: grid + offset,
        landmarks: [120, 160, 2120, 2160].includes(grid) ? down : rest,
      });
    }
    const { json } = session.finish();
    expect(json.compressionCount).toBe(2);
    expect(json.pauses.totalMs).toBe(2000);
    expect(json.rate.evaluableCount).toBe(0);
    expect(json.activity.activeMs).toBe(0);
  }
});

it('keeps a 250 ms tracking gap and discards a visibly longer gap', () => {
  const session = new PracticeSession();
  for (const timestampMs of [56.153, 306.153, 556.154, 600.154]) {
    session.addFrame({ timestampMs, landmarks: rest });
  }
  const { json } = session.finish();
  expect(json.activity.observedMs).toBeCloseTo(294, 9);
  expect(json.arms.observedMs).toBeCloseTo(294, 9);
});

it('keeps a 300 ms minimum inclusive without accepting a shorter interval', () => {
  for (const shift of [0, -0.001]) {
    const session = new PracticeSession({ startTimeMs: 0.007, minIntervalMs: 300 });
    for (const t of [0, 55, 110, 165, 220, 275, 355, 410, 465, 520, 575]) {
      session.addFrame({
        timestampMs: (t >= 410 ? t + shift : t) + 0.007,
        landmarks: [110, 165, 410, 465].includes(t) ? down : rest,
      });
    }
    const { json } = session.finish();
    expect(json.compressionCount).toBe(shift === 0 ? 2 : 1);
  }
});

it('keeps a two-second rest separate from a custom minimum very close to it', () => {
  const session = new PracticeSession({ minIntervalMs: 2000 - 2 ** -42 });
  for (let t = 0; t <= 2440; t += 40) {
    session.addFrame({
      timestampMs: t,
      landmarks: [120, 160, 2120, 2160].includes(t) ? down : rest,
    });
  }
  const { json } = session.finish();
  expect(json.compressionCount).toBe(2);
  expect(json.pauses.totalMs).toBe(2000);
  expect(json.rate.averageCpm).toBeNull();
});

it('uses the inclusive upper edge for feedback and the exported average', () => {
  const session = new PracticeSession({ startTimeMs: 0.015 });
  for (let t = 0; t <= 2250; t += 25) {
    const phase = t % 500;
    session.addFrame({ timestampMs: t + 0.015, landmarks: phase === 150 || phase === 175 ? down : rest });
  }
  expect(coachingCue(session.detector.snapshot())).toBe('Keep a steady rhythm');
  const { json } = session.finish();
  expect(json.rate.inTargetCount).toBe(4);
  expect(json.rate.averageCpm).toBe(120);
});

function runCamera(
  periodMs: number,
  useCallback: boolean,
  afterStall: boolean,
  deliveryDelay: (frame: number) => number = () => 4,
) {
  let now = 0;
  let render: FrameRequestCallback | undefined;
  let present: VideoFrameRequestCallback | undefined;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (next: FrameRequestCallback) => { render = next; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { render = undefined; });
  const video = {
    readyState: 2, videoWidth: 480, videoHeight: 480, currentTime: 5,
    requestVideoFrameCallback: useCallback
      ? (callback: VideoFrameRequestCallback) => { present = callback; return 1; }
      : undefined,
    cancelVideoFrameCallback: () => { present = undefined; },
  };
  let landmarks = rest;
  const pose = { detectForVideo: vi.fn(() => ({ landmarks: [landmarks] })) };
  const cues = new Set<string>();
  const onEnd = vi.fn();
  const practice = new LivePractice(
    'camera', video as unknown as HTMLVideoElement, pose as unknown as PoseLandmarker,
    ({ snapshot }) => {
      if (snapshot?.recentRateCpm != null) cues.add(coachingCue(snapshot));
    },
    onEnd,
    message => { throw Error(message); },
  );
  const emit = (mediaMs: number, arrivalMs: number) => {
    video.currentTime = 5 + mediaMs / 1000;
    now = arrivalMs;
    present?.(now, { mediaTime: video.currentTime } as VideoFrameCallbackMetadata);
    render?.(now);
  };
  practice.start();
  if (afterStall) {
    emit(0, 0);
    now = 392;
    render!(now);
  }
  const recoveryMs = afterStall ? 502 : 0;
  for (let frame = 0; frame <= 84; frame++) {
    const phase = frame % 12;
    landmarks = phase >= 5 && phase <= 7 ? down : rest;
    const mediaMs = recoveryMs + Math.round(frame * periodMs * 1000 / 12) / 1000;
    const delay = afterStall
      ? (frame === 0 || frame % 24 === 8 ? 14 : 0)
      : deliveryDelay(frame);
    emit(mediaMs, mediaMs + delay);
  }
  practice.finish();
  expect(onEnd).toHaveBeenCalledTimes(1);
  return { json: onEnd.mock.calls[0]![0].session, cues };
}

it.each([true, false])('keeps camera cadence through intermittent delivery after a stall (decoded: %s)', useCallback => {
  const { json, cues } = runCamera(604, useCallback, true);
  expect(json.compressionCount).toBe(7);
  expect(json.rate.evaluableCount).toBe(6);
  expect(json.rate.averageCpm).toBeCloseTo(60000 / 604, 8);
  expect(json.rate.inTargetCount).toBe(0);
  expect(cues).toEqual(new Set(['Push faster']));
});

it.each([
  { period: 499.998, cue: 'Slow down a little', inBand: 0 },
  { period: 500, cue: 'Keep a steady rhythm', inBand: 6 },
  { period: 600, cue: 'Keep a steady rhythm', inBand: 6 },
  { period: 600.002, cue: 'Push faster', inBand: 0 },
])('agrees on screen and in the saved result at $period ms', ({ period, cue, inBand }) => {
  const { json, cues } = runCamera(period, true, false);
  expect(json.rate.evaluableCount).toBe(6);
  expect(json.rate.inTargetCount).toBe(inBand);
  expect(cues).toEqual(new Set([cue]));
});

it('keeps a measured 500 ms cadence when the clocks differ by less than a microsecond', () => {
  const earlyTick = (frame: number) => frame % 24 === 8 ? -0.00037 : 0;
  const { json, cues } = runCamera(500, true, false, earlyTick);
  expect(json.rate.evaluableCount).toBe(6);
  expect(json.rate.inTargetCount).toBe(6);
  expect(cues).toEqual(new Set(['Keep a steady rhythm']));
});

it('keeps a camera run incomplete until the full running time has elapsed', () => {
  let now = 0;
  let render: FrameRequestCallback;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (next: FrameRequestCallback) => { render = next; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const video = { readyState: 2, videoWidth: 480, videoHeight: 480, currentTime: 0 };
  const pose = { detectForVideo: () => ({ landmarks: [rest] }) };
  const onEnd = vi.fn();
  const practice = new LivePractice(
    'camera', video as unknown as HTMLVideoElement, pose as unknown as PoseLandmarker,
    vi.fn(), onEnd, message => { throw Error(message); },
  );
  practice.start();
  render!(now);
  now = 119999.99963;
  video.currentTime = 120;
  render!(now);
  expect(onEnd).not.toHaveBeenCalled();
  practice.finish();
  expect(onEnd.mock.calls[0]![0].session).toMatchObject({ completed: false, durationMs: now });
});

it('imports only the recorded frames when the video ends on the seek grid', async () => {
  class Video extends EventTarget {
    videoWidth = 640; videoHeight = 640; readyState = 2;
    duration = 31 / 30;
    src = ''; time = 0;
    load() { if (this.src) this.dispatchEvent(new Event('loadeddata')); }
    pause() {}
    removeAttribute() { this.src = ''; }
    get currentTime() { return this.time; }
    set currentTime(time: number) { this.time = time; this.dispatchEvent(new Event('seeked')); }
  }
  const video = new Video();
  vi.stubGlobal('document', { createElement: () => video });
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
  const seen: number[] = [];
  const pose = {
    detectForVideo() {
      const index = Math.round(video.currentTime * 30);
      seen.push(index);
      return { landmarks: [[8, 9, 10, 28, 29].includes(index) ? down : rest] };
    },
  };
  const { json } = await analyzeVideoFile(new File([], 'practice'), pose as unknown as PoseLandmarker);
  expect(seen).toEqual(Array.from({ length: 31 }, (_, index) => index));
  expect(json.compressionCount).toBe(1);
  expect(json.activity.unknownMs).toBeCloseTo(1000 / 30, 9);
});

it('feeds a short generated practice into the public session API', () => {
  const durationMs = 8000 / 29.97;
  const { frames } = synthesize({ durationMs, fps: 29.97, seed: 143 });
  const session = new PracticeSession();
  for (const frame of frames) session.addFrame(frame);
  expect(frames).toHaveLength(9);
  expect(session.finish().json.durationMs).toBe(durationMs);
});

it.each(['start', 'loss', 'frame gap', 'manual pause'])('counts a short sustained movement at %s', (entry) => {
  const session = new PracticeSession();
  const sampleMs = 1000 / 15;
  const wristDisplacement = 0.0294;
  const pressed = poseAt(0.52 + wristDisplacement);
  let start = 0;

  if (entry !== 'start') {
    session.addFrame({ timestampMs: 0, landmarks: rest });
    start = 350;
    if (entry === 'loss') {
      session.addFrame({ timestampMs: 70, landmarks: [] });
      start = 140;
    }
    if (entry === 'manual pause') {
      session.detector.endObservation();
      start = 150;
    }
  }

  const frames = [rest, pressed, pressed, rest, rest, rest, rest];
  for (const [i, landmarks] of frames.entries()) {
    session.addFrame({ timestampMs: start + i * sampleMs, landmarks });
  }
  expect(session.finish().json.compressionCount).toBe(1);
});
