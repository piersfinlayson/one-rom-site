// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Downloads that fail when nothing is received for DOWNLOAD_TIMEOUT_MS, for a
// server that doesn't answer or stops part way.

export const DOWNLOAD_TIMEOUT_MS = 15000;

/** A download that received nothing in time. */
export class TimedOutError extends Error {
    constructor(url) {
        super(`Failed to fetch ${url} (timed out)`);
        this.timedOut = true;
    }
}

/**
 * fetch(), with the limit. The limit applies until the body is read.
 * @param {string|URL} url
 * @param {object} [options] - fetch()'s, and timeoutMs
 * @returns {Promise<{ok: boolean, status: number, statusText: string, headers: Headers,
 *          arrayBuffer: function(): Promise<ArrayBuffer>, json: function(): Promise<any>}>}
 * @throws {TimedOutError} and what fetch() throws
 */
export async function fetchWithin(url, { timeoutMs = DOWNLOAD_TIMEOUT_MS, ...options } = {}) {
    const abort = new AbortController();
    let timedOut = false;
    let timer = null;
    const received = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            timedOut = true;
            abort.abort();
        }, timeoutMs);
    };
    const failed = (error) => {
        clearTimeout(timer);
        return timedOut ? new TimedOutError(url) : error;
    };
    let response;
    received();
    try {
        response = await fetch(url, { ...options, signal: abort.signal });
    } catch (error) {
        throw failed(error);
    }
    received();

    const arrayBuffer = async () => {
        const chunks = [];
        try {
            const reader = response.body.getReader();
            for (;;) {
                received();
                const { done, value } = await reader.read();
                if (done) break;
                chunks.push(value);
            }
        } catch (error) {
            throw failed(error);
        }
        clearTimeout(timer);
        return await new Blob(chunks).arrayBuffer();
    };
    return {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        arrayBuffer,
        json: async () => JSON.parse(new TextDecoder().decode(await arrayBuffer())),
    };
}

/**
 * import(), with the limit. A browser doesn't report how much of a module it
 * has received, so the module is downloaded first and import() reads it from
 * the browser's cache. The import fails when none of the files in the module's
 * directory finishes loading in time.
 * @param {string|URL} url
 * @param {number} [timeoutMs]
 * @returns {Promise<object>} the module
 * @throws {TimedOutError} and what import() throws
 */
export async function importWithin(url, timeoutMs = DOWNLOAD_TIMEOUT_MS) {
    const address = import.meta.resolve(url);
    await (await fetchWithin(address, { timeoutMs })).arrayBuffer();
    return new Promise((resolve, reject) => {
        const directory = new URL('./', address).href;
        let timer = null;
        const received = () => {
            clearTimeout(timer);
            timer = setTimeout(() => reject(new TimedOutError(url)), timeoutMs);
        };
        const observer = new PerformanceObserver((list) => {
            if (list.getEntries().some(entry => entry.name.startsWith(directory))) received();
        });
        observer.observe({ type: 'resource' });
        received();
        import(url).then(resolve, reject).finally(() => {
            clearTimeout(timer);
            observer.disconnect();
        });
    });
}
