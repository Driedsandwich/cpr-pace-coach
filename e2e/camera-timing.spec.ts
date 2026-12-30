import { test, expect } from "@playwright/test";

for (const [bpm, status] of [[110, "On target"], [240, "Above target"]] as const) test(`camera practice at ${bpm} /min reads ${status} after leaving setup`, async ({ page }) => {
  await page.route(
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
    (route) => route.fulfill({
      contentType: "application/octet-stream",
      headers: { "access-control-allow-origin": "*" },
      body: "synthetic fixture",
    }),
  );
  await page.route(/\/assets\/vision_bundle-[^/]+\.js$/, (route) => route.fulfill({
    contentType: "text/javascript",
    body: `
      export const FilesetResolver = { forVisionTasks: async () => ({}) };
      export const PoseLandmarker = { createFromOptions: async () => ({
        close() {},
        detectForVideo(video) {
          const wristY = 0.61 + 0.03 * (1 - Math.cos(2 * Math.PI * video.currentTime * ${bpm} / 60));
          const points = [];
          for (let side = 0; side < 2; side++) {
            const x = 0.4 + side * 0.2;
            points[11 + side] = { x, y: 0.25, visibility: 1 };
            points[13 + side] = { x, y: (0.25 + wristY) / 2, visibility: 1 };
            points[15 + side] = { x, y: wristY, visibility: 1 };
          }
          return { landmarks: [points] };
        },
      }) };
    `,
  }));

  await page.goto("./");
  await page.getByRole("button", { name: "Start with camera" }).click();
  await page.getByRole("button", { name: "Enable camera" }).click();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Begin 2-minute practice" }).click();
  await expect(page.locator(".rate-status")).toHaveText(status, { timeout: 15000 });
  const value = Number(await page.locator(".gauge-reading strong").textContent());
  expect(value).toBeGreaterThan(bpm - 10);
  expect(value).toBeLessThan(bpm + 10);
  await page.getByRole("button", { name: "End practice" }).click();
  await expect(page.getByText("Ended early", { exact: true })).toBeVisible();
});
