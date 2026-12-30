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
    const rawElapsed = endMs - start;
    // A fractional origin can round the absolute endpoint when added to the duration.
    // Subtraction can also round the last instant before the limit up to two minutes.
    let elapsed = rawElapsed;
    if (endMs === limit && endMs !== start) elapsed = this.durationMs;
    else if (rawElapsed === this.durationMs) elapsed -= limit - endMs;
    const s = this.detector.snapshot(endMs);
    const rates = this.detector.compressions.flatMap(e => e.rateCpm === null ? [] : [e.rateCpm]);
    const inTarget = rates.filter(rate => rate >= 100 && rate <= 120).length;
    // Keep totals covering the entire session on the same timebase as durationMs.
    const spanMs = (ms: number) => ms === rawElapsed ? elapsed : ms;
    const observedMs = spanMs(s.observedMs);
    const armObservedMs = spanMs(s.armObservedMs), bothStraightMs = spanMs(s.armsStraightMs);
    const pauses = s.pauses.map(p => ({
      startMs: p.startMs - start,
      // Preserve the measured length of a partial pause when the session endpoint rounds.
      endMs: p.startMs === start && p.endMs === endMs ? elapsed : p.endMs - start,
      durationMs: spanMs(p.durationMs),
    }));
    let activeMs = s.activeMs;
    if (rawElapsed > elapsed) {
      // Fit the trailing pauses backwards from the rounded endpoint. Only shorten
      // a pause if the measured intervals would exceed the entire observed time.
      let boundary = elapsed;
      let excess = Math.max(0, pauses.reduce((sum, p) => sum + p.durationMs, s.activeMs) - observedMs);
      for (let i = pauses.length - 1; i >= 0; i--) {
        const p = pauses[i]!;
        if (p.endMs <= boundary && excess === 0) break;
        const trim = Math.min(excess, p.durationMs - this.detector.config.pauseThresholdMs);
        excess -= trim;
        p.durationMs -= trim;
        p.endMs = Math.min(p.endMs, boundary);
        p.startMs = p.endMs - p.durationMs;
        boundary = p.startMs;
      }
      // If all pauses are at the threshold, the remainder belongs to active time.
      activeMs -= excess;
    }
    const json = parseSessionResult({
      schemaVersion: '1.0', purpose: 'practice-only', plannedDurationMs: this.durationMs,
      durationMs: elapsed, completed: elapsed === this.durationMs, compressionCount: s.compressionCount,
      rate: { targetMinCpm: 100, targetMaxCpm: 120, evaluableCount: rates.length, inTargetCount: inTarget,
        inTargetFraction: rates.length ? inTarget / rates.length : null, averageCpm: s.averageRateCpm, rhythmCv: s.rhythmCv },
      pauses: { thresholdMs: 2000, count: pauses.length, totalMs: pauses.reduce((sum, p) => sum + p.durationMs, 0), intervals: pauses },
      activity: { observedMs, unknownMs: Math.max(0, elapsed - observedMs), activeMs,
        chestCompressionFraction: elapsed ? activeMs / elapsed : null,
        observedCompressionFraction: observedMs ? activeMs / observedMs : null },
      arms: { bentThresholdDeg: this.detector.config.bentAngleDeg, observedMs: armObservedMs, bothStraightMs,
        bothStraightFraction: armObservedMs ? bothStraightMs / armObservedMs : null,
        meanLeftDeg: s.meanLeftElbowDeg, meanRightDeg: s.meanRightElbowDeg },
    });
    this.finished = true; return { json, text: sessionText(json) };
  }
}
