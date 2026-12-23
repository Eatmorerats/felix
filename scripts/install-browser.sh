#!/usr/bin/env bash
# Install the browser Felix needs for page loads and click-throughs.
#
# Runs in the Action BEFORE any pull request code. It restarts itself with only the variables
# listed below, because a step inherits everything set at job level: a list of names to REMOVE
# would miss any key an adopter calls something else.
# The version is pinned exactly, and --ignore-scripts keeps the package from running anything
# at install time.
#
# A failed install does NOT fail the job. Felix still runs and reports the browser checks as
# "did not run", which blocks VERIFIED and says why in the comment. Killing the job here would
# leave the PR with no comment at all. Set FELIX_REQUIRE_BROWSER=1 to make a failure fatal (CI
# for Felix itself does).
set -u

cd "$(dirname "$0")/.." || exit 1

if [ "${1:-}" != "--clean-env" ]; then
  keep=()
  # Tool paths, then download settings (proxy, certificates, mirrors), then what Windows needs.
  for name in \
    PATH HOME LANG TMPDIR CI PLAYWRIGHT_BROWSERS_PATH FELIX_REQUIRE_BROWSER \
    HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy NODE_EXTRA_CA_CERTS \
    NPM_CONFIG_REGISTRY npm_config_registry NPM_CONFIG_CACHE npm_config_cache PLAYWRIGHT_DOWNLOAD_HOST \
    SYSTEMROOT SystemRoot WINDIR COMSPEC PATHEXT TEMP TMP USERPROFILE APPDATA LOCALAPPDATA; do
    if [ -n "${!name:-}" ]; then keep+=("$name=${!name}"); fi
  done
  exec env -i "${keep[@]}" bash scripts/install-browser.sh --clean-env
fi

PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$PWD/.felix-browsers}"
export PLAYWRIGHT_BROWSERS_PATH

PW_VERSION="1.66.1"

# A hung download must not eat the whole job.
if command -v timeout >/dev/null 2>&1; then T="timeout 300"; else T=""; fi

fail() {
  echo "::warning::Felix could not install a browser ($1). Browser checks will be reported as not run."
  if [ "${FELIX_REQUIRE_BROWSER:-}" = "1" ]; then exit 1; fi
  exit 0
}

$T npm install --no-save --ignore-scripts --no-audit --no-fund "playwright-core@${PW_VERSION}" \
  || fail "npm install failed"

CLI="node_modules/playwright-core/cli.js"
[ -f "$CLI" ] || fail "playwright-core has no cli.js"

# --with-deps needs root for apt; fall back to a plain install where it is not allowed.
$T node "$CLI" install --with-deps --only-shell chromium \
  || $T node "$CLI" install --only-shell chromium \
  || fail "chromium download failed"

echo "Browser installed in $PLAYWRIGHT_BROWSERS_PATH"
