import { afterAll, beforeAll, vi } from "vitest";

/**
 * Optional fake-clock harness for time-bomb regression checks.
 *
 * Enabled only when `FAKE_NOW_ISO` is set:
 *   FAKE_NOW_ISO=2027-09-01 npm run test:fakeclock
 *
 * The default `vitest.config.ts` does NOT load this file, so the normal test
 * run is unaffected. CI runs it across several dates (see .github/workflows/ci.yml)
 * so that tests depending on the academic-year promotion boundary (1 Sept) fail
 * at PR time instead of silently breaking once the calendar rolls over.
 *
 * Faking only `Date` keeps timers real, so async code still behaves normally.
 */
const FAKE = process.env.FAKE_NOW_ISO?.trim();

if (FAKE) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(FAKE)) {
    throw new Error(
      `FAKE_NOW_ISO must be YYYY-MM-DD (got "${FAKE}"). Example: FAKE_NOW_ISO=2027-09-01`,
    );
  }
  const parsed = Date.parse(`${FAKE}T12:00:00+08:00`);
  if (!Number.isFinite(parsed)) {
    throw new Error(`FAKE_NOW_ISO is not a valid date: "${FAKE}"`);
  }
}

beforeAll(() => {
  if (!FAKE) return;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse(`${FAKE}T12:00:00+08:00`));
});

afterAll(() => {
  if (!FAKE) return;
  vi.useRealTimers();
});
