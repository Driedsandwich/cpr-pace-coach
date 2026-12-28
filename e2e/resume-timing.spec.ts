import { test, expect } from "@playwright/test";

test("resuming does not display the rate from before the pause", async ({ page }) => {
  const start = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 60000));
  await page.goto("./");
  await page.getByRole("button", { name: "Try demo", exact: false }).press("Enter");
  await page.clock.fastForward(10000);
  const rate = page.locator(".gauge-reading strong");
  await expect(page.locator(".rate-status")).toHaveText("On target");
  await expect(rate).not.toHaveText("—");

  await page.getByRole("button", { name: "Pause", exact: true }).press("Enter");
  await expect(rate).toHaveText("—");
  await page.getByRole("button", { name: "Resume", exact: true }).press("Enter");
  await expect(rate).toHaveText("—", { timeout: 500 });
  await expect(page.locator(".coach-cue")).toHaveText("Start moving to find your rhythm");
  await page.clock.runFor(3300);
  await expect(page.locator(".rate-status")).toHaveText("On target");
});

test("pausing exactly on a frame still starts a new cadence window", async ({ page }) => {
  await page.addInitScript(() => {
    let now = 0;
    let nextId = 0;
    const scheduled = new Map<number, FrameRequestCallback>();
    Object.defineProperty(performance, "now", { value: () => now });
    window.requestAnimationFrame = (callback) => {
      scheduled.set(++nextId, callback);
      return nextId;
    };
    window.cancelAnimationFrame = (id) => { scheduled.delete(id); };
    Object.assign(window, {
      renderAfter(ms: number) {
        now += ms;
        const callbacks = [...scheduled.values()];
        scheduled.clear();
        for (const callback of callbacks) callback(now);
      },
    });
  });
  const renderAfter = (ms: number) => page.evaluate((ms) => (
    window as unknown as { renderAfter(ms: number): void }
  ).renderAfter(ms), ms);
  await page.goto("./");
  await page.getByRole("button", { name: "Try demo", exact: false }).press("Enter");
  await renderAfter(10000);
  await expect(page.locator(".rate-status")).toHaveText("On target");

  await page.getByRole("button", { name: "Pause", exact: true }).press("Enter");
  await renderAfter(1000);
  await page.getByRole("button", { name: "Resume", exact: true }).press("Enter");
  await renderAfter(100);
  await expect(page.locator(".gauge-reading strong")).toHaveText("—", { timeout: 500 });
  await renderAfter(3200);
  await expect(page.locator(".rate-status")).toHaveText("On target");
});
