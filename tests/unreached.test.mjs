// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Tests js/prog/unifiedProgrammer.js with a fake Airfrog.
//
// Usage: node --test 'tests/*.test.mjs'

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const NOT_RESPONDING = 'One ROM not responding. Press Stop to restart it in its bootloader.';
const NOT_MANAGEABLE = 'This One ROM cannot be managed via Airfrog. For Airfrog support One ROM must be configured with SEL_A and SEL_B reserved.';

const Firmware = { NONE: 0, ONE_ROM: 1 };
const Service = { PICOBOOT_ORICP: 'oricp', PICOBOOT_RP2350_SWD: 'swd', RESET: 'reset' };
const Operation = { PICOBOOT_ORICP_COMMAND: 'c', PICOBOOT_RP2350_SWD_COMMAND: 'c', RESET_RESET_BOOT: 'b' };

const target = ({ identified = true, firmware = Firmware.ONE_ROM, running = false, service = null } = {}) => ({
    identified: () => identified,
    firmware,
    running: () => running,
    supports: (s) => s === service,
});

const runningUnreached = target({ running: true });
const noResponse = target();
const unidentified = target({ identified: false, firmware: Firmware.NONE });
const otherFirmware = target({ firmware: Firmware.NONE, running: true });
const reached = target({ running: true, service: Service.PICOBOOT_ORICP });
const stopped = target({ service: Service.PICOBOOT_RP2350_SWD });

// Creates a UnifiedProgrammer connected to a fake Airfrog. Airfrog reports
// afterReboot once One ROM has rebooted.
function programmer(beforeReboot, afterReboot = beforeReboot) {
    let current = beforeReboot;
    const picoboot = {
        timeouts: {},
        setTimeouts() {},
        async connect() {},
        async disconnect() {},
        async rebootRp2350() { current = afterReboot; },
    };
    const window = {
        AirfrogModules: {
            Firmware, Service, Operation,
            AirfrogTarget: class { getTarget() {} },
        },
        Picoboot: { fromTransport: () => picoboot },
        PicobootTarget: class {},
    };
    const context = vm.createContext({
        window, console: { log() {} }, setInterval, clearInterval, dfuProgressHandler() {},
    });
    vm.runInContext(
        fs.readFileSync(new URL('../js/prog/unifiedProgrammer.js', import.meta.url), 'utf8') +
        '\nglobalThis.UnifiedProgrammer = UnifiedProgrammer;', context);
    const dfu = new context.UnifiedProgrammer();
    dfu.airfrog = {
        getTarget: () => current,
        waitForTarget: async (ms, ready) => ready(current) ? current : null,
        async identify() {},
        async claim() {},
        async resetPins() { current = afterReboot; },
    };
    return dfu;
}

for (const [name, found, text] of [
    ['One ROM without Airfrog support', runningUnreached, NOT_MANAGEABLE],
    ['One ROM not responding', noResponse, NOT_RESPONDING],
    ['One ROM not identified', unidentified, NOT_RESPONDING],
    ['Other firmware', otherFirmware, NOT_RESPONDING],
]) {
    test(name, async () => {
        const dfu = programmer(found);
        await dfu.connect();
        assert.equal(dfu.isUnreachable(), true);
        assert.equal(dfu.unreachedText(), text);
        await assert.rejects(dfu.upload(4), { message: text });
    });
}

test('One ROM with Airfrog support', async () => {
    const dfu = programmer(reached);
    await dfu.connect();
    assert.equal(dfu.isUnreachable(), false);
    assert.equal(dfu.isRunMode(), true);
});

test('Run a One ROM without Airfrog support', async () => {
    const dfu = programmer(stopped, runningUnreached);
    await dfu.connect();
    await assert.rejects(dfu.rebootAndReconnect(false), { message: NOT_MANAGEABLE, notManageable: true });
});

test('Run a One ROM that doesn\'t respond', async () => {
    const dfu = programmer(stopped, noResponse);
    await dfu.connect();
    await assert.rejects(dfu.rebootAndReconnect(false), { message: 'One ROM\'s firmware didn\'t respond.' });
});

test('Stop a One ROM without Airfrog support', async () => {
    const dfu = programmer(runningUnreached, stopped);
    await dfu.connect();
    assert.equal(await dfu.rebootAndReconnect(true), true);
    assert.equal(dfu.isUnreachable(), false);
    assert.equal(dfu.isRunMode(), false);
});
