// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Local copies of the One ROM extension's imports from other websites, from
// AIRFROG_SITE (ac8/airfrog-site beside one-rom-site by default) and its
// ci/build-setup.sh build, PICOFLASH_DIR (picoflash beside one-rom-site by
// default), the Airfrog manifest's js_library, and one-rom-wasm downloaded
// from js/site/wasm.js's address into a directory removed when the process
// exits. A released client library or picoflash version is from
// airfrog-images or picoflash's tag, through AIRFROG_SITE's
// tests/js/chrome/harness.mjs.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** one-rom-site. */
export const SITE = new URL('../../../../', import.meta.url);
export const AIRFROG_SITE = pathToFileURL(
    `${process.env.AIRFROG_SITE ?? path.resolve(SITE.pathname, '../ac8/airfrog-site')}/`);
const PICOFLASH = pathToFileURL(`${process.env.PICOFLASH_DIR ?? path.resolve(SITE.pathname, '../picoflash')}/`);
const quoted = (file) => fs.readFileSync(new URL(file, SITE), 'utf8').match(/'(https:[^']+)'/)[1];

export const { AIRFROG_MANIFEST_URL } = await import(new URL('js/site/airfrog.js', SITE));
const { CLIENT_LIBRARIES, SETUP_MODULE } = await import(new URL('js/urls.js', AIRFROG_SITE));
const { MODELS } = await import(new URL('js/schema.js', AIRFROG_SITE));
const { releasedFile } = await import(new URL('tests/js/chrome/harness.mjs', AIRFROG_SITE));
const model = Object.values(MODELS).find(v => v.key).key;
const jsVersion = fs.readFileSync(new URL('js/js-version', AIRFROG_SITE), 'utf8').trim();
/** The Airfrog manifest, with only the field the extension reads. */
export const AIRFROG_MANIFEST = { js_library: CLIENT_LIBRARIES };
export const ONEROM_WASM_URL = quoted('js/site/wasm.js');
const wasmDir = pathToFileURL(`${fs.mkdtempSync(path.join(os.tmpdir(), 'one-rom-wasm-'))}/`);
process.on('exit', () => fs.rmSync(wasmDir, { recursive: true, force: true }));
for (const file of ['onerom_wasm.js', 'onerom_wasm_bg.wasm']) {
    const response = await fetch(new URL(file, ONEROM_WASM_URL));
    if (!response.ok) {
        throw new Error(`${response.url}: HTTP ${response.status}`);
    }
    fs.writeFileSync(new URL(file, wasmDir), Buffer.from(await response.arrayBuffer()));
}
export const ONEROM_WASM_FILE = new URL('onerom_wasm_bg.wasm', wasmDir);

/** PREFIX and its released directory, or CURRENT when that version isn't released. */
function release(prefix, current) {
    const { hostname, pathname } = new URL(prefix);
    const dir = releasedFile(hostname, pathname, fileURLToPath(PICOFLASH));
    return [prefix, dir ? pathToFileURL(`${dir}/`) : current];
}

/** URL prefixes, or whole URLs, and the local directories or files that replace them. */
export const LOCAL = [
    release(`${CLIENT_LIBRARIES}v${jsVersion}/`, new URL('js/', AIRFROG_SITE)),
    [SETUP_MODULE.replace('{model}', model).replace('{release}', '0.2.0'), new URL('build/setup/setup.js', AIRFROG_SITE)],
    release('https://picoflash.org/releases/v0.2.0/pkg/', new URL('pkg/', PICOFLASH)),
    [new URL('./', ONEROM_WASM_URL).href, wasmDir],
];
