// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Tests js/site/download.js, with a short limit.
//
// Usage: node --test 'tests/*.test.mjs'

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import { fetchWithin, importWithin } from '../js/site/download.js';

const LIMIT = 300;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const server = http.createServer(async (req, res) => {
    if (req.url === '/silent') return;
    if (req.url === '/missing') {
        res.writeHead(404, 'Not Found').end();
        return;
    }
    res.writeHead(200, { 'Content-Length': 5, 'Content-Type': 'text/plain' });
    res.write('[');
    if (req.url === '/slow') {
        for (const c of '1,2]') {
            await sleep(LIMIT * 0.6);
            res.write(c);
        }
        res.end();
    } else if (req.url === '/cut') {
        await sleep(20);
        res.destroy();
    }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'download-')));
after(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true });
});
const at = (p) => `http://127.0.0.1:${server.address().port}${p}`;
const within = { timeoutMs: LIMIT };
const timedOut = (url) => ({ timedOut: true, message: `Failed to fetch ${url} (timed out)` });

test('a server that accepts the connection and doesn\'t answer', async () => {
    await assert.rejects(fetchWithin(at('/silent'), within), timedOut(at('/silent')));
});

test('a server that stops part way through the body', async () => {
    const response = await fetchWithin(at('/stalled'), within);
    assert.equal(response.ok, true);
    assert.equal(response.headers.get('content-type'), 'text/plain');
    await assert.rejects(response.arrayBuffer(), timedOut(at('/stalled')));
});

test('a server that takes longer than the limit but keeps sending', async () => {
    assert.deepEqual(await (await fetchWithin(at('/slow'), within)).json(), [1, 2]);
});

test('an HTTP error, a connection that closes and a server that can\'t be reached', async () => {
    const response = await fetchWithin(at('/missing'), within);
    assert.deepEqual([response.ok, response.status, response.statusText], [false, 404, 'Not Found']);
    await assert.rejects((await fetchWithin(at('/cut'), within)).arrayBuffer(), e => !e.timedOut);
    await assert.rejects(fetchWithin('http://127.0.0.1:1/', within), e => !e.timedOut);
});

test('an import, one that doesn\'t finish and one whose download stalls', async (t) => {
    const url = (name, text) => {
        fs.writeFileSync(path.join(dir, name), text);
        return pathToFileURL(path.join(dir, name));
    };
    // Node's fetch() doesn't read files. This one sends each byte in turn, so a
    // module takes longer than the limit to arrive.
    const { fetch } = globalThis;
    t.after(() => { globalThis.fetch = fetch; });
    let stalls = false;
    globalThis.fetch = async (file, { signal }) => {
        const bytes = fs.readFileSync(new URL(file));
        return new Response(new ReadableStream({
            async start(controller) {
                signal.addEventListener('abort', () => controller.error(signal.reason));
                for (const i of [0, 1, 2]) {
                    await sleep(LIMIT * 0.6);
                    if (!stalls) controller.enqueue(bytes.subarray(i, i + 1));
                }
                if (!stalls) controller.close();
            },
        }));
    };
    assert.equal((await importWithin(url('a.mjs', 'export const a = 1;'), LIMIT)).a, 1);
    const hangs = url('b.mjs', `await new Promise(r => setTimeout(r, ${LIMIT * 3}));`);
    await assert.rejects(importWithin(hangs, LIMIT), timedOut(hangs));
    await assert.rejects(importWithin(url('c.mjs', 'throw new Error("no");'), LIMIT), { message: 'no' });
    stalls = true;
    const stalled = url('d.mjs', 'export const d = 1;');
    await assert.rejects(importWithin(stalled, LIMIT), timedOut(stalled));
});
