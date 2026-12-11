// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// One ROM is used by one control at a time. While a control uses it, every
// control that uses One ROM is greyed out, over USB and over Airfrog.
//
// A control adds its elements with addOneRomControl() and runs its operation
// with useOneRom() from its click handler. Call useOneRom() only in a click
// handler, never in a function that other code reuses (connectAndRead(),
// connectWifi() and the like). useOneRom() throws when it is called during
// another use.

/** @type {Array<{elements: Array<HTMLElement>, ready: function(): boolean}>} */
const controls = [];
let inUse = false;

/**
 * Greys out each control's elements while One ROM is in use or the control
 * isn't ready.
 */
export function update() {
    for (const { elements, ready } of controls) {
        const disabled = inUse || !ready();
        elements.forEach(element => { element.disabled = disabled; });
    }
}

/**
 * Adds a control that uses One ROM.
 * @param {Iterable<HTMLElement>} elements - greyed out together
 * @param {function(): boolean} [ready] - whether the control can be used
 *        while One ROM isn't in use, for example Program with a file chosen
 */
export function addOneRomControl(elements, ready = () => true) {
    controls.push({ elements: [...elements], ready });
    update();
}

/**
 * Runs operation as the one use of One ROM. Every control is greyed out from
 * the start until operation ends, however it ends.
 * @param {function(): Promise<*>} operation
 * @returns {Promise<*>} operation's result
 * @throws {Error} while One ROM is in use, which only a mistake in One ROM
 *         Web's code can cause
 */
export async function useOneRom(operation) {
    if (inUse) {
        throw new Error('useOneRom() called while One ROM is in use');
    }
    inUse = true;
    update();
    try {
        return await operation();
    } finally {
        inUse = false;
        update();
    }
}
