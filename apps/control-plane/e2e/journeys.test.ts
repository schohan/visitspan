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

test("a superadmin sets up a tenant, changes it and controls who gets in", async ({ page, browser }, info) => {
  const manager = { name: "Robin Manager", email: "manager@visitspan.test", password: "manager-test-password" };
  page.on("dialog", (dialog) => void dialog.accept());
  let invitation = "";

  await test.step("they create the tenant", async () => {
    await page.goto("/app/admin/tenants");
    await page.getByLabel("Email").fill(admin.email);
    await page.getByLabel("Password").fill(admin.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL("**/app/admin/tenants");
    await page.getByRole("button", { name: "New tenant" }).click();
    await page.getByLabel("Organization name").fill("Lakeside Inn");
    await page.getByLabel("Administrator email").fill(manager.email);
    await page.getByLabel("Plan").selectOption("team");
    await page.getByRole("button", { name: "Create organization" }).click();
    invitation = await page.getByRole("textbox", { name: "Administrator invite link" }).inputValue();
  });

  const hotel = await (await browser.newContext({ baseURL: info.project.use.baseURL })).newPage();
  await test.step("the manager joins, and sees no platform pages", async () => {
    await hotel.goto(invitation);
    await hotel.getByRole("link", { name: /create your account/i }).click();
    await hotel.getByLabel("Name").fill(manager.name);
    await hotel.getByLabel("Email").fill(manager.email);
    await hotel.getByLabel("Password").fill(manager.password);
    await hotel.getByRole("button", { name: "Create account" }).click();
    await hotel.getByRole("button", { name: "Accept" }).click();
    await hotel.waitForURL("**/app");
    await expect(hotel.getByRole("link", { name: "Setup", exact: true })).toBeVisible();
    await expect(hotel.getByRole("link", { name: "Platform", exact: true })).toHaveCount(0);
    expect((await hotel.goto("/app/admin/users"))?.status()).toBe(403);
    await expect(hotel.getByRole("alert")).toContainText("Only a superadmin");
  });

  await test.step("the superadmin renames the tenant, then suspends and activates it", async () => {
    await page.getByRole("link", { name: "Open tenant" }).click();
    await expect(page.getByText("1 of 25 seats")).toBeVisible();
    await expect(page.getByRole("cell", { name: manager.email })).toBeVisible();
    await page.getByLabel("Name", { exact: true }).fill("Lakeside Hotel");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("heading", { name: "Lakeside Hotel" })).toBeVisible();
    await page.getByRole("button", { name: "Suspend" }).click();
    await expect(page.getByText("Tenant suspended.")).toBeVisible();
    await hotel.goto("/app");
    await expect(hotel.getByRole("alert")).toContainText("Organization is not active");
    await page.getByRole("button", { name: "Activate", exact: true }).click();
    await expect(page.getByText("Tenant activated.")).toBeVisible();
  });

  await test.step("they suspend the manager's account, and bring it back", async () => {
    await page.getByRole("navigation", { name: "Platform" }).getByRole("link", { name: "Users" }).click();
    await page.getByRole("searchbox", { name: "Search" }).fill(manager.email);
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByRole("row")).toHaveCount(2);
    await page.getByRole("button", { name: "Suspend" }).click();
    await expect(page.getByText(`${manager.email} is suspended and signed out.`)).toBeVisible();
    await hotel.goto("/app");
    await expect(hotel).toHaveURL(/\/login/);
    await hotel.getByLabel("Email").fill(manager.email);
    await hotel.getByLabel("Password").fill(manager.password);
    // Sign-in allows a few attempts every ten seconds, so wait for the next window when refused.
    const signIn = (result: () => Promise<void>) => expect(async () => {
      await hotel.getByRole("button", { name: "Sign in" }).click();
      await result();
    }).toPass({ intervals: [11_000] });
    await signIn(() => expect(hotel.getByRole("alert")).toContainText("suspended", { timeout: 2_000 }));
    await page.getByRole("button", { name: "Reactivate" }).click();
    await expect(page.getByText(`${manager.email} can sign in again.`)).toBeVisible();
    await signIn(() => hotel.waitForURL("**/app", { timeout: 3_000 }));
    await expect(hotel.getByRole("link", { name: "Setup", exact: true })).toBeVisible();
  });
});
