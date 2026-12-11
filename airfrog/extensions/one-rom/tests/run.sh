#!/usr/bin/env bash
#
# Runs onerom.test.mjs with airfrog-site's pinned Node.js, after building
# airfrog-site's setup module and test dependencies. chrome.test.mjs, which
# requires Chrome, isn't run here. Its header says how to run it.
#
# Usage: run.sh
#   AIRFROG_SITE  airfrog-site (default: ac8/airfrog-site beside one-rom-site)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ONEROM_SITE="$(cd "${HERE}/../../../.." && pwd)"
export AIRFROG_SITE="${AIRFROG_SITE:-$(cd "${ONEROM_SITE}/../ac8/airfrog-site" && pwd)}"
"${AIRFROG_SITE}/ci/build-setup.sh" >/dev/null
"${AIRFROG_SITE}/ci/test-deps.sh" >/dev/null
export PATH="$("${AIRFROG_SITE}/ci/install-node.sh"):${PATH}"
cd "${HERE}"
node --import ./hooks.mjs --test onerom.test.mjs
