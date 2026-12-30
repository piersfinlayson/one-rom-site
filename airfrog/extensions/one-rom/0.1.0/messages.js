// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The texts the One ROM extension displays. Texts the Airfrog UI also
// displays are the client library's, in deps.js.

export const ONE_ROM = {
    /** The pill while Airfrog identifies the target. */
    IDENTIFYING: 'Identifying',
    /** The tab's content while the target runs other firmware. */
    NOT_FOUND: 'One ROM not found.',
    NO_RESPONSE: 'This One ROM cannot be managed via Airfrog. For Airfrog support One ROM must be configured with SEL_A and SEL_B reserved.',
    READING: 'Reading One ROM…',
    LIBRARY_MISSING: (url) => `One ROM library missing (${url}). Reload the page.`,
    /** The library's download received nothing in time. */
    LIBRARY_TIMED_OUT: (url) => `One ROM library missing (${url}, timed out). Reload the page.`,
    RAM_NOT_READABLE: 'One ROM not running. RAM not readable.',
    /** With one-rom-wasm's parse errors. */
    DAMAGED: (errors) => `One ROM firmware corrupt. ${errors}`,
    NOT_READABLE: 'One ROM firmware not readable.',
    UNRECOGNISED_REPLY: 'Invalid reply from One ROM.',
    /** Links to One ROM Web after a message. */
    REPROGRAM: 'Reprogram One ROM',
    UPDATE_FIRMWARE: 'Update One ROM firmware',
    STOP: 'Stop',
    RUN: 'Run',
    REFRESH: 'Refresh',
    STOPPING: 'Stopping One ROM…',
    STARTING: 'Starting One ROM…',
    STOP_FAILED: 'Failed to stop One ROM.',
    START_FAILED: 'Failed to start One ROM.',
};

export const SLOTS = {
    TITLE: 'Slots',
    NO_SLOTS: 'No ROM slots.',
    NOT_READ: 'Not read.',
    /** The note under the slots while One ROM is stopped. */
    STOPPED_NOTE: 'Slots can be switched while One ROM runs.',
    /** The mark on the slot being served. */
    SERVING: 'Serving',
    /** A slot's button. */
    SERVE: 'Serve',
    SWITCHING: (slot) => `Switching to slot ${slot}…`,
    /** A switch's result. */
    SERVED: (slot) => `Serving slot ${slot}.`,
    /** A slot switch failure: the slot, then the reason. */
    CANNOT_SWITCH: (slot, reason) => `Cannot switch to slot ${slot}: ${reason}`,
    /** CANNOT_SWITCH's reason. */
    MISSING: (slot) => `Slot ${slot} missing or a plugin.`,
    /** CANNOT_SWITCH's reason. */
    SIZE_DIFFERS: (slot) => `Slot ${slot}'s size differs from the booted slot's.`,
    /** CANNOT_SWITCH's reason. */
    IN_USE: 'One ROM in use over another connection.',
    /** CANNOT_SWITCH's reason. */
    SWITCH_FAILED: (slot, status) => `Slot ${slot} switch failed (${status}).`,
    SERVED_DIFFERENTLY: (slot) => `Slot ${slot}'s ROM settings differ from the slot One ROM booted with. Continue?`,
    ONE_RAM_SLOT: (slot) => `Serving slot ${slot} copies it over the ROM being served. During the copy One ROM will serve a mix of the old and new ROMs. Continue?`,
    FIRMWARE_TOO_OLD: 'Live slot switch not supported.',
    PLUGIN_TOO_OLD: 'Live slot switch not supported by One ROM.',
    CAPS_FAILED: (status) => `Failed to read One ROM (capabilities: ${status}).`,
    /** A PICOBOOT status without a name, by its number. */
    STATUS: (status) => `status ${status}`,
};
