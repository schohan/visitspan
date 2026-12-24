import { expect, test } from "@playwright/test";
import { admin } from "./admin";
import { doorwayVideo } from "./video";

const owner = { name: "Casey Owner", email: "owner@visitspan.test", password: "owner-test-password" };

test("nobody can create an account without an invitation", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Name").fill("Stranger");
  await page.getByLabel("Email").fill("stranger@visitspan.test");
  await page.getByLabel("Password").fill("stranger-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("alert")).toContainText(/invit/i);
  await page.goto("/app");
  await expect(page).toHaveURL(/\/login/);
});

test("an invited hotel sets up a camera, counts a recording, reads the report and deletes it", async ({ page, browser }, info) => {
  let invitation = "";

  await test.step("the administrator creates the organization", async () => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(admin.email);
    await page.getByLabel("Password").fill(admin.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL("**/app");
    const name = page.getByLabel("Organization name");
    const another = page.getByRole("button", { name: "New organization" });
    await expect(name.or(another).first()).toBeVisible();
    if (await another.isVisible()) await another.click();
    await name.fill("Harbour Hotel");
    await page.locator('input[type="email"]').fill(owner.email);
    await page.getByRole("button", { name: /create/i }).click();
    invitation = await page.getByRole("textbox", { name: "Administrator invite link" }).inputValue();
  });

  const hotel = await (await browser.newContext({ baseURL: info.project.use.baseURL, timezoneId: "UTC" })).newPage();

  await test.step("the invited person signs up and joins", async () => {
    await hotel.goto(invitation);
    await hotel.getByRole("link", { name: /create your account/i }).click();
    await hotel.getByLabel("Name").fill(owner.name);
    await hotel.getByLabel("Email").fill(owner.email);
    await hotel.getByLabel("Password").fill(owner.password);
    await hotel.getByRole("button", { name: "Create account" }).click();
    await hotel.getByRole("button", { name: "Accept" }).click();
    await hotel.waitForURL("**/app");
  });

  await test.step("they add a property and a camera", async () => {
    await hotel.getByRole("link", { name: "Setup", exact: true }).click();
    await hotel.getByLabel("Location name").fill("Harbour Hotel Lobby");
    await hotel.getByRole("button", { name: "Save location" }).click();
    await hotel.getByLabel("Camera name").fill("Front door");
    await hotel.getByRole("button", { name: "Save camera" }).click();
    await expect(hotel.getByRole("listitem").filter({ hasText: "Front door" })).toBeVisible();
  });

  await test.step("they upload yesterday's recording and it is counted", async () => {
    await hotel.getByRole("link", { name: "Recordings", exact: true }).click();
    await hotel.getByRole("button", { name: "Upload recordings" }).first().click();
    await hotel.getByLabel("Video files").setInputFiles(doorwayVideo(info.outputPath("doorway.mp4")));
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await hotel.getByLabel("Recording start").fill(`${yesterday}T12:00`);
    await hotel.getByRole("button", { name: "Upload and count" }).click();
    const counts = hotel.getByLabel("Estimated people counts");
    await expect(counts).toBeVisible({ timeout: 45_000 });
    await expect(counts).toContainText(/1\s*Entered|Entered\s*1/);
    await expect(counts).toContainText(/0\s*Exited|Exited\s*0/);
  });

  await test.step("the report shows the count", async () => {
    await hotel.getByRole("link", { name: "Activity", exact: true }).click();
    await expect(hotel.getByText("1 entries · 0 exits")).toBeVisible();
  });

  await test.step("Back returns to the last view, and a reload stays on it", async () => {
    await hotel.goBack();
    await expect(hotel.getByRole("heading", { name: "Recordings", exact: true })).toBeVisible();
    await hotel.goForward();
    await expect(hotel.getByText("1 entries · 0 exits")).toBeVisible();
    await hotel.reload();
    await expect(hotel.getByRole("link", { name: "Activity", exact: true })).toHaveAttribute("aria-current", "page");
  });

  await test.step("the help icon explains the page they are on", async () => {
    const icon = hotel.getByRole("button", { name: "Help for this page" });
    const help = hotel.getByRole("dialog");
    await icon.click();
    await expect(help.getByRole("heading", { name: "Activity", exact: true })).toBeVisible();
    await hotel.keyboard.press("Escape");
    await expect(help).toBeHidden();
    await expect(icon).toBeFocused();
    await hotel.getByRole("link", { name: "Setup", exact: true }).click();
    await icon.click();
    await expect(help.getByRole("heading", { name: "Setup", exact: true })).toBeVisible();
    await help.getByRole("button", { name: "Close help" }).click();
  });

  await test.step("they delete the recording", async () => {
    await hotel.getByRole("link", { name: "Recordings", exact: true }).click();
    hotel.once("dialog", (dialog) => void dialog.accept());
    await hotel.getByRole("button", { name: "Delete recording doorway.mp4" }).click();
    await expect(hotel.getByText("Deleted doorway.mp4.")).toBeVisible();
    await expect(hotel.getByRole("button", { name: "Review recording doorway.mp4" })).toHaveCount(0);
  });
});
