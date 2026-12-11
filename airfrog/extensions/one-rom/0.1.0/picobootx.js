// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// One ROM's picobootx commands the extension sends: GET_CAPS and SERVE_SLOT.
// The layouts are usb_custom_pbx.h's in one-rom-otp's USB plugin, and the
// checks and messages are those of `onerom control select`.

import { ONE_ROM, SLOTS } from './messages.js';

/** dMagic of a One ROM command, "ONER". */
export const ONEROM_MAGIC = 0x52454e4f;
/** bCmdSize of every One ROM command. */
export const ONEROM_CMD_SIZE = 0x10;
export const ONEROM_CMD_ARGS_LEN = 16;
export const PICOBOOT_DIR_IN = 0x80;

export const ONEROM_CMD_GET_CAPS = 0x02;
export const ONEROM_CMD_SERVE_SLOT = 0x07;
export const ONEROM_CAPS_LEN = 32;
export const ONEROM_FEAT_SERVE_SLOT = 1 << 6;
/** The extension minor version SERVE_SLOT arrived in. */
export const SERVE_SLOT_EXT_MINOR = 3;

export const ONEROM_SERVE_ALLOW_MISMATCH = 1 << 0;
export const ONEROM_SERVE_ALLOW_OVERWRITE = 1 << 1;

/** PICOBOOT's dStatusCode values the extension checks. */
export const Status = Object.freeze({
    OK: 0,
    UNKNOWN_CMD: 1,
    INVALID_CMD_LENGTH: 2,
    UNKNOWN_ERROR: 8,
    INVALID_STATE: 9,
    NOT_PERMITTED: 10,
    INVALID_ARG: 11,
    BUFFER_TOO_SMALL: 12,
    PRECONDITION_NOT_MET: 13,
    INVALID_DATA: 15,
});

const STATUS_NAMES = Object.fromEntries(Object.entries(Status).map(([k, v]) => [v, k]));
const statusName = (status) => STATUS_NAMES[status] ?? SLOTS.STATUS(status);

/**
 * SERVE_SLOT's 16 argument bytes.
 * @param {number} slot - the slot as `onerom inspect slots` numbers it,
 *        plugins not counted
 * @param {{allowMismatch?: boolean, allowOverwrite?: boolean}} flags
 * @returns {Uint8Array}
 */
export function serveSlotArgs(slot, { allowMismatch = false, allowOverwrite = false } = {}) {
    if (!Number.isInteger(slot) || slot < 0 || slot > 0xff) {
        throw new RangeError(`Slot ${slot} isn't 0 to 255`);
    }
    const args = new Uint8Array(ONEROM_CMD_ARGS_LEN);
    args[0] = slot;
    args[1] = (allowMismatch ? ONEROM_SERVE_ALLOW_MISMATCH : 0) | (allowOverwrite ? ONEROM_SERVE_ALLOW_OVERWRITE : 0);
    return args;
}

/**
 * GET_CAPS's response. Fields struct_len doesn't cover, or that weren't
 * transferred, are 0.
 * @param {Uint8Array} buf
 * @returns {{structLen: number, extMajor: number, extMinor: number, features: number,
 *            numGpios: number, maxHoldMs: number}}
 */
export function decodeCaps(buf) {
    if (buf.length < 2) {
        throw new Error(ONE_ROM.UNRECOGNISED_REPLY);
    }
    const structLen = buf[0] | (buf[1] << 8);
    const usable = Math.min(structLen, buf.length);
    const u8 = (at) => (at < usable ? buf[at] : 0);
    const u32 = (at) => (at + 4 <= usable
        ? (buf[at] | (buf[at + 1] << 8) | (buf[at + 2] << 16) | (buf[at + 3] << 24)) >>> 0 : 0);
    return { structLen, extMajor: u8(2), extMinor: u8(3), features: u32(4), numGpios: u8(8), maxHoldMs: u32(12) };
}

/**
 * Whether caps has SERVE_SLOT, as `onerom control select` checks it.
 * @returns {'ok'|'plugin-too-old'|'firmware-too-old'}
 */
export function serveSlotSupport(caps) {
    if (caps.extMinor < SERVE_SLOT_EXT_MINOR) {
        return 'plugin-too-old';
    }
    return caps.features & ONEROM_FEAT_SERVE_SLOT ? 'ok' : 'firmware-too-old';
}

const TOO_OLD = [Status.UNKNOWN_CMD, Status.INVALID_CMD_LENGTH];

/**
 * Whether One ROM has SERVE_SLOT, from GET_CAPS's status and data. A USB
 * plugin that predates GET_CAPS fails it with UNKNOWN_CMD or
 * INVALID_CMD_LENGTH.
 * @param {{status: number, data: Uint8Array|null}} caps
 * @returns {'ok'|'plugin-too-old'|'firmware-too-old'|'caps-failed'}
 */
export function capsSupport({ status, data }) {
    if (status !== Status.OK) {
        return TOO_OLD.includes(status) ? 'plugin-too-old' : 'caps-failed';
    }
    return serveSlotSupport(decodeCaps(data));
}

/**
 * What a SERVE_SLOT's status means.
 * @param {number} status - dStatusCode
 * @returns {string} served, not-servable, served-differently, size-differs,
 *          one-ram-slot, firmware-too-old, plugin-too-old, in-use or failed
 */
export function serveSlotOutcome(status) {
    switch (status) {
        case Status.OK: return 'served';
        case Status.INVALID_ARG: return 'not-servable';
        case Status.PRECONDITION_NOT_MET: return 'served-differently';
        case Status.INVALID_DATA: return 'size-differs';
        case Status.BUFFER_TOO_SMALL: return 'one-ram-slot';
        case Status.NOT_PERMITTED: return 'firmware-too-old';
        case Status.INVALID_STATE: return 'in-use';
        default: return TOO_OLD.includes(status) ? 'plugin-too-old' : 'failed';
    }
}

/**
 * @param {string} outcome - from serveSlotOutcome() or capsSupport()
 * @param {number} slot
 * @param {number} [status] - dStatusCode, for failed
 * @returns {string} the outcome for display
 */
export function outcomeMessage(outcome, slot, status) {
    switch (outcome) {
        case 'served':
            return SLOTS.SERVED(slot);
        case 'not-servable':
            return SLOTS.CANNOT_SWITCH(slot, SLOTS.MISSING(slot));
        case 'served-differently':
            return SLOTS.SERVED_DIFFERENTLY(slot);
        case 'size-differs':
            return SLOTS.CANNOT_SWITCH(slot, SLOTS.SIZE_DIFFERS(slot));
        case 'one-ram-slot':
            return SLOTS.ONE_RAM_SLOT(slot);
        case 'firmware-too-old':
            return SLOTS.FIRMWARE_TOO_OLD;
        case 'plugin-too-old':
            return SLOTS.PLUGIN_TOO_OLD;
        case 'in-use':
            return SLOTS.CANNOT_SWITCH(slot, SLOTS.IN_USE);
        case 'caps-failed':
            return SLOTS.CAPS_FAILED(statusName(status));
        default:
            return SLOTS.CANNOT_SWITCH(slot, SLOTS.SWITCH_FAILED(slot, statusName(status)));
    }
}

/** Sends GET_CAPS. send is as for serveSlot(). */
export function getCaps(send) {
    return send(ONEROM_CMD_GET_CAPS | PICOBOOT_DIR_IN, ONEROM_CAPS_LEN, new Uint8Array(ONEROM_CMD_ARGS_LEN));
}

/**
 * Serves slot as `onerom control select` does: GET_CAPS, the feature
 * check, then SERVE_SLOT.
 * @param {function(number, number, Uint8Array): Promise<{status: number, data: Uint8Array|null}>} send -
 *        sends a One ROM command with its cmdId, transfer length and args
 * @param {number} slot
 * @param {{allowMismatch?: boolean, allowOverwrite?: boolean}} flags
 * @returns {Promise<{outcome: string, status: number|null}>}
 */
export async function serveSlot(send, slot, flags) {
    const args = serveSlotArgs(slot, flags);
    const caps = await getCaps(send);
    const support = capsSupport(caps);
    if (support !== 'ok') {
        return { outcome: support, status: caps.status };
    }
    const { status } = await send(ONEROM_CMD_SERVE_SLOT, 0, args);
    return { outcome: serveSlotOutcome(status), status };
}
