// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

// playwright.config.ts reads the environment when it is loaded: load it fresh for each case.
async function load(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  return (await import("../playwright.config")).default;
}
afterEach(() => vi.unstubAllEnvs());

describe("Playwright configuration", () => {
  it("runs the demo suite against its own dev server by default", async () => {
    const config = await load({ ADMIN_E2E_LIVE: undefined, ADMIN_E2E_PILOT: undefined, ADMIN_E2E_IDENTITY: undefined, ADMIN_E2E_JOURNEY: undefined });
    expect(config.use?.baseURL).toBe("http://127.0.0.1:3110/admin");
    expect(config.projects?.[0].use?.video).toBeUndefined();
    expect(config.webServer).toMatchObject({ command: "npm run dev -- --port 3110" });
    expect(config.testMatch).toBeUndefined();
    expect(config.globalTeardown).toBeUndefined();
  });

  it("in a live staging run archives the orders the live seed created, after the run, even a failed one", async () => {
    const config = await load({ ADMIN_E2E_LIVE: "1", ADMIN_E2E_PILOT: undefined, ADMIN_E2E_IDENTITY: undefined });
    expect(config.globalTeardown).toBe("./e2e/live/teardown.mjs");
  });

  it("in pilot mode runs only the pilot spec against the given origin, with no dev server", async () => {
    const config = await load({ ADMIN_E2E_PILOT: "1", ADMIN_E2E_IDENTITY: undefined, ADMIN_E2E_JOURNEY: undefined, ADMIN_PILOT_BASE_URL: "https://staging.example.test", ADMIN_LIVE_BASE_PATH: "/admin-staging" });
    expect(config.webServer).toBeUndefined();
    expect(config.use?.baseURL).toBe("https://staging.example.test");
    expect(config.testMatch).toBe("live/pilot.spec.ts");
    expect(config.globalTeardown).toBe("./e2e/live/pilot-teardown.mjs");
  });

  it("in identity mode runs only the identity spec against the given origin, with no dev server", async () => {
    const config = await load({ ADMIN_E2E_PILOT: undefined, ADMIN_E2E_IDENTITY: "1", ADMIN_PILOT_BASE_URL: "https://staging.example.test", ADMIN_LIVE_BASE_PATH: "/admin-staging" });
    expect(config.webServer).toBeUndefined();
    expect(config.use?.baseURL).toBe("https://staging.example.test");
    expect(config.testMatch).toBe("live/identity.spec.ts");
  });

  it("in journey mode runs only the journey spec against the given origin, with no dev server, at 1440x900 with video", async () => {
    const config = await load({ ADMIN_E2E_JOURNEY: "1", ADMIN_E2E_PILOT: undefined, ADMIN_E2E_IDENTITY: undefined, ADMIN_PILOT_BASE_URL: "https://staging.example.test", ADMIN_LIVE_BASE_PATH: "/admin-staging" });
    expect(config.webServer).toBeUndefined();
    expect(config.use?.baseURL).toBe("https://staging.example.test");
    expect(config.testMatch).toBe("live/journey.spec.ts");
    expect(config.globalSetup).toBe("./e2e/live/journey-setup.mjs");
    expect(config.globalTeardown).toBe("./e2e/live/journey-teardown.mjs");
    expect(config.workers).toBe(1);
    expect(config.projects?.[0].use).toMatchObject({ video: "on", viewport: { width: 1440, height: 900 } });
  });

  it("refuses a live run that would drive the production Admin, or names no base path", async () => {
    const live = { ADMIN_E2E_PILOT: undefined, ADMIN_E2E_JOURNEY: undefined, ADMIN_E2E_IDENTITY: "1", ADMIN_JOURNEY_BASE_PATH: undefined };
    await expect(load({ ...live, ADMIN_PILOT_BASE_URL: "https://lipids.example.test", ADMIN_LIVE_BASE_PATH: "/admin" })).rejects.toThrow(/production Admin/);
    await expect(load({ ...live, ADMIN_PILOT_BASE_URL: "https://lipids.example.test", ADMIN_LIVE_BASE_PATH: "/admin/" })).rejects.toThrow(/production Admin/);
    await expect(load({ ...live, ADMIN_PILOT_BASE_URL: "https://lipids.example.test", ADMIN_LIVE_BASE_PATH: undefined })).rejects.toThrow(/ADMIN_LIVE_BASE_PATH/);
    await expect(load({ ...live, ADMIN_PILOT_BASE_URL: undefined, ADMIN_LIVE_BASE_PATH: "/admin-staging" })).rejects.toThrow(/ADMIN_PILOT_BASE_URL/);
    await expect(load({ ...live, ADMIN_E2E_IDENTITY: undefined, ADMIN_E2E_JOURNEY: "1", ADMIN_PILOT_BASE_URL: "https://lipids.example.test", ADMIN_LIVE_BASE_PATH: undefined, ADMIN_JOURNEY_BASE_PATH: "/admin" }))
      .rejects.toThrow(/production Admin/);
    // A local stack may serve /admin; the demo suite is not a live run and needs none of this.
    expect((await load({ ...live, ADMIN_PILOT_BASE_URL: "http://127.0.0.1:3981", ADMIN_LIVE_BASE_PATH: "/admin" })).testMatch).toBe("live/identity.spec.ts");
    expect((await load({ ...live, ADMIN_E2E_IDENTITY: undefined, ADMIN_PILOT_BASE_URL: undefined, ADMIN_LIVE_BASE_PATH: undefined })).testMatch).toBeUndefined();
  });

  it("uses an installed Chromium for a live run when ADMIN_E2E_CHROMIUM names one", async () => {
    const config = await load({ ADMIN_E2E_PILOT: undefined, ADMIN_E2E_IDENTITY: "1", ADMIN_PILOT_BASE_URL: "https://staging.example.test", ADMIN_LIVE_BASE_PATH: "/admin-staging", ADMIN_E2E_CHROMIUM: "/opt/chromium/chrome" });
    expect(config.use?.launchOptions).toEqual({ executablePath: "/opt/chromium/chrome" });
  });

  it("keeps the pilot and identity modes as they were when the journey flag is also set", async () => {
    const config = await load({ ADMIN_E2E_JOURNEY: "1", ADMIN_E2E_PILOT: "1", ADMIN_E2E_IDENTITY: undefined, ADMIN_PILOT_BASE_URL: "https://staging.example.test", ADMIN_LIVE_BASE_PATH: "/admin-staging" });
    expect(config.testMatch).toBe("live/pilot.spec.ts");
    expect(config.globalTeardown).toBe("./e2e/live/pilot-teardown.mjs");
    expect(config.projects?.[0].use?.video).toBeUndefined();
  });
});
