import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { admin } from "./admin";
import { damagedVideo, doorwayVideo } from "./video";

const owner = { name: "Casey Owner", email: "owner@visitspan.test", password: "owner-test-password" };

/** Sign-in and sign-up each allow a few attempts every ten seconds, so wait for the next window when refused. */
async function submit(page: Page, button: string, arrived: () => Promise<unknown>) {
  await expect(async () => {
    await page.getByRole("button", { name: button }).click();
    await arrived();
  }).toPass({ intervals: [11_000] });
}

test("anyone can sign up, and a discount code works only as often as a superadmin allows", async ({ page, browser }, info) => {
  const context = async () => (await browser.newContext({ baseURL: info.project.use.baseURL })).newPage();
  const signUp = async (name: string) => {
    const visitor = await context();
    await visitor.goto("/signup");
    await visitor.getByLabel("Name").fill(name);
    await visitor.getByLabel("Email").fill(`${name.toLowerCase()}@visitspan.test`);
    await visitor.getByLabel("Password").fill(`${name}-test-password`);
    await submit(visitor, "Create account", () => visitor.waitForURL("**/app", { timeout: 3_000 }));
    await visitor.getByLabel("Organization name").fill(`${name} Hotel`);
    await visitor.getByRole("button", { name: /create/i }).click();
    await visitor.getByRole("link", { name: "Billing", exact: true }).click();
    return visitor;
  };

  await test.step("a superadmin sets a price and makes a code for one use", async () => {
    await page.goto("/app/admin/pricing");
    await page.getByLabel("Email").fill(admin.email);
    await page.getByLabel("Password").fill(admin.password);
    await submit(page, "Sign in", () => page.waitForURL("**/app/admin/pricing", { timeout: 3_000 }));
    await page.getByLabel("Team monthly price in EUR").fill("90");
    await page.getByRole("button", { name: "Save pricing" }).click();
    await expect(page.getByText("Pricing saved.")).toBeVisible();
    await page.getByRole("link", { name: "Discount codes", exact: true }).click();
    await page.getByRole("button", { name: "New code" }).click();
    await page.getByLabel("Code", { exact: true }).fill("welcome-50");
    await page.getByLabel("Percent off").fill("50");
    await page.getByRole("button", { name: "Create code" }).click();
    await expect(page.getByRole("cell", { name: "0 of 1" })).toBeVisible();
  });

  await test.step("the first hotel gets the discount", async () => {
    const hotel = await signUp("First");
    await hotel.getByLabel("Code", { exact: true }).fill("welcome-50");
    await hotel.getByRole("button", { name: "Apply code" }).click();
    await expect(hotel.getByText("50% off")).toBeVisible();
    await hotel.getByLabel("Currency").selectOption("EUR");
    await expect(hotel.locator('[data-plan="team"]')).toContainText("€45");
    await expect(hotel.getByRole("group", { name: "Platform" })).toHaveCount(0);
  });

  await test.step("the second hotel is told it has been used up", async () => {
    const hotel = await signUp("Second");
    await hotel.getByLabel("Code", { exact: true }).fill("WELCOME-50");
    await hotel.getByRole("button", { name: "Apply code" }).click();
    await expect(hotel.getByRole("alert")).toContainText("used up");
    await page.reload();
    await expect(page.getByRole("cell", { name: "1 of 1" })).toBeVisible();
  });

  await test.step("the sidebar shows icons, opens on hover or focus, and stays open once pinned", async () => {
    const panel = page.locator(".app-nav-panel");
    const width = (pixels: number) => expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(pixels);
    const heading = page.getByRole("heading", { level: 1 });
    await heading.hover();
    await width(68);
    const left = (await heading.boundingBox())!.x;
    await page.getByRole("link", { name: "Tenants", exact: true }).hover();
    await width(240);
    expect((await heading.boundingBox())!.x).toBe(left);
    await page.keyboard.press("Escape");
    await width(68);
    await page.getByRole("link", { name: "Tenants", exact: true }).focus();
    await width(240);
    await page.getByRole("button", { name: "Keep sidebar open" }).click();
    await page.reload();
    await heading.hover();
    await width(240);
    await page.getByRole("button", { name: "Collapse to icons" }).click();
    await heading.hover();
    await width(68);
  });

  await test.step("a visitor finds the site, and so do search engines", async () => {
    const visitor = await context();
    const problems: string[] = [];
    visitor.on("console", (message) => { if (message.type() === "error") problems.push(message.text()); });
    visitor.on("pageerror", (error) => problems.push(error.message));
    await visitor.goto("/");
    await expect(visitor.getByRole("heading", { level: 1 })).toBeVisible();
    for (const place of ["Hotels", "Warehouses", "Malls", "Buses"]) await expect(visitor.getByRole("heading", { name: place, exact: true })).toBeVisible();
    await expect(visitor.getByRole("img", { name: /sample data/ })).toBeVisible();
    await expect(visitor.locator('[data-feature="whatsapp"]')).toContainText("Planned");

    const map = await (await visitor.request.get("/sitemap.xml")).text();
    const paths = [...map.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => new URL(match[1]!).pathname);
    expect(paths.length).toBeGreaterThan(5);
    for (const path of paths) {
      expect((await visitor.goto(path))?.status(), path).toBe(200);
      expect(new URL((await visitor.locator('link[rel="canonical"]').getAttribute("href"))!).pathname).toBe(path);
      await expect(visitor.getByRole("heading", { level: 1 })).toHaveCount(1);
    }
    const picture = new URL((await visitor.locator('meta[property="og:image"]').getAttribute("content"))!).pathname;
    for (const file of [picture, "/favicon.svg", "/apple-touch-icon.png", "/robots.txt"]) expect((await visitor.request.get(file)).status(), file).toBe(200);
    for (const page of ["/login", "/signup", "/recover"]) {
      await visitor.goto(page);
      await expect(visitor.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
    }
    expect(problems).toEqual([]);

    expect((await visitor.goto("/no-such-page"))?.status()).toBe(404);
    await expect(visitor.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await visitor.setViewportSize({ width: 390, height: 800 });
    await visitor.getByText("Menu", { exact: true }).click();
    await visitor.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Pricing" }).click();
    await expect(visitor).toHaveURL(/\/pricing$/);
  });

  await test.step("visitors see the saved price, and the navigation opens on a phone", async () => {
    const visitor = await context();
    await visitor.goto("/pricing");
    await visitor.getByLabel("Currency").selectOption("EUR");
    await expect(visitor.locator('[data-plan="team"]')).toContainText("€90");
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(page.getByRole("link", { name: "Tenants", exact: true })).toBeHidden();
    await page.getByRole("button", { name: "Navigation" }).click();
    await page.getByRole("link", { name: "Tenants", exact: true }).click();
    await expect(page).toHaveURL(/\/app\/admin\/tenants/);
  });
});

test("an invited hotel sets up a camera, counts a recording, reads the report and deletes it", async ({ page, browser }, info) => {
  let invitation = "";

  await test.step("the administrator creates the organization", async () => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(admin.email);
    await page.getByLabel("Password").fill(admin.password);
    await submit(page, "Sign in", () => page.waitForURL("**/app", { timeout: 3_000 }));
    await page.getByRole("link", { name: "New tenant", exact: true }).click();
    await page.getByLabel("Organization name").fill("Harbour Hotel");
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
    await submit(hotel, "Create account", () => hotel.waitForURL("**/app/invites/**", { timeout: 3_000 }));
    // Hold the workspace while it loads its permissions, for the next step.
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await hotel.route(/\/api\/orgs\/[0-9a-f]{24}$/, async (route) => { await held; await route.continue(); });
    const loading = hotel.waitForRequest(/\/api\/orgs\/[0-9a-f]{24}$/);
    await hotel.getByRole("button", { name: "Accept" }).click();
    await loading;
    // A page chosen that early must still open once the permissions arrive.
    await hotel.getByRole("link", { name: "Locations and cameras", exact: true }).click();
    release();
    await expect(hotel.getByLabel("Location name")).toBeVisible();
    await expect(hotel).toHaveURL(/view=locations/);
    await hotel.unrouteAll({ behavior: "wait" });
  });

  await test.step("the sidebar uncovers the page once a view is chosen", async () => {
    const width = (pixels: number) =>
      expect.poll(async () => Math.round((await hotel.locator(".app-nav-panel").boundingBox())!.width), { timeout: 5_000 }).toBe(pixels);
    const locations = hotel.getByRole("link", { name: "Locations and cameras", exact: true });
    await hotel.getByRole("heading", { level: 1 }).hover();
    await locations.hover();
    await width(240);
    await locations.click();
    // The pointer still rests on the link.
    await width(68);
  });

  await test.step("they add a property and a camera", async () => {
    await hotel.getByLabel("Location name").fill("Harbour Hotel Lobby");
    await hotel.getByLabel("Type of place").selectOption("Hotel");
    await hotel.getByRole("button", { name: "Save location" }).click();
    await hotel.getByLabel("Camera name").fill("Front door");
    await hotel.getByRole("button", { name: "Save camera" }).click();
    await expect(hotel.getByRole("listitem").filter({ hasText: "Front door" })).toBeVisible();
  });

  await test.step("they upload yesterday's recording and it is counted", async () => {
    await hotel.getByRole("link", { name: "Dashboard", exact: true }).click();
    await expect(hotel.getByRole("heading", { name: "Get your first count" })).toBeVisible();
    await hotel.getByRole("button", { name: "Upload a recording" }).click();
    await hotel.getByLabel("Video files").setInputFiles(doorwayVideo(info.outputPath("doorway.mp4")));
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await hotel.getByLabel("Recording start").fill(`${yesterday}T12:00`);
    const [uploaded] = await Promise.all([
      hotel.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/videos")),
      hotel.getByRole("button", { name: "Upload and count" }).click(),
    ]);
    const counts = hotel.getByLabel("Estimated people counts");
    await expect(counts).toBeVisible({ timeout: 45_000 });
    await expect(counts).toContainText(/1\s*Entered|Entered\s*1/);
    await expect(counts).toContainText(/0\s*Exited|Exited\s*0/);

    // The administrator can follow that upload from the web app to the worker.
    await page.goto(`/app/admin/logs#request=${uploaded.headers()["x-request-id"]}`);
    const lines = page.getByRole("list", { name: "Log lines" }).getByRole("listitem");
    await expect(lines.filter({ hasText: "Video worker" }).filter({ hasText: "direction count completed" })).toHaveCount(1);
    await expect(lines.filter({ hasText: "Web app" }).filter({ hasText: "POST /api/orgs/" })).toHaveCount(1);
    await page.getByRole("group", { name: "Platform" }).getByRole("link", { name: "Jobs" }).click();
    await expect(page.getByRole("list", { name: "Video jobs" }).getByRole("listitem").filter({ hasText: "Count entries and exits" }).filter({ hasText: "Finished" })).not.toHaveCount(0);
    await page.getByRole("group", { name: "Platform" }).getByRole("link", { name: "Health" }).click();
    await expect(page.getByRole("list", { name: "Checks" }).getByRole("listitem").filter({ hasText: "Video worker" })).toContainText("Working");
  });

  await test.step("the daily report shows the count", async () => {
    await hotel.getByRole("link", { name: "Reports", exact: true }).click();
    await hotel.getByLabel("Dates").selectOption("yesterday");
    await expect(hotel.getByRole("row", { name: /^Harbour Hotel Lobby/ }).getByRole("cell").nth(0)).toHaveText("1");
    await expect(hotel.getByRole("row", { name: /^Harbour Hotel Lobby/ }).getByRole("cell").nth(1)).toHaveText("0");
    // A day in the report opens on the Dashboard.
    await hotel.getByRole("figure", { name: "Entries and exits by hour" }).getByRole("button", { name: /^12:00 PM: 1 entered, 0 exited/ }).click();
    await expect(hotel.getByRole("heading", { name: "Dashboard", level: 1 })).toBeVisible();
    await expect(hotel).toHaveURL(/period=\d{4}-\d{2}-\d{2}/);
    await hotel.getByLabel("Dates").selectOption("today");
  });

  const number = (label: string) => hotel.getByRole("definition").nth(["Entered", "Exited", "People inside"].indexOf(label));

  await test.step("the dashboard finds the footage, and an hour in the chart plays it", async () => {
    await hotel.getByRole("link", { name: "Dashboard", exact: true }).click();
    await expect(number("Entered")).toContainText("—");
    await hotel.getByRole("button", { name: /^Show \w+ \d+, \d{4}$/ }).click();
    await expect(number("Entered")).toContainText("1");
    await expect(number("Exited")).toContainText("0");
    await expect(hotel).toHaveURL(/period=\d{4}-\d{2}-\d{2}/);

    const player = hotel.getByLabel("Recorded footage from Front door");
    const seconds = () => player.evaluate((video: HTMLVideoElement) => video.currentTime);
    await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThan(0);
    // One Tab stop for the chart, then the arrow keys.
    const chart = hotel.getByRole("figure", { name: "Entries and exits by hour" });
    await chart.getByRole("button", { name: /^12:00 AM: 0 entered/ }).focus();
    for (let hour = 0; hour < 12; hour += 1) await hotel.keyboard.press("ArrowRight");
    await expect(chart.getByRole("button", { name: /^12:00 PM: 1 entered, 0 exited/ })).toBeFocused();
    await hotel.keyboard.press("Enter");
    await expect.poll(seconds).toBeGreaterThan(0.3);

    await player.evaluate((video: HTMLVideoElement) => video.pause());
    await hotel.getByRole("button", { name: /^Entry at 12:00:0\d PM$/ }).click();
    await expect.poll(seconds).toBeLessThan(3);
    await expect(hotel.getByText("▲ Entry", { exact: true })).toBeVisible();
    await expect(hotel.getByText(/confidence|track t\d|door-camera/i)).toHaveCount(0);

    // New data for the same recording leaves the player where it is.
    const day = new URL(hotel.url()).searchParams.get("period")!;
    await expect(hotel.getByText(/^Recorded 12:00:01/)).toBeVisible();
    await hotel.getByLabel("Dates").selectOption("custom");
    await hotel.getByLabel("First day").fill(new Date(Date.parse(day) - 6 * 86_400_000).toISOString().slice(0, 10));
    await hotel.getByRole("button", { name: "Show", exact: true }).click();
    await expect(hotel.getByRole("figure", { name: "Entries and exits by day" })).toBeVisible();
    await expect(hotel.getByText(/^Recorded 12:00:01/)).toBeVisible();
    await hotel.getByRole("figure").getByRole("button", { name: /: 1 entered, 0 exited/ }).first().click();
    await expect(chart).toBeVisible();

    // A phone shows the whole page without scrolling sideways, also after turning from a wide screen.
    const desktop = hotel.viewportSize()!;
    await hotel.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => hotel.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await hotel.setViewportSize(desktop);

    // An hour without footage says so, and a reload keeps the dates.
    await chart.getByRole("button", { name: /^3:00 AM/ }).click();
    await expect(hotel.getByText("There is no footage to play from 3:00 AM.")).toBeVisible();
    await hotel.reload();
    await expect(number("Entered")).toContainText("1");
    await hotel.getByLabel("Dates").selectOption("today");
    await expect(number("Entered")).toContainText("—");
  });

  await test.step("today's figures count new footage", async () => {
    await hotel.getByRole("button", { name: "Upload recordings" }).click();
    await hotel.getByLabel("Video files").setInputFiles(doorwayVideo(info.outputPath("today.mp4"), "today"));
    await hotel.getByLabel("Recording start").fill(`${new Date().toISOString().slice(0, 10)}T00:00`);
    await hotel.getByRole("button", { name: "Upload and count" }).click();
    await expect(hotel.getByLabel("Estimated people counts")).toHaveCount(2, { timeout: 45_000 });
    await hotel.getByRole("link", { name: "Dashboard", exact: true }).click();
    await expect(number("Entered")).toContainText("1");
    await expect(number("People inside")).toContainText("at least 1");
    await expect(number("People inside")).toContainText("Estimate at 12:00 AM");
  });

  await test.step("a recording has its own page, which older links still open", async () => {
    const review = hotel.getByRole("heading", { name: "Review recording", level: 1 });
    await hotel.getByRole("button", { name: "Open recording" }).click();
    await expect(review).toBeVisible();
    await expect(hotel.getByRole("link", { name: "Recordings", exact: true })).toHaveAttribute("aria-current", "page");
    const { searchParams } = new URL(hotel.url());
    await hotel.getByRole("button", { name: "All recordings" }).click();
    await expect(hotel.getByRole("list", { name: "Uploaded recordings" })).toBeVisible();
    await hotel.goBack();
    await expect(review).toBeVisible();
    // The main link leaves the recording.
    await hotel.getByRole("link", { name: "Recordings", exact: true }).click();
    await expect(hotel.getByRole("list", { name: "Uploaded recordings" })).toBeVisible();

    const link = `/app?org=${searchParams.get("org")}`;
    await hotel.goto(`${link}&view=review&video=${searchParams.get("video")}`);
    await expect(review).toBeVisible();
    await expect(hotel).toHaveURL(new RegExp(`video=${searchParams.get("video")}`));
    await expect(hotel.getByLabel("Recorded footage from Front door")).toBeVisible();
    await expect(hotel.getByRole("region", { name: "Count of this recording" })).toContainText(/1\s*Entered|Entered\s*1/);
    await expect(hotel.getByText(/confidence|track t\d|door-camera|yolox/i)).toHaveCount(0);
    for (const [old, title] of [["activity", "Dashboard"], ["reporting", "Reports"], ["setup", "Locations and cameras"], ["connections", "Folder sync"]]) {
      await hotel.goto(`${link}&view=${old}`);
      await expect(hotel.getByRole("heading", { name: title, level: 1 })).toBeVisible();
    }
  });

  await test.step("a superadmin finds out why a damaged clip failed, and the hotel cannot", async () => {
    await hotel.getByRole("link", { name: "Recordings", exact: true }).click();
    await hotel.getByRole("button", { name: "Upload recordings" }).click();
    await hotel.getByLabel("Video files").setInputFiles(damagedVideo(info.outputPath("damaged.mp4")));
    await hotel.getByRole("button", { name: "Upload and count" }).click();
    const failed = hotel.getByRole("list", { name: "Uploaded recordings" }).getByRole("listitem").filter({ hasText: "damaged.mp4" });
    await expect(failed).toContainText("The count did not finish.", { timeout: 45_000 });

    await page.goto("/app/admin/jobs#status=failed");
    await page.getByRole("list", { name: "Video jobs" }).getByRole("listitem").first().getByText("Count entries and exits").click();
    await page.getByRole("link", { name: "Video processing", exact: true }).last().click();
    await expect(page).toHaveURL(/\/app\/admin\/processing\/[0-9a-f]{24}$/);
    const verdict = page.getByRole("region", { name: /picture cannot be read/ });
    await expect(verdict).toContainText("Stopped at: Prepare the video");
    await expect(verdict).toContainText("Export the clip again");
    await expect(page.getByRole("list", { name: /^Stages of/ }).getByRole("listitem").filter({ hasText: "Failed" })).toHaveCount(1);
    await expect(page.getByRole("region", { name: "Input" })).toContainText("h264");
    await expect(page.getByRole("list", { name: "Log lines of this run" })).toContainText("Video worker");

    // The names and the footage open with a role, which the audit log keeps.
    await expect(page.getByText("damaged.mp4")).toHaveCount(0);
    await page.getByLabel("Reason").fill("The hotel asked about this clip");
    await page.getByRole("button", { name: "Open footage" }).click();
    await expect(page.getByText("damaged.mp4")).toBeVisible();
    await expect(page.getByRole("region", { name: "Footage" }).locator("video")).toBeVisible();

    const recording = new URL(page.url()).pathname.split("/").pop();
    expect((await hotel.request.get(`/api/admin/processing/${recording}`)).status()).toBe(403);
    expect((await hotel.request.get(`/api/admin/processing/${recording}/media`)).status()).toBe(403);
  });

  await test.step("a bus shows the words of a bus, next to the hotel's own", async () => {
    await hotel.getByRole("link", { name: "Locations and cameras", exact: true }).click();
    await hotel.getByRole("button", { name: "Add location" }).click();
    await hotel.getByLabel("Location name").fill("Shuttle 7");
    await hotel.getByLabel("Type of place").selectOption("Bus");
    await hotel.getByRole("button", { name: "Save location" }).click();
    await hotel.getByRole("button", { name: "Change Shuttle 7" }).click();
    await hotel.getByLabel("Capacity").fill("4");
    await hotel.getByRole("button", { name: "Save location" }).click();
    await expect(hotel.getByText(/^Bus · .* · holds 4$/)).toBeVisible();
    await hotel.getByRole("button", { name: "Add camera" }).click();
    await hotel.getByLabel("Camera name").fill("Front steps");
    await hotel.getByRole("combobox", { name: "Location", exact: true }).selectOption("Shuttle 7");
    await hotel.getByRole("button", { name: "Save camera" }).click();
    await expect(hotel.getByRole("listitem").filter({ hasText: "Front steps" })).toBeVisible();

    // A name another camera of this location has is refused, and the form stays open.
    await hotel.getByRole("button", { name: "Add camera" }).click();
    await hotel.getByLabel("Camera name").fill("Rear steps");
    await hotel.getByRole("combobox", { name: "Location", exact: true }).selectOption("Shuttle 7");
    await hotel.getByRole("button", { name: "Save camera" }).click();
    await hotel.getByRole("button", { name: "Rename Rear steps" }).click();
    await expect(hotel.getByLabel("New camera name")).toBeFocused();
    await hotel.getByLabel("New camera name").fill("Front steps");
    await hotel.getByRole("button", { name: "Save name" }).click();
    await expect(hotel.getByRole("alert")).toHaveText("Camera name already exists at this location");
    await hotel.getByLabel("New camera name").fill("Back steps");
    await hotel.getByRole("button", { name: "Save name" }).click();
    await expect(hotel.getByRole("button", { name: "Rename Back steps" })).toBeFocused();
    await hotel.reload();
    await expect(hotel.getByRole("listitem").filter({ hasText: "Back steps" })).toBeVisible();
    await expect(hotel.getByText("Rear steps")).toHaveCount(0);

    await hotel.getByRole("link", { name: "Recordings", exact: true }).click();
    await hotel.getByRole("button", { name: "Upload recordings" }).click();
    await hotel.getByRole("combobox", { name: "Camera" }).selectOption("Front steps");
    await hotel.getByLabel("Video files").setInputFiles(doorwayVideo(info.outputPath("bus.mp4"), "bus"));
    await hotel.getByLabel("Recording start").fill(`${new Date().toISOString().slice(0, 10)}T00:00`);
    await hotel.getByRole("button", { name: "Upload and count" }).click();
    const ride = hotel.getByRole("list", { name: "Uploaded recordings" }).getByRole("listitem").filter({ hasText: "bus.mp4" });
    await expect(ride).toContainText("Boarded", { timeout: 45_000 });

    await hotel.getByRole("link", { name: "Dashboard", exact: true }).click();
    await expect(hotel.getByRole("term").first()).toHaveText("Entered");
    await hotel.getByRole("combobox", { name: "Location", exact: true }).selectOption("Shuttle 7");
    await expect(hotel.getByRole("term")).toHaveText(["Boarded", "Got off", "On board", "Estimated average ride"]);
    await expect(hotel.getByRole("definition").nth(2)).toContainText("25% full");
    await expect(hotel.getByRole("figure", { name: "Boarding and getting off by hour" })).toBeVisible();

    await hotel.getByRole("link", { name: "Reports", exact: true }).click();
    await hotel.getByLabel("Dates").selectOption("today");
    await expect(hotel.getByRole("row", { name: /^All locations/ }).getByRole("cell").first()).toHaveText("2");
    const [file] = await Promise.all([hotel.waitForEvent("download"), hotel.getByRole("link", { name: "Download CSV" }).click()]);
    expect(file.suggestedFilename()).toMatch(/^visitspan-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(readFileSync(await file.path(), "utf8")).toMatch(/\r\nShuttle 7,Bus,[\d-]+,00:00,1,0,/);
    await hotel.getByRole("combobox", { name: "Location", exact: true }).selectOption("Shuttle 7");
    await expect(hotel.getByRole("columnheader", { name: "Boarded" }).first()).toBeVisible();
  });

  await test.step("the organization page saves a new name", async () => {
    await hotel.getByRole("link", { name: "Organization", exact: true }).click();
    await hotel.getByLabel("Organization name").fill("Harbour Hotels");
    await hotel.getByRole("button", { name: "Save name" }).click();
    await expect(hotel.getByText("Organization name saved.")).toBeVisible();
    await expect(hotel.getByTitle("Harbour Hotels")).toBeAttached();
    await hotel.getByLabel("Keep video for (days)").fill("30");
    await hotel.getByRole("button", { name: "Save settings" }).click();
    await expect(hotel.getByText("Organization settings saved.")).toBeVisible();
    await hotel.reload();
    await expect(hotel.getByLabel("Keep video for (days)")).toHaveValue("30");
  });

  await test.step("Back returns to the last view, and a reload stays on it", async () => {
    await hotel.getByRole("link", { name: "Recordings", exact: true }).click();
    await hotel.getByRole("link", { name: "Dashboard", exact: true }).click();
    await expect(hotel.getByRole("heading", { name: "Dashboard", level: 1 })).toBeVisible();
    await hotel.goBack();
    await expect(hotel.getByRole("heading", { name: "Recordings", exact: true })).toBeVisible();
    await hotel.goForward();
    await expect(hotel.getByRole("heading", { name: "Dashboard", level: 1 })).toBeVisible();
    await hotel.reload();
    await expect(hotel.getByRole("link", { name: "Dashboard", exact: true })).toHaveAttribute("aria-current", "page");
  });

  await test.step("the help icon explains the page they are on", async () => {
    const icon = hotel.getByRole("button", { name: "Help for this page" });
    const help = hotel.getByRole("dialog");
    await icon.click();
    await expect(help.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
    await hotel.keyboard.press("Escape");
    await expect(help).toBeHidden();
    await expect(icon).toBeFocused();
    await hotel.getByRole("link", { name: "Locations and cameras", exact: true }).click();
    await icon.click();
    await expect(help.getByRole("heading", { name: "Locations and cameras", exact: true })).toBeVisible();
    await help.getByRole("button", { name: "Close help" }).click();
  });

  await test.step("they invite a reviewer, then replace the lost link", async () => {
    hotel.once("dialog", (dialog) => void dialog.accept());
    await hotel.getByRole("link", { name: "Members", exact: true }).click();
    await expect(hotel.getByRole("row", { name: owner.email })).toContainText("(you)");
    await hotel.getByRole("textbox", { name: "Email" }).fill("reviewer@visitspan.test");
    await hotel.getByRole("combobox", { name: "Role", exact: true }).selectOption("reviewer");
    await hotel.getByRole("button", { name: "Create invitation" }).click();
    const link = hotel.getByRole("textbox", { name: "Invite link for reviewer@visitspan.test" });
    const first = await link.inputValue();
    await hotel.getByRole("button", { name: "Replace link for reviewer@visitspan.test" }).click();
    await expect(hotel.getByText("The old one no longer works.")).toBeVisible();
    expect(await link.inputValue()).not.toBe(first);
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
    await submit(page, "Sign in", () => page.waitForURL("**/app/admin/tenants", { timeout: 3_000 }));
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
    await submit(hotel, "Create account", () => hotel.waitForURL("**/app/invites/**", { timeout: 3_000 }));
    await hotel.getByRole("button", { name: "Accept" }).click();
    await hotel.waitForURL("**/app");
    await expect(hotel.getByRole("link", { name: "Locations and cameras", exact: true })).toBeVisible();
    await expect(hotel.getByRole("group", { name: "Platform" })).toHaveCount(0);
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
    await page.getByLabel("Online checkout").selectOption("On");
    await expect(page.getByText("Online checkout changed.")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Online checkout").locator("option:checked")).toHaveText("On");
  });

  await test.step("they see the workspace as a reviewer, until they exit", async () => {
    await page.getByRole("link", { name: "Assume role" }).click();
    await page.getByLabel("Role").selectOption("reviewer");
    await page.getByLabel("Reason").fill("Checking a question from the hotel");
    await page.getByRole("button", { name: "Assume role" }).click();
    const banner = page.getByRole("region", { name: "Assumed role" });
    await expect(banner).toContainText("Acting as Reviewer in Lakeside Hotel");
    await expect(page.getByRole("link", { name: "Recordings", exact: true })).toBeVisible();
    await expect(page.getByRole("group", { name: "Organization" })).toHaveCount(0);
    await page.getByRole("group", { name: "Platform" }).getByRole("link", { name: "Users" }).click();
    await expect(banner).toBeVisible();
    await banner.getByRole("button", { name: "Exit role" }).click();
    await expect(page.getByText("role.exit")).toBeVisible();
    await expect(banner).toHaveCount(0);
    await page.goto("/app");
    await expect(page.getByRole("heading", { name: "Choose a tenant" })).toBeVisible();
  });

  await test.step("they suspend the manager's account, and bring it back", async () => {
    await page.getByRole("group", { name: "Platform" }).getByRole("link", { name: "Users" }).click();
    await page.getByRole("searchbox", { name: "Search" }).fill(manager.email);
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByRole("row")).toHaveCount(2);
    await page.getByRole("button", { name: "Suspend" }).click();
    await expect(page.getByText(`${manager.email} is suspended and signed out.`)).toBeVisible();
    await hotel.goto("/app");
    await expect(hotel).toHaveURL(/\/login/);
    await hotel.getByLabel("Email").fill(manager.email);
    await hotel.getByLabel("Password").fill(manager.password);
    await submit(hotel, "Sign in", () => expect(hotel.getByRole("alert")).toContainText("suspended", { timeout: 2_000 }));
    await page.getByRole("link", { name: manager.name }).click();
    await expect(page.getByRole("region", { name: "Recent sign-ins" }).getByRole("listitem")).not.toHaveCount(0);
    await expect(page.getByText("user.suspend")).toBeVisible();
    await page.getByRole("button", { name: "Reactivate" }).click();
    await expect(page.getByText(`${manager.email} can sign in again.`)).toBeVisible();
    await submit(hotel, "Sign in", () => hotel.waitForURL("**/app", { timeout: 3_000 }));
    await expect(hotel.getByRole("link", { name: "Locations and cameras", exact: true })).toBeVisible();
  });

  await test.step("they find those changes on the audit page", async () => {
    await page.getByRole("link", { name: "All changes to or by this person" }).click();
    await expect(page.getByRole("searchbox", { name: "Person" })).toHaveValue(manager.email);
    const changes = page.getByRole("list", { name: "Changes" });
    await page.getByRole("combobox", { name: "Action" }).selectOption("user.suspend");
    await expect(changes.getByRole("listitem")).toHaveCount(1);
    await changes.getByText("user.suspend").click();
    await expect(changes.getByRole("row", { name: "suspendedAt" })).toBeVisible();
    await page.getByRole("button", { name: "Clear" }).click();
    await page.getByRole("searchbox", { name: "Tenant" }).fill("Lakeside");
    await page.getByRole("button", { name: "Search" }).click();
    // One: the role assumed in the other tenant is not listed.
    await expect(changes.getByText("role.assume")).toHaveCount(1);
    await expect(changes.getByText("user.suspend")).toHaveCount(0);
    await changes.getByText("role.assume").click();
    await changes.getByRole("link", { name: "Logs of this request" }).click();
    await expect(page.getByRole("list", { name: "Log lines" }).getByText("POST /api/admin/role")).toBeVisible();
  });
});
