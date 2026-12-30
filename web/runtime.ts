import type { PoseLandmarker } from "@mediapipe/tasks-vision";
import {
  PracticeSession,
  PRACTICE_NOTICE,
  type SessionResult,
} from "../src/session.js";
import {
  DEFAULT_CONFIG,
  type DetectorSnapshot,
  type Landmark,
} from "../src/detector.js";
import { synthesizeDemo } from "../src/synth.js";
import { analyzeVideoFile } from "../src/video.js";

export type Source = "demo" | "camera" | "imported_video";
export const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
export interface ExportResult {
  schema_version: "1.0";
  session_id: string;
  is_demo: boolean;
  source: Source;
  status: "completed" | "ended_early";
  started_at: string;
  ended_at: string;
  paused_ms: number;
  measurement: {
    kind: "simulated_motion" | "camera_estimate";
    model: string | null;
    sdk_version: string | null;
    valid_tracking_fraction: number | null;
    metric_config: typeof DEFAULT_CONFIG;
    rate_window_events: number;
    update: string;
    rhythm_window: string;
    video_sampling_fps: number | null;
  };
  privacy: { raw_video_included: false; pose_coordinates_included: false };
  session: SessionResult;
  disclaimer: string;
}
export function wrapResult(
  session: SessionResult,
  source: Source,
  startedAt: string,
  pausedMs: number,
  aspectRatio: number,
): ExportResult {
  return {
    schema_version: "1.0",
    session_id: crypto.randomUUID(),
    is_demo: source === "demo",
    source,
    status: session.completed ? "completed" : "ended_early",
    started_at: startedAt,
    ended_at: new Date().toISOString(),
    paused_ms: Math.round(pausedMs),
    measurement: {
      kind: source === "demo" ? "simulated_motion" : "camera_estimate",
      model: source === "demo" ? null : MODEL_URL,
      sdk_version: source === "demo" ? null : "1.2.2",
      valid_tracking_fraction: session.durationMs
        ? session.activity.observedMs / session.durationMs
        : null,
      metric_config: { ...DEFAULT_CONFIG, aspectRatio },
      rate_window_events: 5,
      update:
        source === "imported_video"
          ? "30 Hz seek grid"
          : source === "demo"
            ? "30 Hz simulated frames"
            : "Decoded camera frames, up to 30 Hz",
      rhythm_window:
        "Result: all valid intervals; live: latest four. Excludes gaps >= 2000 ms and unknown tracking.",
      video_sampling_fps: source === "imported_video" ? 30 : null,
    },
    privacy: { raw_video_included: false, pose_coordinates_included: false },
    session,
    disclaimer: PRACTICE_NOTICE,
  };
}
export async function loadPose(signal: AbortSignal): Promise<PoseLandmarker> {
  const { FilesetResolver, PoseLandmarker } = await import(
    "@mediapipe/tasks-vision"
  );
  const timeout = AbortSignal.timeout(45000);
  const combined = AbortSignal.any([signal, timeout]);
  const response = await fetch(MODEL_URL, {
    signal: combined,
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok)
    throw new Error(`Model download failed (${response.status}).`);
  const buffer = new Uint8Array(await response.arrayBuffer());
  combined.throwIfAborted();
  const vision = await FilesetResolver.forVisionTasks(
    `${import.meta.env.BASE_URL}vendor/mediapipe/wasm`,
  );
  combined.throwIfAborted();
  const pose = await PoseLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetBuffer: buffer, delegate: "CPU" },
    runningMode: "VIDEO",
    numPoses: 2,
    outputSegmentationMasks: false,
  });
  if (combined.aborted) {
    pose.close();
    combined.throwIfAborted();
  }
  return pose;
}
export interface LiveState {
  snapshot: DetectorSnapshot | null;
  landmarks: readonly Landmark[];
  elapsed: number;
}
export class LivePractice {
  private session: PracticeSession;
  private frames = synthesizeDemo().frames;
  private index = 0;
  private raf = 0;
  private cameraFrameRequest: number | null = null;
  private offset = 0;
  private anchor = 0;
  private lastFrame = -1;
  private lastMediaMs = -Infinity;
  private nextCameraSampleMs: number | null = null;
  private cameraMediaOrigin: number | null = null;
  private cameraSessionOrigin = 0;
  private lastCameraFrameAt = 0;
  private pausedAt = 0;
  private pausedMs = 0;
  private stopped = false;
  private playing = false;
  private lastPublish = 0;
  readonly startedAt = new Date().toISOString();
  readonly aspect: number;
  constructor(
    readonly source: "camera" | "demo",
    private video: HTMLVideoElement | null,
    private pose: PoseLandmarker | null,
    private onFrame: (state: LiveState) => void,
    private onEnd: (result: ExportResult) => void,
    private onError: (message: string) => void,
  ) {
    this.aspect =
      source === "camera" && video ? video.videoWidth / video.videoHeight : 1;
    this.session = new PracticeSession({ aspectRatio: this.aspect });
  }
  start() {
    this.playing = true;
    this.anchor = performance.now();
    if (this.source === "camera" && this.video) {
      this.cameraMediaOrigin = this.video.currentTime * 1000;
      this.cameraSessionOrigin = this.offset;
      this.lastCameraFrameAt = this.offset;
      this.lastMediaMs = -Infinity;
      this.nextCameraSampleMs = null;
      if (this.video.requestVideoFrameCallback) {
        this.cameraFrameRequest = this.video.requestVideoFrameCallback(this.cameraTick);
      }
    }
    this.raf = requestAnimationFrame(this.tick);
  }
  private elapsed() {
    return Math.min(
      120000,
      this.offset + (this.playing ? performance.now() - this.anchor : 0),
    );
  }
  private publish(snapshot: DetectorSnapshot, landmarks: readonly Landmark[], elapsed: number) {
    if (elapsed - this.lastPublish >= 60 || elapsed === 120000) {
      this.onFrame({ snapshot, landmarks, elapsed });
      this.lastPublish = elapsed;
    }
  }
  private cameraTick: VideoFrameRequestCallback = (_now, { mediaTime }) => {
    this.cameraFrameRequest = null;
    if (this.stopped || !this.playing || !this.video) return;
    try {
      this.readCameraFrame(mediaTime, this.elapsed());
      this.cameraFrameRequest = this.video.requestVideoFrameCallback(this.cameraTick);
    } catch (e) {
      this.trackingError(e);
    }
  };
  private readCameraFrame(mediaTime: number, elapsed: number) {
    if (!this.video || !this.pose) return;
    const mediaMs = mediaTime * 1000;
    const restarted = this.cameraMediaOrigin === null && mediaMs < this.lastMediaMs;
    if (!restarted && mediaMs <= this.lastMediaMs) return;
    const samplePeriodMs = 1000 / 30;
    const sampleAt = this.nextCameraSampleMs ?? mediaMs;
    // A 30 Hz stream can alternate between 33,333 and 33,334 microseconds.
    if (mediaMs < sampleAt - 0.001) return;
    if (this.cameraMediaOrigin === null) {
      this.cameraMediaOrigin = mediaMs;
      this.cameraSessionOrigin = elapsed;
    }
    // Measure motion on the video clock. Rendering and inference can run late.
    // Drop conversion noise at exact cadence boundaries, keeping microsecond precision.
    const mediaElapsed = Math.round((mediaMs - this.cameraMediaOrigin) * 1000) / 1000;
    // Cap on the same microsecond grid. A finer render clock can otherwise
    // shorten an exact four-interval window by a fraction of a microsecond.
    const runningMs = Math.round((elapsed - this.cameraSessionOrigin) * 1000) / 1000;
    const frameMs = this.cameraSessionOrigin + Math.min(runningMs, mediaElapsed);
    // Rounding a frame must never complete a session before the running clock.
    const timestampMs = frameMs >= this.session.durationMs ? elapsed : frameMs;
    if (timestampMs <= this.lastFrame || timestampMs < 0) return;
    // After a stall the first callback may be late. When the video catches
    // up, keep this earlier mapping for later frames so their delivery
    // delays do not become part of the measured rhythm.
    if (runningMs < mediaElapsed) {
      this.cameraMediaOrigin = mediaMs;
      this.cameraSessionOrigin = timestampMs;
    }
    const result = this.pose.detectForVideo(this.video, performance.now());
    const landmarks = result.landmarks.length === 1 ? result.landmarks[0]! : [];
    const snapshot = this.session.addFrame({ timestampMs, landmarks });
    this.lastMediaMs = mediaMs;
    // Keep the grid independent of frame arrival, including when an input runs just above 30 Hz.
    this.nextCameraSampleMs = sampleAt + (1 + Math.floor((mediaMs - sampleAt + 0.001) / samplePeriodMs)) * samplePeriodMs;
    this.lastFrame = timestampMs;
    this.lastCameraFrameAt = elapsed;
    this.publish(snapshot, landmarks, elapsed);
  }
  private trackingError(error: unknown) {
    this.pause();
    this.onError(error instanceof Error ? error.message : "Camera tracking stopped.");
  }
  private tick = () => {
    if (this.stopped || !this.playing) return;
    const elapsed = this.elapsed();
    try {
      if (this.source === "demo") {
        let snapshot: DetectorSnapshot | null = null;
        let landmarks: readonly Landmark[] = [];
        while (
          this.index < this.frames.length &&
          this.frames[this.index]!.timestampMs <= elapsed
        ) {
          const frame = this.frames[this.index++]!;
          if (frame.timestampMs <= this.lastFrame) continue;
          snapshot = this.session.addFrame(frame);
          this.lastFrame = frame.timestampMs;
          landmarks = frame.landmarks;
        }
        if (snapshot) this.publish(snapshot, landmarks, elapsed);
      } else {
        if (this.video && !this.video.requestVideoFrameCallback && this.video.readyState >= 2) {
          this.readCameraFrame(this.video.currentTime, elapsed);
        }
        if (
          elapsed - this.lastCameraFrameAt > this.session.detector.config.maxFrameGapMs &&
          elapsed > this.lastFrame
        ) {
          const snapshot = this.session.addFrame({ timestampMs: elapsed, landmarks: [] });
          this.lastFrame = elapsed;
          this.lastCameraFrameAt = elapsed;
          this.cameraMediaOrigin = null;
          this.nextCameraSampleMs = null;
          this.publish(snapshot, [], elapsed);
        }
      }
      if (elapsed >= 120000) {
        this.finish();
        return;
      }
      this.raf = requestAnimationFrame(this.tick);
    } catch (e) {
      this.trackingError(e);
    }
  };
  private cancelFrames() {
    cancelAnimationFrame(this.raf);
    if (this.cameraFrameRequest !== null) {
      this.video?.cancelVideoFrameCallback(this.cameraFrameRequest);
      this.cameraFrameRequest = null;
    }
  }
  pause() {
    if (!this.playing || this.stopped) return;
    this.offset = this.elapsed();
    this.playing = false;
    this.cancelFrames();
    this.pausedAt = performance.now();
    // Split the observed run: no interval across a user pause can become a compression or hands-off gap.
    if (this.offset > this.lastFrame && this.offset < 120000) {
      this.session.addFrame({ timestampMs: this.offset, landmarks: [] });
      this.lastFrame = this.offset;
    } else if (this.offset <= this.lastFrame) {
      this.session.detector.endObservation();
    }
  }
  resume() {
    if (this.playing || this.stopped) return;
    this.pausedMs += performance.now() - this.pausedAt;
    this.start();
  }
  finish() {
    if (this.stopped) return;
    const end = Math.max(this.lastFrame, this.elapsed());
    if (!this.playing && this.pausedAt)
      this.pausedMs += performance.now() - this.pausedAt;
    const result = wrapResult(
      this.session.finish(end).json,
      this.source,
      this.startedAt,
      this.pausedMs,
      this.aspect,
    );
    this.dispose();
    this.onEnd(result);
  }
  dispose() {
    this.stopped = true;
    this.playing = false;
    this.cancelFrames();
  }
}
export async function importPractice(
  file: File,
  pose: PoseLandmarker,
  signal: AbortSignal,
  onFrame: (state: LiveState) => void,
) {
  const startedAt = new Date().toISOString();
  let aspect = 1;
  // Observe the adapter's input only to render its pose; decoding/analysis stays in the core adapter.
  const adapterPose = {
    detectForVideo(video: HTMLVideoElement, timestamp: number) {
      aspect = video.videoWidth / video.videoHeight;
      const result = pose.detectForVideo(video, timestamp);
      currentLandmarks =
        result.landmarks.length === 1 ? result.landmarks[0]! : [];
      return result;
    },
  } as PoseLandmarker;
  let currentLandmarks: readonly Landmark[] = [];
  const result = await analyzeVideoFile(file, adapterPose, {
    signal,
    fps: 30,
    onFrame: (snapshot) =>
      onFrame({
        snapshot,
        landmarks: currentLandmarks,
        elapsed: snapshot.timestampMs,
      }),
  });
  return wrapResult(result.json, "imported_video", startedAt, 0, aspect);
}
export function downloadResult(result: ExportResult) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = `cpr-result-${result.session_id}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
