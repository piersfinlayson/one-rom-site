// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Resolves the One ROM extension's imports in Node.js to one-rom-site's
// /js/site/ files and local.mjs's local copies, and fetches local.mjs's
// Airfrog manifest in place of the published one. fetch() also reads files.
// Usage:
// node --import ./hooks.mjs ...

import fs from 'node:fs';
import { registerHooks } from 'node:module';
import {
    AIRFROG_MANIFEST, AIRFROG_MANIFEST_URL, AIRFROG_SITE, LOCAL, ONEROM_WASM_FILE, ONEROM_WASM_URL, SITE,
} from './local.mjs';

globalThis.AIRFROG_SITE = AIRFROG_SITE;
globalThis.ONEROM_WASM_URL = ONEROM_WASM_URL;
globalThis.ONEROM_WASM_FILE = ONEROM_WASM_FILE;

const nodeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === AIRFROG_MANIFEST_URL) {
        return Response.json(AIRFROG_MANIFEST);
    }
    return url.startsWith('file:') ? new Response(fs.readFileSync(new URL(url))) : nodeFetch(input, init);
};

registerHooks({
    resolve(specifier, context, next) {
        if (specifier.startsWith('/js/site/')) {
            return { url: new URL(specifier.slice(1), SITE).href, shortCircuit: true };
        }
        for (const [prefix, local] of LOCAL) {
            if (specifier.startsWith(prefix)) {
                return { url: new URL(specifier.slice(prefix.length), local).href, shortCircuit: true };
            }
        }
        return next(specifier, context);
    },
});
