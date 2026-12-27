import { CompressionDetector, type DetectorConfig, type DetectorSnapshot, type PoseFrame } from './detector.js';
import { parseSessionResult, type SessionResult } from './result.js';
export { SessionResultSchema, parseSessionResult, type SessionResult } from './result.js';
export const PRACTICE_NOTICE = 'Practice tool only. In a real emergency, call your local emergency number and follow the dispatcher.';
export function sessionText(result: SessionResult): string {
  const r = parseSessionResult(result);
  const rate = r.rate.averageCpm === null ? 'Rate unavailable' : `Average rate ${r.rate.averageCpm.toFixed(1)} compressions/min`;
  const target = r.rate.inTargetFraction === null ? 'target-band share unavailable' : `${(r.rate.inTargetFraction * 100).toFixed(0)}% of evaluable compressions in the 100–120 target band`;
  const cv = r.rate.rhythmCv === null ? 'unavailable' : r.rate.rhythmCv.toFixed(3);
  const arms = r.arms.bothStraightFraction === null ? 'unavailable' : `${(100 * r.arms.bothStraightFraction).toFixed(0)}%`;
  return `${rate}; ${target}. Interval CV ${cv}. ${r.pauses.count} observed pauses, ${(r.pauses.totalMs / 1000).toFixed(1)} s total. Both arms straight: ${arms} of arm-observed time. Unknown time: ${(r.activity.unknownMs / 1000).toFixed(1)} s. ${PRACTICE_NOTICE}`;
}
export class PracticeSession {
  readonly durationMs = 120000;
  readonly detector: CompressionDetector;
  private lastTime: number;
  private finished = false;
  constructor(config: Partial<Omit<DetectorConfig, 'pauseThresholdMs'>> = {}) {
    this.detector = new CompressionDetector({ ...config, pauseThresholdMs: 2000 });
    this.lastTime = this.detector.config.startTimeMs;
  }
  addFrame(frame: PoseFrame): DetectorSnapshot {
    if (this.finished) throw new Error('Session already finished');
    if (frame.timestampMs > this.detector.config.startTimeMs + this.durationMs) throw new RangeError('Frame exceeds the two-minute session');
    const result = this.detector.update(frame); this.lastTime = frame.timestampMs; return result;
  }
  /** Finalizes once. Defaults to last observed time; early recordings remain incomplete. */
  finish(endMs = this.lastTime): { json: SessionResult; text: string } {
    if (this.finished) throw new Error('Session already finished');
    const start = this.detector.config.startTimeMs;
    const limit = start + this.durationMs;
    if (endMs < this.lastTime || endMs < start || endMs > limit) throw new RangeError('Invalid session end');
    // A fractional origin can round the absolute endpoint when added to the duration.
    const relativeMs = (time: number) => {
      if (time === start) return 0;
      if (time === limit) return this.durationMs;
      const delta = time - start;
      // Subtraction can also round the last instant before the limit up to two minutes.
      return delta === this.durationMs ? this.durationMs - (limit - time) : delta;
    };
    const s = this.detector.snapshot(endMs), intervals = this.detector.validIntervalsMs;
    const inTarget = intervals.filter(dt => 60000 / dt >= 100 - 1e-8 && 60000 / dt <= 120 + 1e-8).length;
    const elapsed = relativeMs(endMs);
    // Keep totals covering the entire session on the same timebase as durationMs.
    const spanMs = (ms: number) => ms === endMs - start ? elapsed : ms;
    const json = parseSessionResult({
      schemaVersion: '1.0', purpose: 'practice-only', plannedDurationMs: this.durationMs,
      durationMs: elapsed, completed: elapsed === this.durationMs, compressionCount: s.compressionCount,
      rate: { targetMinCpm: 100, targetMaxCpm: 120, evaluableCount: intervals.length, inTargetCount: inTarget,
        inTargetFraction: intervals.length ? inTarget / intervals.length : null, averageCpm: s.averageRateCpm, rhythmCv: s.rhythmCv },
      pauses: { thresholdMs: 2000, count: s.pauses.length, totalMs: spanMs(s.pauseMs),
        intervals: s.pauses.map(p => ({ startMs: relativeMs(p.startMs), endMs: relativeMs(p.endMs), durationMs: spanMs(p.durationMs) })) },
      activity: { observedMs: spanMs(s.observedMs), unknownMs: spanMs(s.unknownMs), activeMs: s.activeMs,
        chestCompressionFraction: s.chestCompressionFraction, observedCompressionFraction: s.observedCompressionFraction },
      arms: { bentThresholdDeg: this.detector.config.bentAngleDeg, observedMs: spanMs(s.armObservedMs), bothStraightMs: spanMs(s.armsStraightMs),
        bothStraightFraction: s.armObservedMs ? s.armsStraightMs / s.armObservedMs : null,
        meanLeftDeg: s.meanLeftElbowDeg, meanRightDeg: s.meanRightElbowDeg },
    });
    this.finished = true; return { json, text: sessionText(json) };
  }
}
