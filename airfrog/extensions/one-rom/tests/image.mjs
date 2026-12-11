// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// One ROM's firmware for the tests: a fire-24-e image of the latest One ROM
// release with the slots Kernal (2364), BASIC (2364) and Characters (2332),
// built by the onerom CLI, which downloads the firmware and USB plugin.
//   ONEROM  the onerom CLI (default: onerom on the PATH)

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RELEASES_URL = 'https://images.onerom.org/releases.json';
const releases = await fetch(RELEASES_URL);
if (!releases.ok) {
    throw new Error(`${RELEASES_URL}: HTTP ${releases.status}`);
}
/** The latest One ROM release, which the image is built from. */
export const ONEROM_VERSION = (await releases.json()).latest;

const SLOTS = [['kernal.bin', 8192, 'type=2364,cs1=active-low,label=Kernal'],
    ['basic.bin', 8192, 'type=2364,cs1=active-low,label=BASIC'],
    ['chars.bin', 4096, 'type=2332,cs1=active-low,cs2=active-high,label=Characters']];

/** @returns {Uint8Array} the firmware image */
export function oneRomImage() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'one-rom-image-'));
    try {
        const slots = SLOTS.flatMap(([file, size, spec]) => {
            fs.writeFileSync(path.join(dir, file), new Uint8Array(size));
            return ['--slot', `file=${file},${spec}`];
        });
        execFileSync(process.env.ONEROM ?? 'onerom', ['firmware', 'build', '--board', 'fire-24-e', ...slots,
            '--version', ONEROM_VERSION, '--output', 'firmware.bin'], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });
        return new Uint8Array(fs.readFileSync(path.join(dir, 'firmware.bin')));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
