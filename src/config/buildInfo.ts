// Build identity injected at build time.
//
// CI overwrites this file (scripts/generate-build-info.js, run by
// .github/workflows/ci.yml before the Gradle build) with the real commit
// hash and branch of the checkout being built. The committed copy below is
// the 'unknown' fallback for local builds and for Jest/tsc, so the import
// always resolves. The About screen shows 'unknown' when the values were
// not injected.
export const APP_COMMIT = 'unknown';
export const APP_BRANCH = 'unknown';
