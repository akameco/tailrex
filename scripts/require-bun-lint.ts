// Before Bun 1.5 there is no built-in `bun lint`, so the `lint` script's
// `bun lint` reruns the script itself without end.
const FIRST_BUN_WITH_LINT = "1.5.0";

if (Bun.semver.order(Bun.version, FIRST_BUN_WITH_LINT) < 0) {
  console.error(
    `bun lint needs Bun ${FIRST_BUN_WITH_LINT} or later; ${process.execPath} is ${Bun.version}.`,
  );
  process.exit(1);
}
