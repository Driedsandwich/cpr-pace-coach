import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const beats: { time: number; now: number; end: number }[] = [];
    Object.defineProperty(window, "AudioContext", { value: class {
      destination = {};
      readonly origin = performance.now();
      private suspendedAt: number | undefined;
      private suspendedMs = 0;
      get currentTime() {
        return ((this.suspendedAt ?? performance.now()) - this.origin - this.suspendedMs) / 1000;
      }
      async resume() {
        if (this.suspendedAt !== undefined) {
          this.suspendedMs += performance.now() - this.suspendedAt;
          this.suspendedAt = undefined;
        }
      }
      async suspend() { this.suspendedAt ??= performance.now(); }
      async close() {}
      createOscillator() {
        const beat = { time: 0, now: 0, end: Infinity };
        return {
          frequency: { value: 0 },
          connect() {},
          start: (time: number) => {
            beat.time = time;
            beat.now = this.currentTime;
            beats.push(beat);
          },
          stop: (time = this.currentTime) => { beat.end = time; },
        };
      }
      createGain() {
        return {
          connect() {},
          gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        };
      }
    } });
    Object.assign(window, { beats });
  });
  const start = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 60000));
  await page.goto("./");
  await page.getByRole("button", { name: "Try demo", exact: false }).press("Enter");
  await page.getByRole("button", { name: /Beat off/ }).press("Enter");
  await expect(page.getByRole("button", { name: /Beat on/ })).toBeVisible();
});

test("the metronome skips expired beats after its scheduling timer is delayed", async ({ page }) => {
  await page.clock.fastForward(2300);
  await page.clock.runFor(1750);
  const beats = await page.evaluate(() => (
    window as unknown as { beats: { time: number; now: number }[] }
  ).beats);
  expect(beats.filter(({ time, now }) => time < now)).toEqual([]);
  expect(beats.length).toBeGreaterThanOrEqual(4);
  expect(beats.at(-1)!.time - beats.at(-2)!.time).toBeCloseTo(60 / 110, 8);
});

test("the metronome keeps a beat due exactly when the timer recovers", async ({ page }) => {
  // The first beat is at 0.05 s. At 110/min, another is due exactly 12 s later.
  await page.clock.fastForward(12050);
  const beats = await page.evaluate(() => (
    window as unknown as { beats: { time: number; now: number }[] }
  ).beats);
  expect(beats).toHaveLength(2);
  expect(beats[1]!.time).toBeGreaterThanOrEqual(beats[1]!.now);
  expect(beats[1]!.time).toBeCloseTo(12.05, 8);
});

for (const [action, stop, restart] of [["resuming practice", /^Pause$/, /^Resume$/], ["turning it back on", /Beat on/, /Beat off/]] as const) {
  test(`the metronome cancels the pending beat before ${action}`, async ({ page }) => {
    // The next beat is already scheduled at 595 ms. Keep the audio clock
    // frozen while stopped, as it would be in a suspended AudioContext.
    await page.clock.runFor(500);
    await page.getByRole("button", { name: stop }).press("Enter");
    await page.getByRole("button", { name: restart }).press("Enter");
    await expect(page.getByRole("button", { name: stop })).toBeVisible();
    await page.clock.runFor(700);
    const starts = await page.evaluate(() => (
      window as unknown as { beats: { time: number; end: number }[] }
    ).beats.filter(b => b.time >= 0.5 && b.end > b.time).map(b => b.time));
    expect(starts).toHaveLength(2);
    expect(starts[1]! - starts[0]!).toBeCloseTo(60 / 110, 8);
  });
}

test("hiding the tab clears the pending beat before an explicit resume", async ({ page }) => {
  await page.clock.runFor(2175);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const resume = page.getByRole("button", { name: "Resume", exact: true });
  await expect(resume).toBeVisible();
  await page.clock.runFor(2750);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(resume).toBeVisible();
  await resume.press("Enter");
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await page.clock.runFor(650);

  const starts = await page.evaluate(() => (
    window as unknown as { beats: { time: number; end: number }[] }
  ).beats.filter(beat => beat.time >= 2.175 && beat.end > beat.time).map(beat => beat.time));
  expect(starts).toHaveLength(2);
  expect(starts[1]! - starts[0]!).toBeCloseTo(60 / 110, 8);
});
