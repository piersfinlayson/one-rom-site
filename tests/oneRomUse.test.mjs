// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Tests js/prog/oneRomUse.js.
//
// Usage: node --test 'tests/*.test.mjs'

import assert from 'node:assert/strict';
import test from 'node:test';
import { addOneRomControl, update, useOneRom } from '../js/prog/oneRomUse.js';

const button = () => ({ disabled: false });

const connect = button();
const stop = [button(), button()];
const program = button();
let programReady = false;
addOneRomControl([connect]);
addOneRomControl(stop);
addOneRomControl([program], () => programReady);
const states = () => [connect, ...stop, program].map(b => b.disabled);

test('a control that isn\'t ready is greyed out, and update() follows it', () => {
    assert.deepEqual(states(), [false, false, false, true]);
    programReady = true;
    update();
    assert.deepEqual(states(), [false, false, false, false]);
});

test('every control is greyed out during a use, and released after it', async () => {
    let during = null;
    const result = await useOneRom(async () => {
        during = states();
        return 42;
    });
    assert.deepEqual(during, [true, true, true, true]);
    assert.equal(result, 42);
    assert.deepEqual(states(), [false, false, false, false]);
});

test('a use that fails releases the controls and passes the error on', async () => {
    await assert.rejects(useOneRom(async () => { throw new Error('No response from target.'); }),
        /No response from target/);
    assert.deepEqual(states(), [false, false, false, false]);
});

test('a second use while One ROM is in use throws and leaves the first running', async () => {
    let release;
    const first = useOneRom(() => new Promise(r => { release = r; }));
    await assert.rejects(useOneRom(async () => 'second'), /in use/);
    assert.deepEqual(states(), [true, true, true, true]);
    release('first');
    assert.equal(await first, 'first');
    assert.deepEqual(states(), [false, false, false, false]);
});

test('a control added during a use is greyed out', async () => {
    const late = button();
    await useOneRom(async () => {
        addOneRomControl([late]);
        assert.equal(late.disabled, true);
    });
    assert.equal(late.disabled, false);
});
