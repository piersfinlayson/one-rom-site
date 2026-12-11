// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// one-rom-wasm, the version One ROM Web uses.

import { ONEROM_WASM_URL, loadWasm } from '/js/site/wasm.js';
import { ONE_ROM } from './messages.js';

let ready = null;

/** @returns {Promise<object>} one-rom-wasm, instantiated once */
export function loadLibrary() {
    if (!ready) {
        ready = loadWasm().catch((e) => {
            console.warn(`one-rom-wasm: ${e.message}`);
            ready = null;
            throw new Error(e.timedOut ? ONE_ROM.LIBRARY_TIMED_OUT(ONEROM_WASM_URL)
                : ONE_ROM.LIBRARY_MISSING(ONEROM_WASM_URL));
        });
    }
    return ready;
}
