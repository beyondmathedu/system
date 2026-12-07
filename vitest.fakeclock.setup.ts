import { afterAll, beforeAll, vi } from "vitest";

/**
 * Optional fake-clock harness for time-bomb regression checks.
 *
 * Enabled only when `FAKE_NOW_ISO` is set (e.g. `FAKE_NOW_ISO=2027-09-01 npx vitest run
 * --config vitest.fakeclock.config.ts`). The default `vitest.config.ts` does not load this
 * file, so the normal test run is unaffected.
 *
 * Faking only `Date` keeps timers real, so async code still behaves normally.
 */
const FAKE = process.env.FAKE_NOW_ISO;

beforeAll(() => {
  if (!FAKE) return;
  const fake = new Date(`${FAKE}T12:00:00+08:00`).getTime();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(fake);
});

afterAll(() => {
  if (!FAKE) return;
  vi.useRealTimers();
});
