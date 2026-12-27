import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const beats: { time: number; now: number }[] = [];
    Object.defineProperty(window, "AudioContext", { value: class {
      destination = {};
      readonly origin = performance.now();
      get currentTime() { return (performance.now() - this.origin) / 1000; }
      async resume() {}
      async suspend() {}
      async close() {}
      createOscillator() {
        return {
          frequency: { value: 0 },
          connect() {},
          start: (time: number) => beats.push({ time, now: this.currentTime }),
          stop() {},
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
