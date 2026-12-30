// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// One ROM's card.

import { FIRMWARE, Firmware, RUNNING, STOPPED, TARGET_CARD, TargetInfo, VALUES, dom, format } from './deps.js';
import { ONE_ROM, SLOTS } from './messages.js';
import { loadLibrary } from './library.js';
import { BUSY_WAIT_MS, oneRomCommand, readDevice, reached, reboot, withPicoboot } from './device.js';
import { capsSupport, getCaps, outcomeMessage, serveSlot } from './picobootx.js';

const { button, card, h, message, prompt, rows, setPill } = dom;

const ONE_ROM_WEB = 'https://onerom.org/web';

/**
 * One ROM's state, from TARGET.
 * @returns {string|null} Running or Stopped, or null while Airfrog
 *          identifies the target
 */
export function oneRomState(target) {
    if (!target.identified()) {
        return null;
    }
    return target.running() ? RUNNING : STOPPED;
}

/** A message, then a link to One ROM Web with label as its text. */
function withLink(text, label) {
    return [text, ' ', h('a', { href: ONE_ROM_WEB, target: '_blank', rel: 'noopener' }, label)];
}

export class OneRomView {
    constructor() {
        this.airfrog = null;
        /** Whether a connection has opened. Until one has, the target isn't known */
        this.connected = false;
        this.target = new TargetInfo();
        this.where = undefined;
        this.summary = null;
        this.support = null;
        this.caps = null;
        this.served = null;
        this.busy = false;

        this.rows = rows([['version', TARGET_CARD.FIRMWARE], ['board', TARGET_CARD.BOARD]]);
        this.slots = h('tbody');
        this.slotNote = h('p', { class: 'note', hidden: true });
        this.confirm = prompt();
        this.msg = message();
        this.stopButton = button(ONE_ROM.STOP, () => this.reboot('bootloader'));
        this.runButton = button(ONE_ROM.RUN, () => this.reboot('running'), { class: 'primary' });
        this.readButton = button(ONE_ROM.REFRESH, () => this.read(0));
        this.card = card(FIRMWARE[Firmware.ONE_ROM].name, null, this.rows.element, h('h3', {}, SLOTS.TITLE),
            h('table', { class: 'slots' }, this.slots), this.slotNote, this.confirm.element,
            h('div', { class: 'row actions' }, this.stopButton, this.runButton, this.readButton), this.msg);
        this.notFound = h('section', { class: 'card', hidden: true }, ONE_ROM.NOT_FOUND);
        this.element = h('div', {}, this.card, this.notFound);
    }

    /**
     * Uses airfrog's connection, or none once it has closed.
     * @param {import('./deps.js').Airfrog|null} airfrog
     */
    setAirfrog(airfrog) {
        this.airfrog = airfrog;
        this.connected ||= Boolean(airfrog);
        this.where = undefined;
        this.update();
    }

    /** Displays the last TARGET, and reads One ROM when Airfrog reaches it somewhere new. */
    update() {
        const target = this.airfrog?.getTarget() ?? this.target;
        this.target = target;
        const oneRom = !target.identified() || target.firmware === Firmware.ONE_ROM;
        this.card.hidden = !oneRom;
        this.notFound.hidden = oneRom;
        const state = oneRomState(target);
        if (this.connected) {
            setPill(this.card.pill, state ?? ONE_ROM.IDENTIFYING, state === RUNNING ? 'ok' : state ? '' : 'warn');
        } else {
            setPill(this.card.pill, null);
        }
        const where = oneRom ? reached(target) : null;
        if (where !== this.where) {
            this.where = where;
            this.summary = null;
            this.support = null;
            this.served = null;
            this.confirm.element.hidden = true;
            if (!this.busy) {
                this.msg.say('');
            }
            this.render();
            if (where && this.airfrog && !this.busy) {
                this.read();
            }
        }
        if (oneRom && state === RUNNING && !where && !this.busy) {
            this.msg.say(ONE_ROM.NO_RESPONSE, 'bad');
        }
        this.buttons();
    }

    buttons() {
        const connected = Boolean(this.airfrog);
        const running = this.target.running();
        this.stopButton.hidden = !this.connected || !running;
        this.runButton.hidden = !this.connected || running;
        this.readButton.disabled = this.busy || !connected || !this.where;
        this.stopButton.disabled = this.busy || !connected || !this.target.identified();
        this.runButton.disabled = this.busy || !connected || !this.target.identified();
        this.slots.querySelectorAll('button').forEach((b) => { b.disabled = this.busy; });
        this.confirm.element.querySelectorAll('button:not(.cancel)').forEach((b) => { b.disabled = this.busy; });
    }

    /** Runs fn, displaying what while it runs and failed(error) if it fails. */
    async run(what, fn, failed = (e) => e.message) {
        this.busy = true;
        this.render();
        this.buttons();
        this.msg.say(what);
        try {
            await fn();
            return true;
        } catch (e) {
            this.msg.say(failed(e), 'bad');
            return false;
        } finally {
            this.busy = false;
            this.render();
            this.buttons();
        }
    }

    /** Reads One ROM, waiting up to waitMs for a target in use. */
    async read(waitMs = BUSY_WAIT_MS) {
        const airfrog = this.airfrog;
        const ok = await this.run(ONE_ROM.READING, async () => {
            const onerom = await loadLibrary();
            const result = await withPicoboot(airfrog, async (picoboot) => {
                // The state can change while waiting for the target.
                const running = this.where === 'running';
                const summary = await readDevice(picoboot, running, onerom.parse_firmware);
                const caps = running ? await getCaps(this.sender(picoboot)) : null;
                return { summary, caps };
            }, waitMs);
            if (airfrog === this.airfrog) {
                this.summary = result.summary;
                this.caps = result.caps;
                this.support = result.caps && capsSupport(result.caps);
            }
        });
        if (!ok) {
            return false;
        }
        const s = this.summary;
        if (s?.corrupt) {
            this.msg.say(withLink(ONE_ROM.DAMAGED(s.parse_errors.join(' ')), ONE_ROM.REPROGRAM), 'bad');
        } else if (s && !s.version) {
            this.msg.say(withLink(ONE_ROM.NOT_READABLE, ONE_ROM.REPROGRAM), 'bad');
        } else if (this.support && this.support !== 'ok') {
            const text = outcomeMessage(this.support, 0, this.caps.status);
            this.msg.say(this.support === 'caps-failed' ? text : withLink(text, ONE_ROM.UPDATE_FIRMWARE), 'bad');
        } else {
            this.msg.say('');
        }
        return true;
    }

    /** One ROM's picobootx commands through picoboot, for picobootx.js. */
    sender(picoboot) {
        return (cmdId, len, args) => oneRomCommand(picoboot.getConnection(), cmdId, len, args);
    }

    render() {
        const s = this.summary;
        this.rows.values.version.textContent = s?.version ? format.versionText(s.version) : VALUES.NONE;
        this.rows.values.board.textContent = s?.hw_rev ?? s?.commissioned_board ?? VALUES.NONE;
        const roms = s?.roms ?? [];
        const servable = this.where === 'running' && this.support === 'ok';
        const recorded = roms.some(rom => rom.active);
        const serving = (rom) => rom.active || (!recorded && rom.index === this.served);
        this.slots.replaceChildren(...(roms.length ? roms.map(rom => h('tr', { class: serving(rom) ? 'serving' : '' },
            h('td', { class: 'num' }, String(rom.index)),
            h('td', {}, rom.label),
            h('td', { class: 'act' }, h('span', {}, serving(rom)
                ? h('span', { class: 'pill ok' }, SLOTS.SERVING)
                : servable ? button(SLOTS.SERVE, () => this.serve(rom.index, {})) : null))))
            : [h('tr', {}, h('td', { class: 'note', colSpan: 3 }, s ? SLOTS.NO_SLOTS : SLOTS.NOT_READ))]));
        this.slotNote.hidden = !(roms.length && this.where === 'bootloader');
        this.slotNote.textContent = SLOTS.STOPPED_NOTE;
    }

    async serve(slot, flags) {
        this.confirm.element.hidden = true;
        const airfrog = this.airfrog;
        let result;
        const ok = await this.run(SLOTS.SWITCHING(slot), async () => {
            result = await withPicoboot(airfrog, (picoboot) => serveSlot(this.sender(picoboot), slot, flags));
        }, (e) => SLOTS.CANNOT_SWITCH(slot, e.message));
        if (!ok) {
            return;
        }
        const text = outcomeMessage(result.outcome, slot, result.status);
        if (result.outcome === 'served-differently') {
            this.msg.say('');
            this.confirm.ask(text, SLOTS.SERVE,
                () => this.serve(slot, { ...flags, allowMismatch: true }));
        } else if (result.outcome === 'one-ram-slot') {
            this.msg.say('');
            this.confirm.ask(text, SLOTS.SERVE,
                () => this.serve(slot, { ...flags, allowOverwrite: true }));
        } else if (result.outcome === 'served') {
            // The slot's Serving mark displays the result.
            this.served = slot;
            await this.read();
        } else if (result.outcome === 'firmware-too-old' || result.outcome === 'plugin-too-old') {
            this.msg.say(withLink(text, ONE_ROM.UPDATE_FIRMWARE), 'bad');
        } else {
            this.msg.say(text, 'bad');
        }
    }

    async reboot(want) {
        this.confirm.element.hidden = true;
        const airfrog = this.airfrog;
        const failed = want === 'running' ? ONE_ROM.START_FAILED : ONE_ROM.STOP_FAILED;
        const ok = await this.run(want === 'running' ? ONE_ROM.STARTING : ONE_ROM.STOPPING, async () => {
            try {
                await reboot(airfrog, want);
            } catch (e) {
                console.warn(`One ROM: ${e.message}`);
                throw new Error(failed);
            }
        });
        if (!ok) {
            // The restart cleared what was read.
            if (this.where && this.airfrog) {
                await this.read();
            }
            this.msg.say(failed, 'bad');
            return;
        }
        // The pill displays the new state.
        this.msg.say('');
        if (this.where && this.airfrog) {
            await this.read();
        }
    }
}
