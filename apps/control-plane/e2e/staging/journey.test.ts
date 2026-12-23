import { expect, test } from "@playwright/test";
import { doorwayVideo } from "../video";

// Runs after each staging release, against the real address, worker and model.
// Uses a test account whose organization has one active camera. It cannot sign
// up here, because a new account must open a link in a real inbox.
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}. See infra/playbook/staging.md.`);
  return value;
}

test("a recording is uploaded, counted and deleted", async ({ page }, info) => {
  const name = `release-check-${Date.now()}.mp4`;

  await page.goto("/login");
  await page.getByLabel("Email").fill(required("STAGING_TEST_EMAIL"));
  await page.getByLabel("Password").fill(required("STAGING_TEST_PASSWORD"));
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/app");

  await page.getByRole("button", { name: "Recordings", exact: true }).click();
  await page.getByRole("button", { name: "Upload recordings" }).first().click();
  await page.getByLabel("Video files").setInputFiles(doorwayVideo(info.outputPath(name), name));
  await page.getByLabel("Recording start").fill(new Date(Date.now() - 86_400_000).toISOString().slice(0, 16));
  await page.getByRole("button", { name: "Upload and count" }).click();

  const recording = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: `Review recording ${name}` }) });
  await expect(recording.getByLabel("Estimated people counts")).toBeVisible({ timeout: 120_000 });

  await page.getByRole("button", { name: "Activity", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Yesterday’s traffic" })).toBeVisible();

  await page.getByRole("button", { name: "Recordings", exact: true }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: `Delete recording ${name}` }).click();
  await expect(page.getByText(`Deleted ${name}.`)).toBeVisible();
});
