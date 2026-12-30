// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// One ROM through Airfrog's PICOBOOT services: reading its firmware and
// slots, its picobootx commands and rebooting it. Reads follow one-rom-site's
// readAndParseDevice() and reboots follow `onerom control reboot`.

import {
    FLASH_START, Picoboot, PicobootCmd, Target, TransportError,
} from 'https://picoflash.org/releases/v0.2.0/pkg/index.js';
import { AirfrogTarget, Firmware, Operation, Service, mcuName } from './deps.js';
import { ONE_ROM } from './messages.js';
import { ONEROM_CMD_SIZE, ONEROM_MAGIC, Status } from './picobootx.js';

/** Flash read first: the firmware and its metadata. */
const FIRST_READ = 65536;
/** How long a reboot waits for Airfrog to find One ROM in its new state. */
const REBOOT_WAIT_MS = 5000;
const RESET_TIMEOUT_MS = 35000;
const CLAIM_TIMEOUT_MS = 5000;
/** How long a read the page starts waits for the target to be free. */
export const BUSY_WAIT_MS = 5000;
/** The time between its claims. */
const BUSY_RETRY_MS = 250;

/** REBOOT2's flags and BOOTSEL's p0, RP2350 datasheet 5.4.8.24. */
const REBOOT_TYPE_NORMAL = 0x0000;
const REBOOT_TYPE_BOOTSEL = 0x0002;
const BOOTSEL_DISABLE_MSD = 0x0001;
const REBOOT_DELAY_MS = 10;

/**
 * Where Airfrog reaches One ROM, from TARGET.
 * @param {import('./deps.js').TargetInfo} target
 * @returns {'running'|'bootloader'|null} running when its firmware's
 *          PICOBOOT is offered, bootloader when the RP2350 boot ROM's is
 */
export function reached(target) {
    if (!target.identified()) {
        return null;
    }
    if (target.supports(Service.PICOBOOT_ORICP, Operation.PICOBOOT_ORICP_COMMAND)) {
        return 'running';
    }
    if (target.supports(Service.PICOBOOT_RP2350_SWD, Operation.PICOBOOT_RP2350_SWD_COMMAND)) {
        return 'bootloader';
    }
    return null;
}

/** AirfrogTarget with One ROM's MCU, which a firmware's PICOBOOT doesn't report. */
class OneRomTarget extends AirfrogTarget {
    #mcu;

    constructor(airfrog, mcu) {
        super(airfrog, { Operation, Service });
        this.#mcu = mcu;
    }

    getTarget() {
        return new Target(this.#mcu);
    }
}

/** One ROM's MCU: the RP2040 when TARGETID identifies it, otherwise the RP2350. */
function mcuOf(target) {
    return mcuName(target.targetid) === 'RP2040' ? 'RP2040' : 'RP2350';
}

/** Claims the target, trying again for up to waitMs while another connection holds it. */
async function claimWhenFree(airfrog, waitMs) {
    const end = Date.now() + waitMs;
    for (;;) {
        try {
            await airfrog.claim(CLAIM_TIMEOUT_MS);
            return;
        } catch (e) {
            if (e.code !== 'BUSY' || Date.now() >= end) {
                throw e;
            }
        }
        await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
    }
}

/**
 * Opens picoflash on One ROM through Airfrog, claiming the target, runs fn
 * and releases the claim.
 * @template T
 * @param {import('./deps.js').Airfrog} airfrog
 * @param {function(Picoboot): Promise<T>} fn
 * @param {number} [waitMs] - how long to wait for a target in use
 * @returns {Promise<T>}
 */
export async function withPicoboot(airfrog, fn, waitMs = 0) {
    await claimWhenFree(airfrog, waitMs);
    try {
        const picoboot = Picoboot.fromTransport(new OneRomTarget(airfrog, mcuOf(airfrog.getTarget())));
        await picoboot.connect();
        try {
            return await fn(picoboot);
        } finally {
            await picoboot.disconnect();
        }
    } finally {
        airfrog.release();
    }
}

/**
 * Reads One ROM's firmware and parses it with one-rom-wasm's
 * parse_firmware. RAM is read only while One ROM runs, as one-rom-site does.
 * @param {Picoboot} picoboot
 * @param {boolean} running
 * @param {Function} parse - one-rom-wasm's parse_firmware
 * @returns {Promise<object>} parse_firmware's DeviceSummary
 */
export async function readDevice(picoboot, running, parse) {
    const connection = picoboot.getConnection();
    // A flash or RAM read can leave the interface needing a reset before OTP.
    let resetBeforeOtp = true;
    const read = async (addr, len) => {
        resetBeforeOtp = true;
        return picoboot.flashRead(addr, len);
    };
    const readCb = running ? read : () => Promise.reject(new Error(ONE_ROM.RAM_NOT_READABLE));
    const otpCb = async (row, count, ecc) => {
        if (resetBeforeOtp) {
            await connection.resetInterface();
            resetBeforeOtp = false;
        }
        return connection.otpRead(row, count, ecc);
    };
    let summary = await parse(await read(FLASH_START, FIRST_READ), readCb, otpCb);
    // Firmware before v0.5.0 is parsed from the whole flash.
    if (summary.full_reread_size) {
        summary = await parse(await read(FLASH_START, summary.full_reread_size), readCb, otpCb);
    }
    return summary;
}

/**
 * Sends one of One ROM's picobootx commands.
 * @param {import('https://picoflash.org/releases/v0.2.0/pkg/index.js').Connection} connection
 * @param {number} cmdId
 * @param {number} transferLen - IN data bytes
 * @param {Uint8Array} args - 16 bytes
 * @returns {Promise<{status: number, data: Uint8Array|null}>} a status One
 *          ROM rejects the command with doesn't throw
 */
export async function oneRomCommand(connection, cmdId, transferLen, args) {
    const cmd = new PicobootCmd(cmdId, ONEROM_CMD_SIZE, transferLen, args);
    cmd.magic = ONEROM_MAGIC;
    await connection.resetInterface();
    try {
        return { status: Status.OK, data: await connection.sendCmd(cmd, null) };
    } catch (e) {
        if (e.status) {
            return { status: e.status.getStatusCode(), data: null };
        }
        throw e;
    }
}

/**
 * Reboots One ROM into its bootloader or its firmware and waits for Airfrog
 * to find it there. With a PICOBOOT service it sends REBOOT2. Otherwise it
 * resets One ROM with Airfrog's RESET service, whose pins and timings are
 * the firmware rules'.
 * @param {import('./deps.js').Airfrog} airfrog
 * @param {'bootloader'|'running'} want
 * @returns {Promise<void>}
 */
export async function reboot(airfrog, want) {
    let unacknowledged = null;
    if (reached(airfrog.getTarget())) {
        try {
            await withPicoboot(airfrog, (picoboot) => want === 'bootloader'
                ? picoboot.getConnection().rebootRp2350(REBOOT_TYPE_BOOTSEL, BOOTSEL_DISABLE_MSD, 0, REBOOT_DELAY_MS)
                : picoboot.getConnection().rebootRp2350(REBOOT_TYPE_NORMAL, 0, 0, REBOOT_DELAY_MS));
        } catch (e) {
            // One ROM can reset before Airfrog reads its acknowledgement.
            if (!(e instanceof TransportError)) {
                throw e;
            }
            unacknowledged = e;
        }
    } else if (want === 'bootloader') {
        if (!airfrog.getTarget().supports(Service.RESET, Operation.RESET_RESET_BOOT)) {
            throw new Error('RESET_BOOT not available.');
        }
        await airfrog.resetBoot();
    } else {
        if (!airfrog.getTarget().supports(Service.RESET, Operation.RESET_RESET)) {
            throw new Error('RESET not available.');
        }
        await airfrog.claim(CLAIM_TIMEOUT_MS);
        try {
            await airfrog.targetCmd(Service.RESET, Operation.RESET_RESET, new Uint8Array(0), RESET_TIMEOUT_MS);
        } finally {
            airfrog.release();
        }
    }

    if (await waitFor(airfrog, want)) {
        return;
    }
    if (unacknowledged) {
        throw unacknowledged;
    }
    throw new Error(want === 'running' ? 'One ROM not found running.' : 'One ROM not found in its bootloader.');
}

/** Whether Airfrog finds One ROM in want within REBOOT_WAIT_MS. */
async function waitFor(airfrog, want) {
    // A One ROM without its USB plugin runs without PICOBOOT_ORICP.
    const runs = (t) => t.identified() && t.firmware === Firmware.ONE_ROM && t.running();
    const found = () => airfrog.waitForTarget(REBOOT_WAIT_MS, t => reached(t) === want
        || (want === 'running' && runs(t)));
    if (await found()) {
        return true;
    }
    // Airfrog finds a One ROM built with SWD disabled only through an
    // IDENTIFY that lists it.
    if (want === 'running') {
        await airfrog.identify(0, [Firmware.ONE_ROM]);
        return Boolean(await found());
    }
    return false;
}
