// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The Airfrog client library and release 0.2.0's Airfrog internal JS setup
// module, for the Airfrog UI's styles and page helpers.

import { AIRFROG_MANIFEST_URL } from '/js/site/airfrog.js';
import { fetchWithin, importWithin } from '/js/site/download.js';

const airfrogManifest = await fetchWithin(AIRFROG_MANIFEST_URL).then(r => r.json());
const library = new URL('v0.1.0/', airfrogManifest.js_library);
const [{ SETUP_MODULE }, { MODELS }] = await Promise.all([
    importWithin(new URL('urls.js', library)),
    importWithin(new URL('schema.js', library)),
]);
// Every model of a release serves the same setup module.
const model = Object.values(MODELS).find(v => v.key).key;
const [client, picoflash, messages, targetState, setup] = await Promise.all([
    importWithin(new URL('airfrog.js', library)),
    importWithin('https://picoflash.org/releases/v0.2.0/pkg/airfrog-transport.js'),
    importWithin(new URL('messages.js', library)),
    importWithin(new URL('target-state.js', library)),
    importWithin(SETUP_MODULE.replace('{model}', model).replace('{release}', '0.2.0')),
]);

export const { Airfrog, Firmware, Operation, Service, TargetInfo } = client;
export const { AirfrogTarget } = picoflash;
export const { FIRMWARE, RUNNING, STOPPED, TARGET_CARD, VALUES } = messages;
export const { mcuName } = targetState;
export const { addStyle, dom, format } = setup;
