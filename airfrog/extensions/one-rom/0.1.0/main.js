// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The One ROM extension's UI, in the Airfrog UI's One ROM tab.

import { Airfrog, FIRMWARE, Firmware, addStyle } from './deps.js';
import { OneRomView } from './view.js';

addStyle();
document.title = FIRMWARE[Firmware.ONE_ROM].name;
const view = new OneRomView();
document.body.replaceChildren(view.element);
view.update();
try {
    const airfrog = await Airfrog.connectExtension();
    airfrog.addEventListener('target', () => view.update());
    airfrog.addEventListener('close', (e) => {
        view.setAirfrog(null);
        view.msg.say(e.detail.message, 'bad');
    });
    view.setAirfrog(airfrog);
} catch (e) {
    view.msg.say(e.message, 'bad');
}
