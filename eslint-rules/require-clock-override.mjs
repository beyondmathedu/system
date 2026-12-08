/**
 * ESLint rule: time-dependent grade helpers must be called with an explicit
 * `todayOverride` in test files.
 *
 * The grade-promotion logic (see `src/lib/inferStudentGrade.ts`) rolls a
 * student's form back/forward across the 1 Sept academic-year boundary using
 * the real clock. A test that calls these helpers without pinning "today"
 * silently depends on when CI happens to run, and breaks the day the calendar
 * rolls past the boundary.
 *
 * This rule only applies to `*.test.ts` — production code must keep using the
 * real clock.
 */

/** Functions whose clock override is the Nth positional argument. */
const POSITIONAL_OVERRIDE_INDEX = {
  inferGradeAtSheetEnd: 4, // (currentGrade, sheetYear, sheetMonth, heldBackYears, todayOverride)
  inferGradeOnDate: 3, // (currentGrade, dateIso, heldBackYears, todayOverride)
  gradeForFeePricing: 6, // (..., heldBackYears, historyByAcademicYear, todayOverride)
};

/** Functions whose clock override is an object property. */
const OBJECT_OVERRIDE_FUNCTIONS = new Set([
  "getStudentGradeForMonth",
  "getStudentGradeForDate",
  "getCurrentStudentGrade",
  "isStudentInactiveOnDate",
  "getInactiveMonthGapsInYear",
  "getInactiveMonthGapsInYearFromPeriods",
  "makeStudentInactiveDateChecker",
  "makeStudentInactiveDateCheckerFromPeriods",
]);

function isUndefinedIdentifier(node) {
  return (
    node.type === "Identifier" &&
    (node.name === "undefined" || node.name === "null")
  );
}

/** @type {import("eslint").Rule.RuleModule} */
export const requireClockOverride = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require an explicit todayOverride for clock-dependent grade helpers in test files",
      recommended: true,
    },
    schema: [],
    messages: {
      missing:
        "`{{name}}` depends on the real clock (1 Sept promotion boundary). Pass an explicit `todayOverride` so the test does not break when the calendar rolls over.",
    },
  },
  create(context) {
    const filename = context.filename ?? "";
    if (!/\.test\.ts$/.test(filename)) return {};

    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== "Identifier") return;
        const name = callee.name;
        const args = node.arguments;

        const positionalIndex = POSITIONAL_OVERRIDE_INDEX[name];
        if (positionalIndex != null) {
          const arg = args[positionalIndex];
          // An explicit `null`/`undefined` still falls back to the real clock.
          if (arg == null || isUndefinedIdentifier(arg)) {
            context.report({ node: callee, messageId: "missing", data: { name } });
          }
          return;
        }

        if (!OBJECT_OVERRIDE_FUNCTIONS.has(name)) return;

        const first = args[0];
        if (first?.type !== "ObjectExpression") {
          // Unknown call shape — do not guess.
          return;
        }
        const hasOverride = first.properties.some((prop) => {
          if (prop.type !== "Property" || prop.computed) return false;
          const key = prop.key;
          if (key.type !== "Identifier" || key.name !== "todayOverride") return false;
          // `todayOverride: undefined` does not pin anything.
          return !isUndefinedIdentifier(prop.value);
        });
        if (!hasOverride) {
          context.report({ node: callee, messageId: "missing", data: { name } });
        }
      },
    };
  },
};
