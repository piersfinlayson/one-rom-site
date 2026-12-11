// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

import { fetchWithin, importWithin } from './download.js';

export const ONEROM_WASM_URL = 'https://wasm.onerom.org/releases/v0.6.3/pkg/onerom_wasm.js';
//export const ONEROM_WASM_URL = 'http://localhost:8000/pkg/onerom_wasm.js';

/**
 * Imports one-rom-wasm and instantiates it, which a page does once.
 * @returns {Promise<object>} the module
 */
export async function loadWasm() {
    const onerom = await importWithin(ONEROM_WASM_URL);
    const url = import.meta.resolve(new URL('onerom_wasm_bg.wasm', ONEROM_WASM_URL).href);
    const response = await fetchWithin(url);
    if (!response.ok) throw new Error(`Failed to fetch ${url} (HTTP ${response.status})`);
    await onerom.default({ module_or_path: await response.arrayBuffer() });
    return onerom;
}
