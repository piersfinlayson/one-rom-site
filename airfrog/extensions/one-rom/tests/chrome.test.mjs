// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The One ROM extension's UI in Airfrog's full user interface in headless
// Chrome, against airfrog-site's fake Airfrog, whose target is a One ROM. The
// test packages the extension with its UI at a local address and serves the
// package's image and a signed empty extensions list. The local server serves
// one-rom-site, with an import map in the
// extension's index.html that sends its other websites to local.mjs's
// local copies, and local.mjs's Airfrog manifest in place of the published
// one.
//
// Checks the One ROM tab, the card and its rows, the Slots table's width,
// the background and text in light and dark mode, a Serve with the row
// heights and buttons during it, the frame's height, both confirmations, a
// failed switch, Stop and Run, failed Stop and Run, a USB plugin without live
// slot switch, Identifying, another firmware, One ROM without its USB plugin,
// the extension UI's connection closing, the reload when Airfrog reconnects,
// and the page outside the Airfrog UI. Full-page screenshots go to SHOTS.
//
// Usage: node tests/chrome.test.mjs, after tests/run.sh has built
// airfrog-site's setup module and test dependencies
//   CHROME  Chrome's path (default: macOS's)
//   SHOTS   the screenshot directory (default: tests/shots)
//   AIRFROG_EXT  airfrog-ext (default: airfrog-ext on the PATH)
//   ONEROM  the onerom CLI, which builds One ROM's firmware (default: onerom on the PATH)

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ONEROM_VERSION, oneRomImage } from './image.mjs';
import { AIRFROG_MANIFEST, AIRFROG_MANIFEST_URL, AIRFROG_SITE, LOCAL, SITE } from './local.mjs';

const ROOT = fileURLToPath(AIRFROG_SITE);
const ONEROM_SITE = fileURLToPath(SITE);
const { Cdp } = await import(new URL('tests/js/chrome/harness.mjs', AIRFROG_SITE));
const AIRFROG_EXT = process.env.AIRFROG_EXT ?? 'airfrog-ext';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = process.env.SHOTS ?? fileURLToPath(new URL('shots/', import.meta.url));
const PAGE_PORT = 18770;
const UI_PORT = 18199;
// localhost: the page is on localhost too, so the frame runs in the page's
// process.
const UI_ORIGIN = `http://localhost:${UI_PORT}`;
const UI = `${UI_ORIGIN}/airfrog/extensions/one-rom/0.1.0/`;
const IMAGE = `${UI_ORIGIN}/model-0.bin`;
// An empty extensions list on a local address, so the Airfrog UI loads a local UI.
const EXTENSIONS = `http://127.0.0.1:${UI_PORT}/extensions/manifest.json`;
const EMPTY = JSON.stringify({ type: 'extensions', version: 1, extensions: {} });
const PAGE_ORIGIN = `http://localhost:${PAGE_PORT}`;
const PAGE = `${PAGE_ORIGIN}/tests/ui/browser/`;

let failures = 0;
const check = (ok, what) => {
    if (!ok) failures++;
    process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${what}\n`);
};

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.wasm': 'application/wasm' };

/** The import map sending local.mjs's addresses to this server. */
const importMap = JSON.stringify({ imports: Object.fromEntries(LOCAL.map(([url], i) =>
    [url, `${UI_ORIGIN}/__local/${i}${url.endsWith('/') ? '/' : ''}`])) });

const AIRFROG_MANIFEST_PATH = '/__airfrog/manifest.json';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'one-rom-test-'));
const firmware = Buffer.from(oneRomImage()).toString('base64');

// The package, with the UI at UI.
const meta = JSON.parse(fs.readFileSync(path.join(ONEROM_SITE, 'airfrog/extensions/one-rom/extension-meta.json'), 'utf8'));
fs.mkdirSync(path.join(tmp, 'ext'));
fs.writeFileSync(path.join(tmp, 'ext/extension-meta.json'), JSON.stringify({ ...meta, ui: UI }, null, 2));
execFileSync(AIRFROG_EXT, ['package'], { cwd: path.join(tmp, 'ext'), stdio: ['ignore', 'ignore', 'inherit'] });
const afx = path.join(tmp, 'ext', `${meta.name}-${meta.version}.afx`);
const entry = execFileSync('unzip', ['-Z1', afx]).toString().split('\n').find(n => /^images\/model-0-/.test(n));
const image = execFileSync('unzip', ['-p', afx, entry], { maxBuffer: 1 << 24 });

const uiServer = http.createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, UI_ORIGIN).pathname);
    // The image and the extensions list, signed by serve.mjs with the test key.
    const signed = p === '/model-0.bin' ? image : p === '/extensions/manifest.json' ? EMPTY
        : p === '/extensions/manifest.json.minisig'
            ? Buffer.from(await (await fetch(`${PAGE_ORIGIN}/sign`, { method: 'POST', body: EMPTY })).arrayBuffer())
            : null;
    if (signed) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Access-Control-Allow-Origin': '*' })
            .end(signed);
        return;
    }
    if (p === AIRFROG_MANIFEST_PATH) {
        res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' })
            .end(JSON.stringify(AIRFROG_MANIFEST));
        return;
    }
    let file;
    const local = p.match(/^\/__local\/(\d+)(\/.*)?$/);
    if (local) {
        const base = LOCAL[Number(local[1])][1];
        file = fileURLToPath(local[2] ? new URL(local[2].slice(1), base) : base);
    } else {
        file = path.join(ONEROM_SITE, p.endsWith('/') ? `${p}index.html` : p);
    }
    if (p.includes('..') || !fs.existsSync(file)) {
        res.writeHead(404).end();
        return;
    }
    let body = fs.readFileSync(file);
    if (file === path.join(ONEROM_SITE, 'airfrog/extensions/one-rom/0.1.0/index.html')) {
        body = body.toString().replace('<link', `<script type="importmap">${importMap}</script>\n<link`);
    } else if (file === path.join(ONEROM_SITE, 'js/site/airfrog.js')) {
        body = body.toString().replace(AIRFROG_MANIFEST_URL, `${UI_ORIGIN}${AIRFROG_MANIFEST_PATH}`);
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        'Cache-Control': 'no-store' }).end(body);
});
await new Promise(r => uiServer.listen(UI_PORT, '127.0.0.1', r));

const server = spawn(process.execPath, [path.join(ROOT, 'tests/ui/browser/serve.mjs'), String(PAGE_PORT)],
    { stdio: 'ignore' });
for (let i = 0; i < 100; i++) {
    if (await fetch(PAGE).then(r => r.ok, () => false)) break;
    await new Promise(r => setTimeout(r, 100));
}
const profile = path.join(tmp, 'chrome');
const chrome = spawn(CHROME, ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
let port = null;
for (let i = 0; i < 100 && !port; i++) {
    await new Promise(r => setTimeout(r, 100));
    try {
        port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n');
    } catch (e) {
        // Not written yet
    }
}
const cdp = await Cdp.connect(`ws://127.0.0.1:${port[0]}${port[1]}`);
fs.mkdirSync(SHOTS, { recursive: true });

const tabs = `[...document.querySelectorAll('nav button')].filter(b => !b.hidden).map(b => b.textContent).join()`;
const click = (label, within = 'document') => `(() => { const b = [...${within}.querySelectorAll('button')]
    .find(b => b.textContent === ${JSON.stringify(label)} && b.offsetParent && !b.disabled); b.click(); return true; })()`;
const msg = `document.querySelector('.card > .msg').textContent`;
const read = `[...document.querySelectorAll('td')].some(t => /Kernal/.test(t.textContent))
    && !/Reading/.test(document.body.innerText)`;
const prompt = `document.querySelector('.prompt:not([hidden])')`;
const fakeTargets = `(await import('/tests/ui/fake-airfrog.mjs')).TARGETS`;

/** Saves a full-page screenshot. */
async function shot(page, name) {
    await new Promise(r => setTimeout(r, 300));
    const { data } = await page.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
}

/** Evaluates expression in the One ROM frame. */
async function inFrame(page, expression) {
    const { frameTree } = await page.call('Page.getFrameTree');
    const find = (t) => (t.frame.url.startsWith(UI) ? t.frame : (t.childFrames ?? []).map(find).find(Boolean));
    const frame = find(frameTree);
    if (!frame) {
        return null;
    }
    const { executionContextId } = await page.call('Page.createIsolatedWorld', { frameId: frame.id });
    // Runs as a user action. Chrome doesn't focus an element in another origin's frame otherwise.
    const r = await page.call('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true,
        userGesture: true });
    return r.result.value;
}

async function frameUntil(page, expression, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const v = await inFrame(page, expression).catch(() => null);
        if (v) return v;
        if (Date.now() > deadline) throw new Error(`timed out waiting in the frame for ${expression}`);
        await new Promise(r => setTimeout(r, 100));
    }
}

async function scheme(page, value) {
    await page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
}

/** Opens the full user interface with one-rom installed, on its tab, once One ROM is read. */
async function open(query = '') {
    const params = new URLSearchParams({ extensions: EXTENSIONS, installed: IMAGE });
    // The Extensions tab first: the Airfrog UI accepts a local UI address of
    // an installed extension only once it has loaded the extension list.
    const page = await cdp.open(`${PAGE}?${params}${query}#extensions`);
    await page.call('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
    await scheme(page, 'light');
    await page.until(`(c => c && !c.hidden && !c.inert)(document.querySelector('.content'))
        && document.querySelector('nav button')?.textContent === 'One ROM'`, 15000);
    await page.eval(`window.fake.config.image = Uint8Array.from(atob('${firmware}'), c => c.charCodeAt(0)), true`);
    await page.eval(click('One ROM'));
    await frameUntil(page, `document.querySelector('.card') !== null && !/Reading/.test(document.body.innerText)
        && document.querySelector('.card .pill').textContent !== 'Identifying'`, 15000);
    return page;
}

try {
    const ui = await open();
    check(await ui.eval(tabs) === 'One ROM,Target,Network,System,Advanced,Extensions',
        `the One ROM tab is left of Target (${await ui.eval(tabs)})`);
    await frameUntil(ui, read, 15000);
    check(await ui.eval(`!document.querySelector('iframe[title="One ROM"]').hidden`), 'the frame is displayed once connected');
    const card = await inFrame(ui, `[document.querySelector('.card h2').textContent,
        document.querySelector('.card .pill').textContent, document.querySelector('.card .pill').className,
        [...document.querySelectorAll('dl.kv dt, dl.kv dd')].map(e => e.textContent).join('|'),
        document.querySelector('h3').textContent,
        [...document.querySelectorAll('tbody tr')].map(r => r.innerText.replace(/\\s+/g, ' ').trim()).join('|'),
        [...document.querySelectorAll('.actions button')].filter(b => !b.hidden).map(b => b.textContent).join()]`);
    check(card[0] === 'One ROM' && card[1] === 'Running' && card[2] === 'pill ok', `the card and its pill (${card.slice(0, 3)})`);
    check(card[3] === `Firmware|v${ONEROM_VERSION}|Board|fire-24-e`, `the Firmware and Board rows (${card[3]})`);
    check(card[4] === 'Slots' && card[5] === '0 Kernal (2364) Serve|1 BASIC (2364) Serve|2 Characters (2332) Serve',
        `the slots, none recorded as served (${card[5]})`);
    check(card[6] === 'Stop,Refresh', `Stop and Refresh while One ROM runs (${card[6]})`);
    const slotsGap = await inFrame(ui, `(t => { const p = t.parentElement, cs = getComputedStyle(p);
        return p.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - t.getBoundingClientRect().width;
    })(document.querySelector('table.slots'))`);
    check(Math.abs(slotsGap) < 1, `the Slots table spans its card (${slotsGap} px short)`);
    const frameHeight = `document.querySelector('iframe[title="One ROM"]').getBoundingClientRect().height`;
    const pageHeight = `Math.ceil(document.documentElement.getBoundingClientRect().height)`;
    const sized = async () => [await ui.eval(frameHeight), await inFrame(ui, pageHeight),
        await inFrame(ui, 'document.documentElement.scrollHeight <= innerHeight')];
    await new Promise(r => setTimeout(r, 300));
    const sizes = await sized();
    check(sizes[0] === sizes[1] && sizes[2], `the frame is as high as its page and doesn't scroll (${sizes})`);
    const colours = `[getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body).color,
        getComputedStyle(document.querySelector('.card')).backgroundColor]`;
    const outer = `[getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body).color,
        getComputedStyle(document.querySelector('.card:not(.warn)')).backgroundColor]`;
    check((await inFrame(ui, colours)).join() === (await ui.eval(outer)).join(),
        `light: the frame's background, text and card match the Airfrog UI's (${await inFrame(ui, colours)})`);
    await shot(ui, 'running-light');
    await scheme(ui, 'dark');
    await new Promise(r => setTimeout(r, 200));
    const dark = await inFrame(ui, colours);
    check(dark.join() === (await ui.eval(outer)).join() && dark[0] === 'rgb(17, 20, 23)' && dark[1] === 'rgb(229, 232, 235)',
        `dark: the frame's background, text and card match the Airfrog UI's (${dark})`);
    await shot(ui, 'running-dark');
    await scheme(ui, 'light');

    // A Serve, with the fake holding SERVE_SLOT's reply.
    const rowHeights = `[...document.querySelectorAll('td.act')].map(t => t.parentElement.getBoundingClientRect().height)`;
    const before = await inFrame(ui, rowHeights);
    await ui.eval('window.fake.config.serveMs = 1500');
    await ui.eval('window.fake.served = null');
    await inFrame(ui, click('Serve'));
    await frameUntil(ui, `/Switching to slot 0…/.test(${msg})`, 5000);
    const during = await inFrame(ui, rowHeights);
    const buttons = await inFrame(ui, `[...document.querySelectorAll('button')].filter(b => b.offsetParent)
        .map(b => b.textContent + ':' + b.disabled).join()`);
    check(buttons === 'Serve:true,Serve:true,Serve:true,Stop:true,Refresh:true',
        `during a switch every button is disabled (${buttons})`);
    await shot(ui, 'switching');
    await frameUntil(ui, `!/Switching|Reading/.test(${msg})`, 10000);
    await ui.eval('window.fake.config.serveMs = 0');
    const after = await inFrame(ui, rowHeights);
    check(before.length === 3 && before.every((v, i) => during[i] === v && after[i] === v),
        `every slot row keeps its height before, during and after a Serve (${before} / ${during} / ${after})`);
    check(await ui.eval('window.fake.served') === 0, 'Serve sends SERVE_SLOT for its slot');
    check(await inFrame(ui, `[...document.querySelectorAll('tbody tr')].map(r => r.className + ':' + r.innerText.trim()
        .replace(/\\s+/g, ' ')).join('|')`) === 'serving:0 Kernal (2364) Serving|:1 BASIC (2364) Serve|:2 Characters (2332) Serve',
    'the slot served is bold and marked Serving');
    await shot(ui, 'served');

    // SERVE_SLOT's confirmations and a failure
    await ui.eval('window.fake.config.serveStatus = (slot, flags) => (flags & 1 ? 0 : 13), true');
    await inFrame(ui, click('Serve'));
    await frameUntil(ui, prompt);
    const differ = await inFrame(ui, `${prompt}.innerText`);
    const slot = Number(differ.match(/^Slot (\d)/)?.[1]);
    check(differ === `Slot ${slot}'s ROM settings differ from the slot One ROM booted with. Continue?\nServe\nCancel`,
        `ROM settings that differ are confirmed (${JSON.stringify(differ)})`);
    check(await inFrame(ui, 'document.activeElement.textContent') === 'Cancel', 'Cancel has the focus');
    await new Promise(r => setTimeout(r, 300));
    const grown = await sized();
    check(grown[0] === grown[1] && grown[2] && grown[0] > sizes[0],
        `the frame grows with the confirmation and doesn't scroll (${sizes[0]} to ${grown[0]})`);
    await shot(ui, 'confirm-settings-differ');
    await inFrame(ui, click('Serve', prompt));
    await frameUntil(ui, `!${prompt} && !/Switching|Reading/.test(${msg})`, 10000);
    check(await ui.eval('window.fake.served') === slot, 'the confirmed Serve sends SERVE_SLOT with ALLOW_MISMATCH');
    await ui.eval('window.fake.config.serveStatus = 12, true');
    await inFrame(ui, click('Serve'));
    await frameUntil(ui, prompt);
    check(/^Serving slot \d copies it over the ROM being served\./.test(await inFrame(ui, `${prompt}.innerText`)),
        'copying over the ROM being served is confirmed');
    await shot(ui, 'confirm-one-ram-slot');
    await inFrame(ui, click('Cancel', prompt));
    check(await inFrame(ui, `!${prompt}`), 'Cancel closes the confirmation');
    await ui.eval('window.fake.config.serveStatus = 9, true');
    await inFrame(ui, click('Serve'));
    await frameUntil(ui, `/^Cannot switch/.test(${msg})`, 5000);
    check(await inFrame(ui, `${msg} + '|' + document.querySelector('.card > .msg').className`)
        .then(t => t.replace(/slot \d/, 'slot N'))
        === 'Cannot switch to slot N: One ROM in use over another connection.|msg bad', 'a failed switch');
    await shot(ui, 'switch-failed');
    await ui.eval('window.fake.config.serveStatus = 0, true');

    // A USB plugin without live slot switch
    await ui.eval('window.fake.config.caps = { extMinor: 2, features: 0x7f }, true');
    await inFrame(ui, click('Refresh'));
    await frameUntil(ui, `/not supported by One ROM/.test(${msg})`, 10000);
    check(await inFrame(ui, `${msg} + '|' + document.querySelector('.card > .msg a')?.href + '|'
        + document.querySelectorAll('td.act button').length`)
        === 'Live slot switch not supported by One ROM. Update One ROM firmware|https://onerom.org/web|0',
    'an old USB plugin: the message, the link to One ROM Web, and no Serve buttons');
    await shot(ui, 'plugin-too-old');
    await ui.eval('window.fake.config.caps = { extMinor: 3, features: 0x7f }, true');

    // Stop and Run
    await inFrame(ui, click('Stop'));
    await frameUntil(ui, `document.querySelector('.card .pill').textContent === 'Stopped' && ${read}`, 15000);
    const stopped = await inFrame(ui, `[document.querySelector('.card .pill').className,
        [...document.querySelectorAll('.actions button')].filter(b => !b.hidden).map(b => b.textContent).join(),
        document.querySelector('p.note:not([hidden])')?.textContent, document.querySelectorAll('td.act button').length,
        ${msg}]`);
    check(stopped.join('|') === 'pill|Run,Refresh|Slots can be switched while One ROM runs.|0|',
        `Stop: the grey Stopped pill, Run, the note and no Serve buttons (${stopped.join('|')})`);
    check(await ui.eval(`document.querySelector('.bar .pill').textContent`) === 'One ROM: Stopped',
        'the header pill follows');
    await shot(ui, 'stopped-light');
    await scheme(ui, 'dark');
    await shot(ui, 'stopped-dark');
    await scheme(ui, 'light');
    await inFrame(ui, click('Run'));
    await frameUntil(ui, `document.querySelector('.card .pill').textContent === 'Running' && ${read}
        && document.querySelectorAll('td.act button').length === 3`, 15000);
    check(true, 'Run: Running, with the Serve buttons');

    // Identifying, another firmware, and One ROM without its USB plugin
    await ui.eval(`(async () => { window.fake.setTarget(${fakeTargets}.identifying); return true; })()`);
    await frameUntil(ui, `document.querySelector('.card .pill').textContent === 'Identifying'`, 5000);
    check(await inFrame(ui, `document.querySelector('.card .pill').className + '|'
        + [...document.querySelectorAll('button')].filter(b => b.offsetParent && !b.disabled).length`) === 'pill warn|0',
    'Identifying: the amber pill and every button disabled');
    await shot(ui, 'identifying');
    await ui.eval(`(async () => { window.fake.setTarget(${fakeTargets}.pico); return true; })()`);
    await frameUntil(ui, `document.querySelector('.card').hidden`, 5000);
    check(await inFrame(ui, `[...document.querySelectorAll('.card')].filter(c => !c.hidden).map(c => c.innerText).join()`)
        === 'One ROM not found.', 'another firmware: One ROM not found. in place of the card');
    await shot(ui, 'other-firmware');
    await ui.eval(`(async () => { window.fake.setTarget({ ...${fakeTargets}.running, services: [[1, 0]] }); return true; })()`);
    await frameUntil(ui, `/No response over I2C/.test(${msg})`, 5000);
    check(await inFrame(ui, `${msg} + '|' + document.querySelector('.card .pill').textContent + '|'
        + document.querySelector('tbody').innerText.trim()`)
        === 'No response over I2C. Check One ROM.|Running|Not read.',
    'One ROM without its USB plugin: the message, Running and Not read.');
    await shot(ui, 'no-usb-plugin');
    await ui.eval(`(async () => { window.fake.setTarget(${fakeTargets}.running); return true; })()`);
    await frameUntil(ui, read, 15000);

    // Airfrog closes the extension UI's connection alone.
    await ui.eval('[...window.fake.sessions].at(-1).close(1006), true');
    await frameUntil(ui, `document.querySelector('.card > .msg').className === 'msg bad'`, 5000);
    const lost = await inFrame(ui, `${msg} + '|' + [...document.querySelectorAll('.card button')]
        .filter(b => b.offsetParent && !b.disabled).length`);
    check(/\.\|0$/.test(lost) && lost.length > 3, `the connection's close is displayed and every button disabled (${lost})`);
    await shot(ui, 'connection-closed');

    // Airfrog reconnects: the extension UI reloads, connects again and reads One ROM.
    await inFrame(ui, `document.body.dataset.before = '1', true`);
    await ui.eval('window.fake.closeAll(1001), true');
    await frameUntil(ui, `!document.body.dataset.before && ${read}`, 20000);
    check(true, 'the extension UI reloads and reads One ROM again when Airfrog reconnects');

    // Failed Stop and Run: One ROM restarts as it was.
    const stuck = await open('&stuck');
    await frameUntil(stuck, read, 15000);
    await inFrame(stuck, click('Stop'));
    await frameUntil(stuck, `/Failed to stop One ROM\\./.test(${msg}) && !/Reading/.test(document.body.innerText)`, 20000);
    check(true, 'a failed Stop: Failed to stop One ROM.');
    await shot(stuck, 'stop-failed');
    const stuckStopped = await open('&stuck&target=bootloader');
    await frameUntil(stuckStopped, read, 15000);
    await inFrame(stuckStopped, click('Run'));
    await frameUntil(stuckStopped, `/Failed to start One ROM\\./.test(${msg})`, 20000);
    check(true, 'a failed Run: Failed to start One ROM.');

    // Outside the Airfrog UI
    const alone = await cdp.open(UI);
    await alone.until(`/Open this extension from its tab in the Airfrog UI\\./.test(document.body.innerText)`, 15000);
    check(await alone.eval(`[...document.querySelectorAll('button')].filter(b => b.offsetParent)
        .map(b => b.textContent + ':' + b.disabled).join() + '|' + document.querySelector('.card .pill').hidden`)
        === 'Refresh:true|true', 'outside the Airfrog UI: its message, no pill, no Stop or Run, Refresh disabled');
    await alone.call('Emulation.setDeviceMetricsOverride', { width: 720, height: 500, deviceScaleFactor: 1, mobile: false });
    await shot(alone, 'outside-airfrog-ui');

    for (const p of [ui, stuck, stuckStopped, alone]) {
        const errors = p.console.filter(l => l.startsWith('EXCEPTION'));
        check(errors.length === 0, `no exceptions (${errors.join(' | ')})`);
    }
} catch (e) {
    failures++;
    process.stdout.write(`FAIL ${e.message}\n`);
} finally {
    cdp.close();
    chrome.kill();
    server.kill();
    uiServer.close();
    uiServer.closeAllConnections?.();
    await new Promise(r => setTimeout(r, 300));
    fs.rmSync(tmp, { recursive: true, force: true });
}
process.stdout.write(failures ? `${failures} FAILED\n` : 'all passed\n');
process.exit(failures ? 1 : 0);
