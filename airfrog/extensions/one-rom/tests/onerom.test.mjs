// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The One ROM extension's logic: SERVE_SLOT's encoding and messages,
// GET_CAPS, the read of its slots with one-rom-wasm and rebooting, against
// airfrog-site's fake Airfrog.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ONEROM_VERSION, oneRomImage } from './image.mjs';

const { serve, until } = await import(new URL('tests/ui/helpers.mjs', globalThis.AIRFROG_SITE));
const { CLAIM, RESET, TARGET_CMD, TARGETS, targetPayload } = await import(new URL('tests/ui/fake-airfrog.mjs', globalThis.AIRFROG_SITE));
const { Airfrog, TargetInfo } = await import(new URL('js/airfrog.js', globalThis.AIRFROG_SITE));
const {
    ONEROM_MAGIC, Status, capsSupport, decodeCaps, outcomeMessage, serveSlot, serveSlotArgs, serveSlotOutcome,
} = await import('../0.1.0/picobootx.js');
const { oneRomCommand, readDevice, reached, reboot, withPicoboot } = await import('../0.1.0/device.js');
const { loadLibrary } = await import('../0.1.0/library.js');
const { oneRomState } = await import('../0.1.0/view.js');

const image = oneRomImage();
// The wasm is instantiated here. loadLibrary() then uses it.
const wasm = await import(globalThis.ONEROM_WASM_URL);
wasm.initSync({ module: fs.readFileSync(globalThis.ONEROM_WASM_FILE) });
const target = (t) => TargetInfo.parse(targetPayload(t));

async function connect(config) {
    const { fake, host } = serve({ image, ...config });
    return { fake, airfrog: await Airfrog.connect(host) };
}

/** The PICOBOOT packets in the fake's TARGET_CMDs, as {magic, token, id, size, len, args}. */
function packets(fake) {
    return fake.received.filter(m => m.type === TARGET_CMD && m.payload[2] === 1).map(m => {
        const v = new DataView(m.payload.buffer, m.payload.byteOffset + 8);
        return { magic: v.getUint32(0, true), token: v.getUint32(4, true), id: v.getUint8(8), size: v.getUint8(9),
            len: v.getUint32(12, true), args: [...m.payload.subarray(24, 40)] };
    });
}

test("SERVE_SLOT's arguments", () => {
    const zeros = new Array(14).fill(0);
    assert.deepEqual([...serveSlotArgs(3)], [3, 0, ...zeros]);
    assert.deepEqual([...serveSlotArgs(3, { allowMismatch: true })], [3, 1, ...zeros]);
    assert.deepEqual([...serveSlotArgs(3, { allowOverwrite: true })], [3, 2, ...zeros]);
    assert.deepEqual([...serveSlotArgs(255, { allowMismatch: true, allowOverwrite: true })], [255, 3, ...zeros]);
    assert.throws(() => serveSlotArgs(256), RangeError);
    assert.throws(() => serveSlotArgs(-1), RangeError);
    assert.equal(ONEROM_MAGIC, 0x4f | (0x4e << 8) | (0x45 << 16) | (0x52 << 24));
});

test("GET_CAPS's response", () => {
    const full = new Uint8Array(32);
    full.set([16, 0, 1, 3, 0x7f, 0, 0, 0, 30, 9, 9, 9, 0x88, 0x13, 0, 0]);
    assert.deepEqual(decodeCaps(full), { structLen: 16, extMajor: 1, extMinor: 3, features: 0x7f, numGpios: 30, maxHoldMs: 5000 });
    // Fields struct_len doesn't cover are 0
    assert.deepEqual(decodeCaps(full.map((b, i) => (i === 0 ? 8 : b))),
        { structLen: 8, extMajor: 1, extMinor: 3, features: 0x7f, numGpios: 0, maxHoldMs: 0 });
    assert.deepEqual(decodeCaps(full.subarray(0, 6)),
        { structLen: 16, extMajor: 1, extMinor: 3, features: 0, numGpios: 0, maxHoldMs: 0 });
    assert.throws(() => decodeCaps(new Uint8Array(1)), /Invalid reply from One ROM\./);
});

test('SERVE_SLOT support from GET_CAPS', () => {
    const caps = (minor, features) => ({ status: 0, data: new Uint8Array([8, 0, 1, minor, features, 0, 0, 0]) });
    assert.equal(capsSupport(caps(3, 0x40)), 'ok');
    assert.equal(capsSupport(caps(2, 0x40)), 'plugin-too-old');
    assert.equal(capsSupport(caps(3, 0x3f)), 'firmware-too-old');
    assert.equal(capsSupport({ status: Status.UNKNOWN_CMD, data: null }), 'plugin-too-old');
    assert.equal(capsSupport({ status: Status.INVALID_CMD_LENGTH, data: null }), 'plugin-too-old');
    assert.equal(capsSupport({ status: Status.INVALID_STATE, data: null }), 'caps-failed');
});

test("SERVE_SLOT's statuses and their messages", () => {
    const cases = [
        [Status.OK, 'served', 'Serving slot 2.'],
        [Status.INVALID_ARG, 'not-servable', 'Cannot switch to slot 2: Slot 2 missing or a plugin.'],
        [Status.PRECONDITION_NOT_MET, 'served-differently',
            "Slot 2's ROM settings differ from the slot One ROM booted with. Continue?"],
        [Status.INVALID_DATA, 'size-differs', "Cannot switch to slot 2: Slot 2's size differs from the booted slot's."],
        [Status.BUFFER_TOO_SMALL, 'one-ram-slot',
            'Serving slot 2 copies it over the ROM being served. During the copy One ROM will serve a mix of the old '
            + 'and new ROMs. Continue?'],
        [Status.NOT_PERMITTED, 'firmware-too-old',
            'Live slot switch not supported.'],
        [Status.UNKNOWN_CMD, 'plugin-too-old', 'Live slot switch not supported by One ROM.'],
        [Status.INVALID_STATE, 'in-use', 'Cannot switch to slot 2: One ROM in use over another connection.'],
        [Status.UNKNOWN_ERROR, 'failed', 'Cannot switch to slot 2: Slot 2 switch failed (UNKNOWN_ERROR).'],
        [99, 'failed', 'Cannot switch to slot 2: Slot 2 switch failed (status 99).'],
    ];
    for (const [status, outcome, text] of cases) {
        assert.equal(serveSlotOutcome(status), outcome, `status ${status}`);
        assert.equal(outcomeMessage(outcome, 2, status), text);
    }
    assert.equal(outcomeMessage('caps-failed', 2, Status.INVALID_STATE),
        'Failed to read One ROM (capabilities: INVALID_STATE).');
});

test('serveSlot() sends GET_CAPS, checks the feature, then SERVE_SLOT', async () => {
    const sent = [];
    const caps = new Uint8Array(32);
    caps.set([16, 0, 1, 3, 0x40]);
    const send = (status) => async (cmdId, len, args) => {
        sent.push([cmdId, len, [...args.subarray(0, 2)]]);
        return cmdId === 0x82 ? { status: 0, data: caps } : { status, data: null };
    };
    assert.deepEqual(await serveSlot(send(0), 1, { allowMismatch: true }), { outcome: 'served', status: 0 });
    assert.deepEqual(sent, [[0x82, 32, [0, 0]], [0x07, 0, [1, 1]]]);
    sent.length = 0;
    assert.deepEqual(await serveSlot(send(Status.BUFFER_TOO_SMALL), 1, {}), { outcome: 'one-ram-slot', status: 12 });
    caps[4] = 0;
    sent.length = 0;
    assert.deepEqual(await serveSlot(send(0), 1, {}), { outcome: 'firmware-too-old', status: 0 });
    assert.equal(sent.length, 1, "SERVE_SLOT isn't sent without the feature");
    assert.deepEqual(await serveSlot(async () => ({ status: Status.UNKNOWN_CMD, data: null }), 1, {}),
        { outcome: 'plugin-too-old', status: Status.UNKNOWN_CMD });
});

test("One ROM's commands through Airfrog's PICOBOOT_ORICP", async () => {
    const { fake, airfrog } = await connect({ serveStatus: (slot, flags) => (flags & 1 ? 0 : Status.PRECONDITION_NOT_MET) });
    const send = (picoboot) => (id, len, args) => oneRomCommand(picoboot.getConnection(), id, len, args);
    const first = await withPicoboot(airfrog, (p) => serveSlot(send(p), 2, {}));
    assert.deepEqual(first, { outcome: 'served-differently', status: Status.PRECONDITION_NOT_MET });
    const second = await withPicoboot(airfrog, (p) => serveSlot(send(p), 2, { allowMismatch: true }));
    assert.deepEqual(second, { outcome: 'served', status: 0 });
    assert.equal(fake.served, 2);
    const oner = packets(fake).filter(p => p.magic === ONEROM_MAGIC);
    assert.deepEqual(oner.map(p => [p.id, p.size, p.len]), [[0x82, 16, 32], [0x07, 16, 0], [0x82, 16, 32], [0x07, 16, 0]]);
    assert.deepEqual(oner[3].args, [2, 1, ...new Array(14).fill(0)]);
    await until(() => fake.claimHolder === null);
    airfrog.close();
});

test('reads the slots with one-rom-wasm, while running and in the bootloader', async () => {
    const onerom = await loadLibrary();
    assert.equal(await loadLibrary(), onerom, 'instantiated once');
    const { airfrog, fake } = await connect();
    const running = await withPicoboot(airfrog, (p) => readDevice(p, true, onerom.parse_firmware));
    assert.equal(running.version, ONEROM_VERSION);
    assert.equal(running.hw_rev, 'fire-24-e');
    assert.deepEqual(running.roms.map(r => [r.index, r.label]), [[0, 'Kernal (2364)'], [1, 'BASIC (2364)'],
        [2, 'Characters (2332)']]);
    const reads = packets(fake).filter(p => p.id === 0x84).map(p => new DataView(new Uint8Array(p.args).buffer).getUint32(0, true));
    assert.ok(reads.some(a => a >= 0x20000000), 'RAM is read while One ROM runs');

    fake.setTarget(TARGETS.bootloader);
    await until(() => reached(airfrog.getTarget()) === 'bootloader');
    fake.received.length = 0;
    const stopped = await withPicoboot(airfrog, (p) => readDevice(p, false, onerom.parse_firmware));
    assert.deepEqual(stopped.roms.map(r => r.label), running.roms.map(r => r.label));
    assert.ok(stopped.roms.every(r => !r.active));
    const stoppedReads = packets(fake).filter(p => p.id === 0x84).map(p => new DataView(new Uint8Array(p.args).buffer).getUint32(0, true));
    assert.ok(stoppedReads.every(a => a < 0x20000000), "RAM isn't read in the bootloader");
    airfrog.close();
});


test("One ROM's state, from TARGET", () => {
    assert.equal(reached(target(TARGETS.running)), 'running');
    assert.equal(reached(target(TARGETS.bootloader)), 'bootloader');
    assert.equal(reached(target(TARGETS.identifying)), null);
    assert.equal(oneRomState(target(TARGETS.running)), 'Running');
    assert.equal(oneRomState(target(TARGETS.bootloader)), 'Stopped');
    assert.equal(oneRomState(target(TARGETS.identifying)), null);
    assert.equal(oneRomState(target({ ...TARGETS.running, services: [[RESET, 0]] })), 'Running');
    assert.equal(oneRomState(target({ ...TARGETS.bootloader, services: [[RESET, 0]] })), 'Stopped');
});

test('reboots into the bootloader and into the firmware with REBOOT2', async () => {
    const { fake, airfrog } = await connect();
    await reboot(airfrog, 'bootloader');
    assert.equal(reached(airfrog.getTarget()), 'bootloader');
    const r1 = packets(fake).filter(p => p.id === 0x0A).at(-1);
    assert.deepEqual(r1.args.slice(0, 8), [2, 0, 0, 0, 10, 0, 0, 0]);
    assert.deepEqual(r1.args.slice(8, 12), [1, 0, 0, 0], 'BOOTSEL with MSD disabled');
    await reboot(airfrog, 'running');
    assert.equal(reached(airfrog.getTarget()), 'running');
    assert.deepEqual(packets(fake).filter(p => p.id === 0x0A).at(-1).args.slice(0, 4), [0, 0, 0, 0]);
    airfrog.close();
});

test('without a PICOBOOT service, reboots with RESET_BOOT and RESET', async () => {
    const plain = { ...TARGETS.running, services: [[RESET, 0]] };
    const { fake, airfrog } = await connect({ target: plain });
    await reboot(airfrog, 'bootloader');
    const resets = () => fake.received.filter(m => m.type === TARGET_CMD && m.payload[0] === RESET).map(m => m.payload[2]);
    assert.deepEqual(resets(), [2]);
    fake.setTarget(plain);
    await until(() => !reached(airfrog.getTarget()));
    await reboot(airfrog, 'running');
    assert.deepEqual(resets(), [2, 1]);
    airfrog.close();
});

test("the target in use by another client", async () => {
    const { airfrog } = await connect({ busyHolder: '' });
    await assert.rejects(withPicoboot(airfrog, async () => {}), { message: 'Target in use. Try again later.' });
    airfrog.close();
});

test('the target in use by an Airfrog extension', async () => {
    const { airfrog } = await connect({ busyHolder: 'watchdog' });
    await assert.rejects(withPicoboot(airfrog, async () => {}),
        { message: 'Target in use by extension "watchdog". Try again later.' });
    airfrog.close();
});

test('a read waits for the target to be free', async () => {
    const { fake, airfrog } = await connect({ busyHolder: 'watchdog' });
    setTimeout(() => { fake.config.busyHolder = null; }, 600);
    assert.equal(await withPicoboot(airfrog, async () => 'read', 5000), 'read');
    await until(() => fake.claimHolder === null);
    airfrog.close();
});

test('a read reports the target in use when it stays in use', async () => {
    const { fake, airfrog } = await connect({ busyHolder: 'watchdog' });
    const start = Date.now();
    await assert.rejects(withPicoboot(airfrog, async () => {}, 600),
        { message: 'Target in use by extension "watchdog". Try again later.' });
    assert.ok(Date.now() - start >= 600);
    assert.ok(fake.received.filter(m => m.type === CLAIM).length > 1);
    airfrog.close();
});
