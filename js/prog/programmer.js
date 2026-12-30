// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// =============================================================================
// ARCHITECTURAL NOTES / KNOWN ISSUES
// -----------------------------------------------------------------------------
// This file has grown organically and would benefit from a focused refactor.
// Issues are recorded here so they can be picked up as separate pieces of work.
//
// 1. The state model conflates "user intent" with "current display state".
//    There is no single place that stores "what the user chose" separately
//    from "what the <select> currently shows".
//    On every re-detect (e.g. after a flash) applyDetectedDeviceToCustom
//    rebuilds model -> PCB -> MCU -> version -> ROM type from the connected
//    device, emptying and repopulating each dropdown. With no stored intent, a
//    repopulate can only reconstruct a selection from whatever source it
//    happens to consult.
//
//    Today this is harmless for model, PCB, MCU and ROM type - but ONLY because
//    a re-read returns exactly what the user just programmed, so the device
//    report and the user's choice coincide. That is a property of the domain,
//    not a guarantee of the design. The one deliberate override - debrick,
//    setting fields by hand to flash a device that reports nothing useful -
//    self-corrects once flashed.
//
//    Where intent genuinely diverges from the device, it has been patched
//    field by field rather than modelled once:
//      - version:  versionIntent (upgrade, or testing a build not yet latest)
//      - plugins:  systemPluginIntent / userPluginIntent (a build-time choice
//                  the device read does not dictate)
//      - ROM type: previousRomType + updateRomTypes' previousValue - preservation
//                  across a repopulate, which suffices only because of the
//                  read-back convergence above
//    Three overlapping ad-hoc mechanisms now do by hand what one intent model
//    would do once.
//
//    Why this stays a KNOWN ISSUE and is not "done": any new field, or any
//    detection path that does not report back exactly what was programmed,
//    reintroduces the silent-loss bug and needs yet another bolt-on. The
//    eventual fix is a single intent model - store intent per field on genuine
//    user change; on every repopulate re-apply it against the available options
//    (keep it if still offered, else fall back WITHOUT forgetting it). It is
//    deferred, not unnecessary: deferred because the damage is contained (see
//    note 2 - a build whose form was repopulated under it can no longer be
//    programmed or saved, so a stale selection forces a rebuild rather than a
//    wrong flash), not because the conflation has gone away.
//
//    Any such mechanism relies on the user-change path being distinguishable
//    from the programmatic-repopulate path: user changes fire the 'change'
//    listeners; populate code sets .value directly and must NOT dispatch
//    'change'. versionIntent and the plugin intents already depend on this.
//
//    (CS logic selects and the size handling radios are static markup - their
//    options never change, so they are never repopulated and need no handling.
//    CS was once lost for an unrelated reason: hideCs() cleared the values as a
//    side effect of hiding the rows; it no longer does.)
//
// 2. Built firmware is only valid for the configuration it was built from.
//    CustomImageManager.builtFirmware is paired with builtFrom, a signature of
//    every input the build consumed (configSignature). hasCurrentBuild() gates
//    Program and Save on the two still agreeing.
//
//    This exists because the form changes without the user touching it - see
//    note 1 - so "the user has not edited anything" is not a safe proxy for
//    "the image still matches the form". Signature comparison is used in
//    preference to invalidating on every change event, because the repopulate
//    after a successful flash re-applies identical values, and binning a
//    perfectly good image there would be a false positive.
//
//    The ROM file is identified by a generation counter, not its name or size:
//    rebuilding a ROM from source yields the same filename, and ROM images are
//    a fixed size, so neither can tell two selections apart. Note also that a
//    file input only fires 'change' when its value differs - and its value is
//    the path - so onRomFileChange clears it, or re-selecting the same file
//    after editing it would be silently ignored.
//
// 3. A device read performed during an operation must not touch the page.
//    readAndDisplayDeviceInfo repopulates the tabs via applyDetectedDeviceToCustom
//    (note 1), which is correct for the Connect button but destroys user state
//    if called mid-operation. readAndParseDevice is the side-effect-free read,
//    and is what the pre-programming board check uses. Keep display logic in the
//    former and reads in the latter; do not call the former from an operation.
//
//    readAndParseDevice throws only if the flash could not be READ. Flash that
//    reads but cannot be interpreted returns a null summary, because callers
//    treat "I could not talk to the board" and "this board is not running
//    firmware I understand" very differently.
//
// 4. DeviceSummary.can_run means different things on Ice and Fire, and the name
//    matches neither. It is is_usb_run_capable(): on Fire it reports whether a
//    system plugin is present; on Ice it is always false, because an Ice only
//    ever presents as an STM32 DFU bootloader and so can never run over USB.
//
//    It does NOT mean "manageable over USB", and it is not the v1 USB DFU
//    support flag, which the parser does not surface at all - that has to be
//    read out of the image by hand (assertIceImageSupportsUsb). can_run has
//    caused three bugs by being assumed to be one of those: it rejected every
//    Ice image, it made restart-after-programming throw on Ice, and it left the
//    Run button showing on Ice. Every consumer here works around it; the fix
//    belongs on the Rust side.
//
// 5. The plugin catalogue loads in the background (loadPluginsInBackground),
//    deliberately, so that a slow or failed fetch cannot block or break the
//    device auto-fill. The consequence is that selectedSystemPlugin is null
//    until it lands. Building in that window produces an image with no plugins,
//    and its signature (note 2) records none - so when the catalogue arrives and
//    the intent is applied, the build immediately goes stale. Suspected but not
//    confirmed; hasCurrentBuild() logs which field moved, so the console will
//    say 'systemPlugin' if this is what has happened.
//
// 6. The pre-programming board check (confirmBoardBeforeProgramming) compares
//    the board the image being flashed is for against the board's own type. A
//    commissioned Fire records its type in OTP, so the check uses that whatever
//    the flash contains, blank included.
//
//    An uncommissioned board, or an Ice, is only identifiable from the firmware
//    already on it. There is no other hardware identifier to interrogate, so the
//    check compares what the board's CURRENT firmware claims. Two consequences
//    follow:
//
//    - A board that has already been mis-flashed claims to be whatever was
//      wrongly put on it. The check therefore fires on exactly the case where
//      the user is right and the board is lying - de-bricking - and cannot tell
//      that apart from a user about to make the original mistake. So it WARNS
//      and allows, as blocking would prevent the repair it exists to make rarer.
//    - A blank or unreadable board cannot be checked at all. That case falls
//      back to asking the user to check the silkscreen, which is why the
//      revision letter is derived from the board name (boardRevisionLabel).
//
//    Both sides of the comparison come from the WASM parser, never from the
//    dropdowns, so the check works identically on all four tabs - including
//    URL and Local, which only ever knew the MCU.
//
// 7. On Fire, the USB PID *is* the run state: f540 stopped, f542 running. Any
//    lookup that pins the PID a device was last seen with therefore cannot find
//    it after a reboot - the PID has changed by definition. This is why
//    UnifiedProgrammer.connect() matches getDevices() against the whole One ROM
//    PID list (ONEROM_USB_DEVICES) rather than the cached PID, and it is why
//    Stop and Run used to put up a device picker every single time.
//
//    Reconnecting therefore goes through rebootAndReconnect(), which waits for
//    a device that was NOT in getDevices() before the reboot and whose PID
//    differs. That excludes the outgoing device, a second One ROM, and the
//    ghosts Chrome on Linux keeps when it misses a udev remove. It reconnects
//    silently provided the target mode's PID has been authorised before, which
//    matters because after a flash there is no user activation left and a
//    picker may not be permitted to appear at all.
// =============================================================================

import { compareChips } from '/js/site/utils.js'
import { fetchWithin } from '/js/site/download.js'
import { loadWasm } from '/js/site/wasm.js'
import { addOneRomControl, update as updateOneRomControls, useOneRom } from '/js/prog/oneRomUse.js'

const ONEROM_RELEASES_MANIFEST_URL = 'https://images.onerom.org/releases.json';

// Create a USB dfu device object
let dfu = new UnifiedProgrammer();

// Initialize WASM.
//
// The module must be initialised exactly once. Initialising it more than once -
// and especially concurrently - corrupts wasm-bindgen's memory (double frees,
// out-of-bounds access). Both the top-level parse path and the Custom Image
// Manager therefore share this single init promise and the one module instance.
let wasmInitialized = false;
let parse_firmware;
let parse_image_file;
let flash_plan;
let resolve_plugin_label;
let wasmModule = null;

// Used to autodetect device properties from the connected device and pre-
// populate the relevant fields in the relevant tabs.
let detectedDevice = null;

// Counts presses of Connect and Detect. A tab takes a device's board size once
// per press, so a device read after Stop, Run or programming leaves the user's
// Board Size choice alone.
let connectCount = 0;

const wasmReady = (async function() {
    const wasm = await loadWasm();
    wasmModule = wasm;
    parse_firmware = wasm.parse_firmware;
    parse_image_file = wasm.parse_image_file;
    flash_plan = wasm.flash_plan;
    resolve_plugin_label = wasm.resolve_plugin_label;
    wasmInitialized = true;
    return wasm;
})();

// Reference to the text boxes, button and progress bar
const mcuSelectBox = document.getElementById('mcuSelectBox');
const pageSizeBox = document.getElementById('pageSizeBox');
const connectProgramButton = document.getElementById('connectProgramButton');
const progressBar = document.getElementById('progressBar');
const connectProgressBar = document.getElementById('connectProgressBar');
const wifiHost = document.getElementById('wifiHost');
const connectOverInputs = [...document.querySelectorAll('input[name="connectOver"]'), wifiHost];

// Whether Connect and every other control reach One ROM through Airfrog
// rather than USB.
function airfrogChosen() {
    return document.querySelector('input[name="connectOver"]:checked').value === 'airfrog';
}


try {
    wifiHost.value = localStorage.getItem('airfrogHost') ?? '';
    if (localStorage.getItem('connectOver') === 'airfrog') {
        document.querySelector('input[name="connectOver"][value="airfrog"]').checked = true;
    }
} catch (e) {
    // Storage unavailable: the choice and host aren't remembered
}
wifiHost.classList.toggle('hidden', !airfrogChosen());
document.querySelectorAll('input[name="connectOver"]').forEach(radio => radio.addEventListener('change', () => {
    try {
        localStorage.setItem('connectOver', airfrogChosen() ? 'airfrog' : 'usb');
    } catch (e) {
        // Storage unavailable: the choice isn't remembered
    }
    wifiHost.classList.toggle('hidden', !airfrogChosen());
    // Choosing USB ends the connection through Airfrog. Either way the device
    // panel describes the other connection, so it goes.
    if (!airfrogChosen()) {
        dfu.closeWifi();
    }
    hideDevice();
    showWifiStatus(null);
}));

// The alert's prefix when connecting through Airfrog fails.
const AIRFROG_CONNECT_FAILED = 'Failed to connect to Airfrog: ';

// Alerts error after prefix, or after AIRFROG_CONNECT_FAILED where Airfrog
// didn't connect.
function alertStage(prefix, error) {
    alertFailure(error.airfrogConnect ? AIRFROG_CONNECT_FAILED : prefix, error);
}

// An error whose alert is its message alone, without the control's prefix.
function alone(text) {
    return Object.assign(new Error(text), { alone: true });
}

function alertFailure(prefix, error) {
    alert(error.alone ? error.message : prefix + (error.message || error));
}

// Opens Airfrog's window for the host entered, unless the connection over
// WiFi to that host is open already. Call it from a click, before anything
// else is awaited, as a browser opens a window only then.
async function connectWifi() {
    const host = wifiHost.value.trim() || wifiHost.placeholder;
    if (dfu.isWifi() && dfu.airfrog.getHost() === host) {
        await dfu.connect(false);
        return;
    }
    if (window.AirfrogModules === undefined) {
        throw alone("One ROM Web's Airfrog support is still loading. Retry shortly.");
    }
    if (!window.AirfrogModules) {
        throw alone("One ROM Web's Airfrog support failed to load. Reload One ROM Web then retry.");
    }
    try {
        localStorage.setItem('airfrogHost', host);
    } catch (e) {
        // Storage unavailable: the host isn't remembered
    }
    const connecting = dfu.connectWifi(host);
    showWifiStatus("Continue in the Airfrog's pop-up window.");
    try {
        await connecting;
    } catch (error) {
        // Closes Airfrog's window too
        dfu.closeWifi();
        throw error;
    } finally {
        showWifiStatus(null);
    }
}

// Connects over the connection chosen. USB always asks which device.
async function connectDevice() {
    if (airfrogChosen()) {
        await connectWifi();
    } else {
        showWifiStatus(null);
        await dfu.connect(true);
    }
}

// Stop and Run each have two identical controls: one in the Device section and
// a duplicate beside the Program button (so the user doesn't have to scroll up
// to realise the device must be Stopped before programming). Each logical
// button is backed by a LIST of elements that are toggled and wired in
// lockstep; a shared click handler drives every element in the list. Adding a
// third location later is just adding its ID here - no logic changes needed.
const stopButtons = ['stopBtn', 'progStopBtn'].map(id => document.getElementById(id));
const runButtons = ['runBtn', 'progRunBtn'].map(id => document.getElementById(id));

// Get references to tab elements
const tabButtons = document.querySelectorAll('.tab-button');
const tabInputs = document.querySelectorAll('.tab-input');

// When the button is clicked
connectProgramButton.addEventListener('click', () => useOneRomClaimed(startUpdate));

async function connectAndRead() {
    // Over USB the Connect button is where the user chooses which device to
    // talk to, so it always asks. Run and Stop must not - see rebootAndRead.
    await connectDevice();
    connectCount++;
    if (dfu.isUnreachable()) {
        await displayUnreachable();
        return;
    }
    await readAndReleaseDevice();
}

// Reboot into the requested mode and show what came back, without asking the
// user to pick the device again: they already chose it, and the reboot only
// changed the mode it presents as.
//
// Deliberately does NOT fall back to the picker when the reattach fails. By that
// point the click's user activation is gone - spent by the reboot's own connect,
// or timed out waiting for a device that was never going to appear - so asking
// for one throws a SecurityError instead of showing anything. The reboot itself
// has already succeeded, so the honest thing is to say so and let the user's
// next click be a fresh gesture that can grant the new mode's PID. It only
// happens once per mode per origin; after that the reattach is silent.
async function rebootAndRead(stopped) {
    let reconnected;
    try {
        reconnected = await dfu.rebootAndReconnect(stopped);
    } catch (error) {
        if (!error.notManageable) {
            throw error;
        }
        // One ROM started but doesn't support Airfrog
        await displayUnreachable();
        return;
    }
    if (!reconnected) {
        hideDevice();
        alert(stopped
            ? 'One ROM has been stopped, but cannot reconnect automatically.  Press Connect to re-connect manually.'
            : 'One ROM has been restarted, but cannot reconnect automatically.  Press Connect to re-connect manually.');
        return;
    }
    await readAndReleaseDevice();
}

// Read and display the connected device, then let go of it: holding the handle
// open would stop anything else - including the device itself rebooting - from
// using it.
async function readAndReleaseDevice() {
    await readAndDisplayDeviceInfo();
    await dfu.disconnect();
    document.getElementById('connectBtn').textContent = 'Reconnect';
}

// One use of One ROM, as useOneRom(). Over Airfrog the use also holds the
// target's claim from its first step to its end, as beginUse() describes.
function useOneRomClaimed(operation) {
    return useOneRom(async () => {
        dfu.beginUse();
        try {
            return await operation();
        } finally {
            dfu.endUse();
        }
    });
}

// The line under the device buttons about the connection over WiFi, red when
// error is true. null hides it.
function showWifiStatus(text, error = false) {
    const status = document.getElementById('wifiStatus');
    status.textContent = text ?? '';
    status.classList.toggle('hidden', text === null);
    status.classList.toggle('error', error);
}

// The device summary's Connection row, for the connection in use.
function showConnection() {
    document.getElementById('deviceConnection').textContent = dfu.isWifi()
        ? `Airfrog ${dfu.airfrog.getHost()}` : 'USB';
}

// Hides the device panel with the buttons that act on it.
function hideDevice() {
    document.getElementById('deviceSummary').classList.add('hidden');
    document.getElementById('deviceDetails').classList.add('hidden');
    stopButtons.forEach(btn => btn.classList.add('hidden'));
    runButtons.forEach(btn => btn.classList.add('hidden'));
}

dfu.onWifiOpen = () => showWifiStatus(null);

// A connection over WiFi closed: from Airfrog's window or Airfrog itself,
// with error, or from this page, with null. The device panel is no longer
// current.
dfu.onWifiClose = (error) => {
    showWifiStatus(error ? `Disconnected from Airfrog: ${error.message}` : null, true);
    hideDevice();
};

// Over WiFi, Airfrog reaches neither One ROM's firmware nor its boot ROM, so
// nothing can be read. Stop resets One ROM into its bootloader.
async function displayUnreachable() {
    showConnection();
    displayUninterpretableFirmware(`✘ - ${dfu.unreachedText()}`);
    await dfu.disconnect();
    stopButtons.forEach(btn => btn.classList.remove('hidden'));
    runButtons.forEach(btn => btn.classList.add('hidden'));
}

function updateDeviceButtons() {
    const inRunMode = dfu.isRunMode();
    const canRun = detectedDevice?.canRun ?? false;

    // Running and stopping over USB is Fire-only: Ice always presents in STM32
    // DFU bootloader mode. canRun cannot stand in for this - on Ice it reports
    // the v1 USB DFU build flag, which is true for any USB-programmable Ice.
    const isFire = detectedDevice?.model === 'fire';

    stopButtons.forEach(btn => btn.classList.toggle('hidden', !isFire || !inRunMode));
    runButtons.forEach(btn => btn.classList.toggle('hidden', !isFire || inRunMode || !canRun));

    updateOneRomControls();
}

async function stopDevice() {
    try {
        await rebootAndRead(true);
    } catch (error) {
        alert('Failed to stop One ROM. ' + (error.message || error));
    }
}

async function runDevice() {
    try {
        await rebootAndRead(false);
    } catch (error) {
        alert('Failed to run One ROM. ' + (error.message || error));
    }
}

// Parse a One ROM firmware image held in memory.
//
// parse_image_file reads an image as readAndParseDevice's parser reads a
// device, so the image and the device it is destined for are described by
// identical code and their fields are directly comparable - no normalisation
// between the two. It understands both firmware generations: v1 (Original) and
// v2 (Schema). It also marks an image corrupt where its slots don't match its
// length.
//
// Returns the parsed DeviceSummary, or null if the image could not be parsed.
async function parseFirmwareImage(fileArr) {
    // The parser lives in the WASM module, initialised once at page load. This
    // runs before any device contact, so it can be reached before that has
    // resolved. Awaited outside the try: a module that fails to load should
    // surface as itself, not as an unparseable image.
    await wasmReady;

    try {
        return await parse_image_file(new Uint8Array(fileArr));
    } catch (error) {
        console.warn('Firmware image parse failed:', error);
        return null;
    }
}

// Validate a firmware image before flashing it. Returns its parsed summary, so
// the caller can compare the image against the board without parsing twice.
//
// Version, corruption, board and MCU all come from the WASM parser, which
// understands both firmware generations. This previously hand-decoded the v1
// "SDRR" info struct at fixed offsets to get the MCU - which could only ever
// describe v1 firmware, and duplicated, less accurately, what the parser does.
//
// The one thing still read from the raw image is the Ice USB DFU support flag,
// which the parser does not surface - see assertIceImageSupportsUsb.
async function validateFirmware(fileArr, mcuVariant) {
    const summary = await parseFirmwareImage(fileArr);

    // A One ROM Lab image is refused too, as this programs One ROM firmware.
    if (summary === null || summary.firmware !== 'onerom' || !summary.version) {
        throw ("Error: Invalid One ROM .bin file (not recognisable One ROM firmware)");
    }

    // Parse errors mean we cannot trust anything the image says about itself,
    // including the board it is for - so it is not a basis for flashing.
    if (summary.corrupt) {
        throw ("Error: Invalid One ROM .bin file (" + summary.parse_errors.join('; ') + ")");
    }

    // MCU: the parser reports the variant for Ice (v1) and the family - always
    // RP2350 - for Fire (v2). Both forms are exactly what the tabs supply, so
    // this is a direct comparison.
    if (!summary.mcu) {
        throw ("Error: Invalid One ROM .bin file (firmware does not identify its MCU)");
    }

    if (summary.mcu !== mcuVariant) {
        throw ("Error: One ROM firmware is for wrong MCU variant (Firmware is for " +
                summary.mcu + ", expected " + mcuVariant + ")");
    }

    // Ice only: refuse an image built without USB DFU support. Flash one and the
    // board can only be recovered with the B0/3V3 jumper, so this is an error,
    // not a warning.
    //
    // This does not apply to Fire, where USB is a plugin: an image without one
    // simply drops to BOOTSEL when it sees VBUS, so the board stays manageable
    // and such an image is perfectly valid to flash.
    //
    // The board check cannot cover this. A USB-less image built for a USB Ice
    // board matches that board, so it would pass silently - and the board check
    // warns rather than blocks in any case.
    if ((summary.model || '').toLowerCase() === 'ice') {
        assertIceImageSupportsUsb(new Uint8Array(fileArr));
    }

    return summary;
}

// Verify a v1 (Ice) firmware image was built with USB DFU support.
//
// The flag is read directly from the image because it is not carried by
// DeviceSummary, and the device cannot answer for it either: what a board
// presents as describes the firmware being replaced, not the one going on.
//
// Layout, all little-endian:
//   0x200            v1 info struct, identified by an "SDRR" signature
//   0x200 + 0x38     pointer to extra_info, as a flash address
//   extra_info + 4   USB DFU support flag; 1 means supported
//
// Hardcoded offsets are normally a poor bet, but the v1 format is frozen - Ice
// is legacy and no further Ice firmware is expected - so there is nothing left
// to drift. The signature is checked first precisely because the offsets below
// are only meaningful if the struct really is where we think it is.
function assertIceImageSupportsUsb(view) {
    const INFO_BASE = 0x200;
    const EXTRA_INFO_PTR = INFO_BASE + 0x38;
    const STM32_FLASH_BASE = 0x08000000;
    const SIGNATURE = [0x53, 0x44, 0x52, 0x52];  // "SDRR"

    if (view.length < INFO_BASE + SIGNATURE.length) {
        throw ("Error: Invalid One ROM .bin file (too small to hold the info struct)");
    }

    for (let i = 0; i < SIGNATURE.length; i++) {
        if (view[INFO_BASE + i] !== SIGNATURE[i]) {
            throw ("Error: Invalid One ROM .bin file (missing \"SDRR\" signature at offset 0x200)");
        }
    }

    if (view.length < EXTRA_INFO_PTR + 4) {
        throw ("Error: Invalid One ROM .bin file (too small to hold an extra_info pointer)");
    }

    const pointer = view[EXTRA_INFO_PTR] |
                    (view[EXTRA_INFO_PTR + 1] << 8) |
                    (view[EXTRA_INFO_PTR + 2] << 16) |
                    (view[EXTRA_INFO_PTR + 3] << 24);

    // The pointer is a flash address; turn it into an offset within the image.
    const extraInfoOffset = pointer - STM32_FLASH_BASE;
    if (extraInfoOffset < 0 || extraInfoOffset + 5 > view.length) {
        throw ("Error: Invalid One ROM .bin file (extra_info pointer out of range: 0x" +
               (pointer >>> 0).toString(16) + ")");
    }

    if (view[extraInfoOffset + 4] !== 1) {
        throw ("Error: One ROM firmware provided does not support USB (Choose a firmware image that supports USB)");
    }
}

// The board revision is always the final component of the board name
// (fire-28-c -> C, fire-24-usb-b -> B), and is always silkscreened on the
// board, although it may be small and its form varies.
function boardRevisionLabel(boardName) {
    return boardName.split('-').pop().toUpperCase();
}

// Text for the case where the board and the image disagree about which board
// this is.
function boardMismatchMessage(boardHwRev, imageHwRev) {
    return 'Board mismatch\n\n' +
        'The firmware currently on this board says it is a ' + boardHwRev + ', ' +
        'but you are about to flash firmware for a ' + imageHwRev + '.\n\n' +
        'You probably only want to do this if this board was previously ' +
        'flashed with the wrong board\'s firmware, and you are now correcting ' +
        'that.\n\n' +
        'If you flash the wrong firmware you will have to de-brick One ROM ' +
        'before you can flash it again - see "How It Works" on this page for ' +
        'how.\n\n' +
        'Continue?';
}

// Text for the case where the image is for a board other than the one this
// board is commissioned as in OTP.
function boardCommissionedMismatchMessage(commissioned, imageHwRev) {
    return 'Board mismatch\n\n' +
        'This board is commissioned as a ' + commissioned + ', ' +
        'but you are about to flash firmware for a ' + imageHwRev + '.\n\n' +
        'One ROM won\'t start with firmware for another board. It stays ' +
        'stopped until it is programmed with ' + commissioned + ' firmware.\n\n' +
        'Continue?';
}

// Text for the case where the board cannot tell us what it is. There is no
// hardware identity to read - a One ROM is only identifiable from the firmware
// already on it - so the user is asked to check the silkscreen instead.
function boardUnverifiableMessage(imageHwRev) {
    const rev = boardRevisionLabel(imageHwRev);
    return 'Board type cannot be checked\n\n' +
        'This board has no firmware on it, or none that can be read, and a ' +
        'One ROM can only be identified from the firmware already on it.\n\n' +
        'You are about to flash firmware for a ' + imageHwRev + ', so please ' +
        'check the board is marked "' + rev + '". The marking is silkscreened ' +
        'on the board, but may be small.\n\n' +
        'If you flash the wrong firmware you will have to de-brick One ROM ' +
        'before you can flash it again - see "How It Works" on this page for ' +
        'how.\n\n' +
        'Continue?';
}

// Confirm with the user before programming, when the board and the image
// disagree about which board this is - or when the board cannot tell us. A
// commissioned board's type is the one in its OTP. An uncommissioned board's is
// what the firmware on it claims.
//
// Deliberately warn-and-allow, never block. On an uncommissioned board,
// flashing an image for a different board is exactly what recovering a
// mis-flashed board looks like, so refusing would prevent the very repair this
// check exists to make less necessary. It follows that a mismatch cannot be
// reported as an error: the board's firmware may be the one lying, and we
// cannot tell the two cases apart.
//
// boardSummary is the board as readAndParseDevice read it, null where its
// flash could not be parsed.
//
// Returns true to proceed with programming, false if the user cancelled.
function confirmBoardBeforeProgramming(imageSummary, boardSummary) {
    // With no board in the image there is nothing to compare, so there is no
    // basis on which to question the user. Should not arise for an image that
    // passed validateFirmware.
    if (!imageSummary.hw_rev) {
        console.warn('Image does not identify its board - skipping board check');
        return true;
    }

    // A commissioned board records its type in OTP. The image is checked against
    // that, whatever the flash contains - a blank board included.
    const commissioned = boardSummary?.commissioned_board;
    if (commissioned) {
        return commissioned === imageSummary.hw_rev ||
            confirm(boardCommissionedMismatchMessage(commissioned, imageSummary.hw_rev));
    }

    // A board's identity is only knowable from the firmware on it. Blank flash,
    // an unparseable image, and firmware that records no board all mean the same
    // thing here: we cannot verify, so we ask the user to check the silkscreen
    // instead of telling them what they have.
    //
    // A parse that hit errors is NOT one of those cases. Errors are recorded
    // per section ("Hardware Revision", "ROM Sets", "Pins", ...), so a failure
    // in one says nothing about another: a board reporting fire-24-usb-b whose
    // ROM sets failed to parse has still told us what it is. hw_rev is present
    // precisely when its own section parsed, which makes it the right test -
    // requiring a clean parse threw away an identity we plainly had, and told
    // the user we could not name a board the panel above had just named.
    const boardKnown = boardSummary !== null && !!boardSummary.hw_rev;

    if (boardKnown && boardSummary.hw_rev === imageSummary.hw_rev) {
        return true;
    }

    return confirm(boardKnown
        ? boardMismatchMessage(boardSummary.hw_rev, imageSummary.hw_rev)
        : boardUnverifiableMessage(imageSummary.hw_rev));
}

// The alert text for an error flash_plan throws.
function flashPlanErrorMessage(error) {
    if (error === 'second_chip_required') {
        return "Error: This image requires board size L.";
    } else if (error === 'too_large') {
        return "Error: This image is larger than the One ROM's flash.";
    } else {
        return "Error: " + error;
    }
}

// Programming succeeded but One ROM couldn't be read after it: alerts so and
// shows the success, then resets the button after 2 seconds.
function programmedNotRead() {
    setTimeout(() => alert("One ROM programmed. Failed to read One ROM after programming."), 100);
    dfuStatusHandler('Complete!');
    setTimeout(() => {
        dfuStatusHandler('Program');
    }, 2000);
}

// This function runs the update process. It is asynchronous because the operations inside take some time
async function startUpdate() {

    // Hide detected device info
    document.getElementById('deviceSummary').classList.add('hidden');
    document.getElementById('deviceDetails').classList.add('hidden');

    // Try to get the file and run the update sequence
    try {
        // Airfrog's window opens only from the click, so first
        if (airfrogChosen()) {
            await connectWifi();
        }

        // Variables to hold the firmware data and MCU variant
        let fileArr;
        let mcuVariant;
        
        // Determine which tab is currently active
        const activeTab = document.querySelector('.tab-button.active').getAttribute('data-tab');

        dfuStatusHandler("Retrieving");
        
        if (activeTab === 'url') {
            // URL tab: Download firmware from provided URL
            
            // Check MCU variant is selected
            mcuVariant = document.getElementById('mcuSelectUrl').value;
            if (mcuVariant == "") {
                throw ("Error: No MCU variant selected");
            }

            // Check URL is provided
            if (fileLocationBox.value == "") {
                throw ("Error: No URL provided");
            }

            // Fetch the firmware file from the URL
            let response;
            try {
                response = await fetchWithin(fileLocationBox.value);
            } catch (error) {
                console.warn('Firmware download failed:', error);
                if (error.timedOut) {
                    throw ("Error: Failed to download firmware file (timed out)");
                }
                throw ("Error: Couldn't download from this URL. The server may not allow downloads from other websites. Download the file and use the Local Firmware Image tab");
            }

            // Check for HTTP errors
            if (!response.ok) {
                if (response.status === 404) {
                    throw ("Error: Firmware file not found at the specified URL");
                } else if (response.status === 403) {
                    throw ("Error: Access denied to firmware file");
                } else {
                    throw ("Error: Failed to download firmware file (" + response.status + " " + response.statusText + ")");
                }
            }

            const contentType = response.headers.get('content-type') || '';
            if (contentType.startsWith('text/html')) {
                // Drive's direct download link is blocked cross-site as well
                if (new URL(fileLocationBox.value).hostname === 'drive.google.com') {
                    throw ("Error: Google Drive files can't be loaded from a URL. Download the file and use the Local Firmware Image tab");
                }
                throw ("Error: The URL returned a web page, not a firmware file. Use a direct download link");
            }

            // Get the firmware data as an array buffer
            try {
                fileArr = await response.arrayBuffer();
            } catch (error) {
                throw (error.timedOut ? "Error: Failed to download firmware file (timed out)" : error);
            }
            
        } else if (activeTab === 'file') {
            // Local File tab: Read firmware from uploaded file
            
            // Check MCU variant is selected
            mcuVariant = document.getElementById('mcuSelectFile').value;
            if (mcuVariant == "") {
                throw ("Error: No MCU variant selected");
            }
            
            // Check a file has been selected
            if (!fileUploadBox.files || fileUploadBox.files.length === 0) {
                throw ("Error: No file selected");
            }
            
            // Read the file data
            const file = fileUploadBox.files[0];
            fileArr = await file.arrayBuffer();
            
        } else if (activeTab === 'prebuilt') {
            // Pre-built Images tab: Download firmware from GitHub release
            
            // Check that a firmware has been selected through the dropdowns
            if (!PrebuiltManager.selectedArtifact) {
                throw ("Error: No firmware selected");
            }
            
            // Download the firmware and verify its SHA256 checksum
            fileArr = await PrebuiltManager.downloadAndVerify();
            
            // Convert MCU format from manifest (lowercase like "f446rc") to validation format (uppercase like "F446RC")
            mcuVariant = PrebuiltManager.selectedArtifact.mcu.toUpperCase();

        } else if (activeTab === 'custom') {
            // Custom Image tab: Use built firmware
        
            if (!CustomImageManager.hasCurrentBuild()) {
                throw ("Error: No firmware built for the current configuration - press Build Firmware");
            }
            
            fileArr = CustomImageManager.builtFirmware.buffer;
            mcuVariant = CustomImageManager.selectedMcu;

        } else if (activeTab === 'builder') {
            // ROM Slot Builder tab: Use built firmware

            if (!SlotBuilderManager.hasCurrentBuild()) {
                throw ("Error: No firmware built for the current configuration - press Build Firmware");
            }

            fileArr = SlotBuilderManager.builtFirmware.buffer;
            mcuVariant = SlotBuilderManager.selectedMcu;

        } else {
            throw ("Error: No firmware source provided");
        }

        // Validate the incoming image before touching the device. Its parse is
        // kept: the board check below compares it against the board itself,
        // rather than parsing the same bytes twice.
        const imageSummary = await validateFirmware(fileArr, mcuVariant);

        // Connect to the device
        await dfu.connect(false);

        // Programming needs the bootloader, so stop the device if it is running
        // rather than sending the user away to press Stop themselves. Rebooting
        // re-enumerates it under a different PID, hence the reconnect.
        const wasRunning = dfu.isRunMode();
        if (wasRunning) {
            dfuStatusHandler('Stopping');
            if (!await dfu.rebootAndReconnect(true)) {
                // Cannot recover here: showing a picker needs user activation,
                // and this click's is long gone - retrieving and parsing the
                // image happened first. The board is stopped, so a Connect will
                // authorise the bootloader PID and the next Program is silent.
                hideDevice();
                throw ("Error: One ROM has been stopped, but cannot reconnect automatically.  " +
                       "Press Connect to re-connect manually, then Program again.");
            }
        }

        // Read the board once, for its size and what it is. Re-read rather than
        // trusting detectedDevice from Connect: the user may have swapped boards
        // since. readAndParseDevice leaves the page alone, so this cannot
        // disturb the user's selections mid-Program.
        const { summary: boardSummary } = await readAndParseDevice({
            onPhase: (phase) => dfuStatusHandler(phase)
        });

        // Plan the flash operations for the board's size. This comes before the
        // board check below so an image too large for the board fails without a
        // board mismatch dialog. A Fire is an RP2350. Ice programs with DFU and
        // doesn't use a plan.
        let plan = null;
        if (dfu.getDeviceType() === 'Fire') {
            try {
                plan = flash_plan(new Uint8Array(fileArr), 'RP2350',
                    boardSummary?.board_size ?? 'M');
            } catch (error) {
                // Put a One ROM this stopped back to running. A failure here is
                // logged so the alert still shows why the image wasn't programmed.
                if (wasRunning) {
                    dfuStatusHandler('Restarting');
                    try {
                        await dfu.rebootAndReconnect(false);
                    } catch (rebootError) {
                        console.error('Failed to restart One ROM: ' + rebootError);
                    }
                }
                await dfu.disconnect();
                throw flashPlanErrorMessage(error);
            }
        }

        // Check the image is for this board, warning the user if not - or if
        // the board cannot say what it is. The user has the final word.
        if (!confirmBoardBeforeProgramming(imageSummary, boardSummary)) {
            // The user has said no to this image, so do not leave it one click
            // from being flashed: discard it and make them build again. Only
            // the two builder tabs have anything to discard - the other tabs
            // hold a file or a selection, which cancelling does not invalidate.
            if (activeTab === 'custom') {
                CustomImageManager.discardBuild();
            } else if (activeTab === 'builder') {
                SlotBuilderManager.discardBuild();
            }
            await dfu.disconnect();
            dfuDisconnectHandler();
            return;
        }

        // Run the update sequence (existing code)
        await dfu.runUpdateSequence(fileArr, mcuVariant, plan);

        // Restart the One ROM if asked. Gated on the image we just flashed being
        // able to run: without a system plugin the firmware drops straight to
        // BOOTSEL the moment it sees VBUS, so rebooting into it would land us
        // back in the bootloader having achieved nothing.
        if (document.getElementById('restartAfterProgram').checked) {
            const imageModel = (imageSummary.model || '').toLowerCase();
            if (imageModel !== 'fire') {
                // Ice only ever presents in STM32 DFU bootloader mode, so it
                // cannot be told to run over USB at all - reboot() refuses it.
                // Its can_run reports the v1 USB DFU build flag, which says
                // nothing about running, so it cannot be used to decide this.
                console.log('Not restarting: only Fire can be restarted over USB');
            } else if (!imageSummary.can_run) {
                console.log('Not restarting: firmware has no system plugin, so it ' +
                            'cannot run while USB is attached');
            } else {
                dfuStatusHandler('Restarting');
                let reconnected;
                try {
                    reconnected = await dfu.rebootAndReconnect(false);
                } catch (error) {
                    // BUSY: another client holds the target, so the restart
                    // wasn't sent, and Program's alert gives the reason
                    if ((error.code ?? error.cause?.code) === 'BUSY') {
                        throw error;
                    }
                    // Programming succeeded. A restart that can't be confirmed
                    // is a failed read after programming.
                    console.log('Restart after programming failed: ' + error);
                    try {
                        await dfu.disconnect();
                    } catch (e) {
                        // Already released
                    }
                    programmedNotRead();
                    return;
                }
                if (!reconnected) {
                    // The reboot succeeded, so the device is running: only
                    // reattaching failed, which means the running PID has not
                    // been authorised on this origin yet. Programming is not in
                    // doubt, so report it as complete - but say plainly why the
                    // device panel has not refreshed, rather than letting the
                    // reconnect below fail with something vague.
                    hideDevice();
                    setTimeout(() => alert('One ROM has been programmed and restarted, but ' +
                        'cannot reconnect automatically.  Press Connect to re-connect manually.'), 100);
                    dfuStatusHandler('Complete!');
                    setTimeout(() => {
                        dfuStatusHandler('Program');
                    }, 2000);
                    return;
                }
            }
        }

        // Automatically reconnect and refresh device info
        try {
            await dfu.connect(); // Use cached device, no picker
            await readAndDisplayDeviceInfo();
            await dfu.disconnect();

            document.getElementById('connectBtn').textContent = 'Reconnect';

            // Show success message, then reset after 2 seconds
            dfuStatusHandler('Complete!');
            setTimeout(() => {
                dfuStatusHandler('Program');
            }, 2000);
        } catch (error) {
            console.log("Failed to auto-refresh device info: " + error);
            programmedNotRead();
        }

    }

    // On any caught errors
    catch (error) {

        // User cancelled device selection - not an error
        if (error.name === 'NotFoundError' || 
            (error.message && error.message.includes('No device selected'))) {
            dfuDisconnectHandler();
            return;
        }

        // Reset the button and progress bar
        dfuDisconnectHandler();

        // A timed out transfer closes the device, so the next Program starts
        // with a fresh connection
        try {
            await dfu.disconnect();
        } catch (e) {
            // Ignore disconnect errors
        }

        // Show the error as an alert
        if (error.airfrogConnect) {
            alertFailure(AIRFROG_CONNECT_FAILED, error);
        } else if (error.name === 'AirfrogError' || error.cause?.name === 'AirfrogError') {
            // As USB's failures display, without the class name of Airfrog's
            // error or of picoflash's error wrapping it
            alert(new Error(error.message));
        } else {
            alert(error.alone ? error.message : error);
        }
    }

    finally {
        updateOneRomControls();
    }
}

// Build GitHub issue URL with template
(function() {
    const title = "One ROM USB Site Issue - Brief Description Here";
    const body = `## Environment

**Browser and Version:** 
**Operating System:** 
**Board and MCU Variant:** 

## Issue Description

<!-- Please describe the problem you encountered -->

## Steps to Reproduce

1. 
2. 
3. 

## Error Messages

<!-- If applicable, please paste any error messages here -->

## Firmware

Please upload your firmware .bin file if possible.

## Additional Context

<!-- Any other relevant information -->`;

    const url = `https://github.com/piersfinlayson/one-rom/issues/new?` +
                `title=${encodeURIComponent(title)}&` +
                `body=${encodeURIComponent(body)}`;
    
    document.getElementById('githubIssueLink').href = url;
    document.getElementById('githubIssueLink1').href = url;
    document.getElementById('githubIssueLink2').href = url;
    document.getElementById('githubIssueLink3').href = url;
})();

// Pre-built images functionality
const PrebuiltManager = {
    manifests: [],
    filteredArtifacts: [],
    selectedArtifact: null,
    
    async init() {
        try {
            // Check if CORS proxy is available
            try {
                const healthCheck = await fetch('https://github-cors.piers.rocks/health', {
                    method: 'GET',
                    cache: 'no-store'
                });
                if (!healthCheck.ok) {
                    throw new Error('Health check failed');
                }
            } catch (proxyError) {
                document.getElementById('prebuiltLoading').innerHTML = 
                    '<p><strong>Temporarily Unavailable</strong></p>' +
                    '<p>Pre-built images cannot be downloaded as the server is down. Try the Local Image or URL Image options instead, or come back later.</p><br/>';
                return;
            }

            // Fetch releases list from your repo
            const response = await fetch('https://raw.githubusercontent.com/piersfinlayson/one-rom/main/releases/releases.json');
            if (!response.ok) throw new Error('Failed to fetch releases list');
            
            const releases = await response.json();
            
            // Load manifests from latest to oldest (reverse order since we append to the list)
            for (const release of releases.reverse()) {
                try {
                    // Fetch the manifest for this release
                    const manifestUrl = `https://raw.githubusercontent.com/piersfinlayson/one-rom/main/releases/manifest-${release.tag}.json`;
                    const manifestResponse = await fetch(manifestUrl);
                    
                    if (manifestResponse.ok) {
                        const manifest = await manifestResponse.json();
                        this.manifests.push(manifest);
                        
                        // Update UI after first manifest loads
                        if (this.manifests.length === 1) {
                            this.showSelectors();
                            this.populateModels();
                        } else {
                            this.updateSelectors();
                        }
                    }
                } catch (e) {
                    continue;
                }
            }
            
            if (this.manifests.length === 0) {
                document.getElementById('prebuiltLoading').textContent = 'No pre-built images available';
            } else {
                // Auto-select ice model and trigger cascade
                applyDetectedDeviceToPrebuilt();
                applyDetectedDeviceToCustom();
                applyDetectedDeviceToSlots();
            }
        } catch (error) {
            document.getElementById('prebuiltLoading').textContent = 'Error loading releases: ' + error.message;
        }
    },
    
    showSelectors() {
        document.getElementById('prebuiltLoading').style.display = 'none';
        document.getElementById('prebuiltSelectors').style.display = 'flex';
    },
    
    populateModels() {
        const modelSelect = document.getElementById('modelSelect');
        const models = new Set();
        
        this.manifests.forEach(manifest => {
            Object.keys(manifest.models || {}).forEach(model => models.add(model));
        });
        
        models.forEach(model => {
            const manifest = this.manifests.find(m => m.models[model]);
            const option = document.createElement('option');
            option.value = model;
            option.textContent = manifest.models[model].display;
            modelSelect.appendChild(option);
        });
    },
    
    updateSelectors() {
        // Re-filter based on current selections
        const model = document.getElementById('modelSelect').value;
        if (model) {
            this.filterByModel(model);
        }
    },
    
    filterByModel(model) {
        this.selectedArtifact = null;

        const hwRevSelect = document.getElementById('hwRevSelect');
        hwRevSelect.innerHTML = '<option value="">Select ...</option>';
        hwRevSelect.disabled = false;
        
        const hwRevs = new Set();
        this.manifests.forEach(manifest => {
            manifest.artifacts.forEach(artifact => {
                if (artifact.model === model) {
                    // Only include hw_revs with USB support
                    if (manifest.hardware[artifact.hw_rev] && manifest.hardware[artifact.hw_rev].usb_support === true) {
                        hwRevs.add(artifact.hw_rev);
                    }
                }
            });
        });
        
        // Convert Set to Array and sort by display name
        const sortedHwRevs = Array.from(hwRevs).sort((a, b) => {
            const manifestA = this.manifests.find(m => m.hardware[a]);
            const manifestB = this.manifests.find(m => m.hardware[b]);
            if (!manifestA || !manifestB) return 0;
            const displayA = manifestA.hardware[a].display;
            const displayB = manifestB.hardware[b].display;
            return displayA.localeCompare(displayB);
        });

        sortedHwRevs.forEach(hwRev => {
            const manifest = this.manifests.find(m => m.hardware[hwRev]);
            if (manifest) {
                const option = document.createElement('option');
                option.value = hwRev;
                option.textContent = manifest.hardware[hwRev].display;
                hwRevSelect.appendChild(option);
            }
        });
        
        // Reset downstream selectors
        this.resetSelector('mcuSelectPrebuilt');
        this.resetSelector('versionSelect');
        this.resetSelector('romConfigSelect');
        document.getElementById('configDescription').classList.remove('visible');
    },
    
    filterByHwRev(model, hwRev) {
        this.selectedArtifact = null;
        
        const mcuSelect = document.getElementById('mcuSelectPrebuilt');
        mcuSelect.innerHTML = '<option value="">Select...</option>';
        mcuSelect.disabled = false;
        
        const mcus = new Set();
        this.manifests.forEach(manifest => {
            manifest.artifacts.forEach(artifact => {
                if (artifact.model === model && artifact.hw_rev === hwRev) {
                    mcus.add(artifact.mcu);
                }
            });
        });
        
        Array.from(mcus).sort().forEach(mcu => {
            const option = document.createElement('option');
            option.value = mcu;
            option.textContent = mcu.toUpperCase();
            mcuSelect.appendChild(option);
        });
        
        this.resetSelector('versionSelect');
        this.resetSelector('romConfigSelect');
        document.getElementById('configDescription').classList.remove('visible');
    },
    
    filterByMcu(model, hwRev, mcu) {
        this.selectedArtifact = null;

        const versionSelect = document.getElementById('versionSelect');
        versionSelect.innerHTML = '<option value="">Select...</option>';
        versionSelect.disabled = false;
        
        const versions = new Set();
        this.manifests.forEach(manifest => {
            const hasArtifact = manifest.artifacts.some(artifact => 
                artifact.model === model && artifact.hw_rev === hwRev && artifact.mcu === mcu
            );
            if (hasArtifact) {
                versions.add(manifest.version);
            }
        });
        
        Array.from(versions).forEach(version => {
            const option = document.createElement('option');
            option.value = version;
            option.textContent = version;
            versionSelect.appendChild(option);
        });
        
        this.resetSelector('romConfigSelect');
        document.getElementById('configDescription').classList.remove('visible');
    },
    
    filterByVersion(model, hwRev, mcu, version) {
        this.selectedArtifact = null;
        
        const romConfigSelect = document.getElementById('romConfigSelect');
        romConfigSelect.innerHTML = '<option value="">Select...</option>';
        romConfigSelect.disabled = false;
        
        const manifest = this.manifests.find(m => m.version === version);
        if (!manifest) return;
        
        this.filteredArtifacts = manifest.artifacts.filter(artifact =>
            artifact.model === model && artifact.hw_rev === hwRev && artifact.mcu === mcu
        );
        
        const sortedConfigs = this.filteredArtifacts
            .map(a => a.rom_config)
            .sort((a, b) => a.localeCompare(b));

        sortedConfigs.forEach(romConfig => {
            const option = document.createElement('option');
            option.value = romConfig;
            option.textContent = romConfig;
            romConfigSelect.appendChild(option);
        });
        
        document.getElementById('configDescription').classList.remove('visible');
    },
    
    selectRomConfig(romConfig) {
        if (dfu.isRunMode()) {
            return;
        }

        this.selectedArtifact = this.filteredArtifacts.find(a => a.rom_config === romConfig);
        
        if (this.selectedArtifact) {
            const version = document.getElementById('versionSelect').value;
            const manifest = this.manifests.find(m => m.version === version);
            
            if (manifest && manifest.rom_configs && manifest.rom_configs[romConfig]) {
                const description = manifest.rom_configs[romConfig].description;
                const descDiv = document.getElementById('configDescription');
                descDiv.textContent = description;
                descDiv.classList.add('visible');
            }
        }

        updateOneRomControls();
    },
    
    resetSelector(id) {
        const select = document.getElementById(id);
        select.innerHTML = '<option value="">Select...</option>';
        select.disabled = true;
    },
    
    async downloadAndVerify() {
        if (!this.selectedArtifact) {
            throw new Error('No artifact selected');
        }
        
        // Transform GitHub URL to use CORS proxy
        const proxyUrl = this.selectedArtifact.url.replace(
            /^https:\/\/github\.com\/([^\/]+)\/([^\/]+)\/releases\/download\/(.+)$/,
            'https://github-cors.piers.rocks/github-release/$1/$2/$3'
        );
        
        let arrayBuffer;
        try {
            const response = await fetchWithin(proxyUrl);
            if (!response.ok) {
                throw new Error('Failed to download firmware (HTTP ' + response.status + ')');
            }
            arrayBuffer = await response.arrayBuffer();
        } catch (error) {
            throw error.timedOut ? new Error('Failed to download firmware (timed out)') : error;
        }
        
        // Verify SHA256
        if (this.selectedArtifact.sha256) {
            const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
            const hashArray = Array.from(new Uint8Array(hashBuffer));
            const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
            
            if (hashHex !== this.selectedArtifact.sha256) {
                throw new Error('SHA256 checksum mismatch - firmware may be corrupted');
            }
        }
        
        return arrayBuffer;
    },
};

// =============================================================================
// Shared custom-builder helpers
// -----------------------------------------------------------------------------
// Stateless building blocks lifted out of CustomImageManager so a second
// custom-builder tab (the ROM Slot Builder) can reuse them without forking the
// manager. Each takes its inputs explicitly - the wasm handle, plain strings,
// a target <select>, byte arrays - and reads no `this` state and no hardcoded
// `custom*` element id. The managers stay the owners of their own DOM ids and,
// crucially, of their own INTENT state (version/plugin/slot choices): none of
// that is hoisted here, so the two tabs' intent cannot couple (see the
// architectural notes at the top of this file).
// =============================================================================

// Fill a <select> from a [{value, label}] list, replacing its contents with a
// leading placeholder option, and enable it. The generic populate step behind
// the board/MCU/version dropdowns.
function populateSelect(select, items, { placeholder = 'Select...' } = {}) {
    select.innerHTML = `<option value="">${placeholder}</option>`;
    items.forEach(item => {
        const option = document.createElement('option');
        option.value = item.value;
        option.textContent = item.label;
        select.appendChild(option);
    });
    select.disabled = false;
}

// USB-capable boards for an MCU family, as [{value, label}] sorted by display
// name. The "USB " prefix is stripped for both the label and the sort key, so
// the list reads and orders by the bare board name.
function usbBoardsForFamily(wasm, family) {
    return wasm.boards_for_mcu_family(family)
        .filter(board => wasm.board_info(board.value).has_usb === true)
        .map(board => ({ value: board.value, label: board.pretty.replace('USB ', '') }))
        .sort((a, b) => a.label.localeCompare(b.label));
}

// MCU variants for a family, as [{value, label}]. RP2350B is excluded: One ROM
// uses both RP2350A and RP2350B silicon, but they share the RP2350 firmware, so
// offering B would be a distinction without a difference.
function mcusForFamily(wasm, family) {
    return wasm.mcus_for_mcu_family(family)
        .filter(mcu => mcu.value !== 'RP2350B')
        .map(mcu => ({ value: mcu.value, label: mcu.pretty }));
}

// Fill a Board Size <select> with the sizes a board supports and select the
// intended size where offered, otherwise M. `shown` holds the elements visible
// only for a board supporting more than one size - the select and its label.
// With no board, M is the only size.
function populateBoardSizeSelect(wasm, select, shown, board, intent) {
    const sizes = board ? wasm.board_info(board).board_sizes : ['M'];
    select.innerHTML = '';
    sizes.forEach(size => {
        const option = document.createElement('option');
        option.value = size;
        option.textContent = size;
        select.appendChild(option);
    });
    select.value = sizes.includes(intent) ? intent : 'M';
    shown.forEach(el => el.classList.toggle('hidden', sizes.length < 2));
}

// The board size an image is built for: the selected size where the firmware
// version supports it, otherwise M. M until a version is selected.
function imageBoardSize(wasm, version, size) {
    return version && wasm.supports_board_size(version, size) ? size : 'M';
}

// The note beneath Firmware Version where the firmware version doesn't support
// the selected board size, else ''.
function boardSizeNote(wasm, version, size) {
    return version && !wasm.supports_board_size(version, size)
        ? `Firmware v${version} doesn't support board sizes other than M.`
        : '';
}

// Firmware versions from releases.json that are compatible with a board+MCU,
// plus the manifest's latest version. Returns { versions, latest }; the caller
// populates its own <select> and applies its own version intent.
async function fetchCompatibleVersions(board, mcu) {
    const response = await fetch(ONEROM_RELEASES_MANIFEST_URL);
    const data = await response.json();

    const b = board.toLowerCase();
    const m = mcu.toLowerCase();
    const versions = data.releases.filter(release => {
        const boardData = release.boards.find(bd => bd.name === b);
        if (!boardData) return false;
        return boardData.mcus.some(mc => mc.name === m);
    }).map(r => r.version);

    return { versions, latest: data.latest };
}

// ROM type aliases compatible with a board: those whose pin count matches the
// board's ROM socket, plus the board's extra chip types, minus the excluded
// list, sorted to keep families together. Callers preserve their own current
// selection across a repopulate.
function compatibleRomTypesForBoard(wasm, board, excluded) {
    const boardRomPins = wasm.board_info(board).chip_pins;
    const allRomTypes = wasm.supported_chip_type_aliases();
    const extraTypes = wasm.extra_chip_types_for_board(board);

    return [
        ...new Set([
            ...allRomTypes.filter(alias => {
                if (excluded.includes(alias)) return false;
                return wasm.chip_type_info(alias).chip_pins === boardRomPins;
            }),
            ...extraTypes.filter(alias => !excluded.includes(alias))
        ])
    ].sort(compareChips);
}

// Build the File Format radio group from wasm.file_formats() into groupEl, using
// radioName as the shared input name and wiring onChange to each radio. Each
// format carries its config value ("binary"/"ihex"), a display label and whether
// it is the default - so the group, and the default selection, follow onerom-gen
// without being hard-coded here.
function buildFileFormatRadios(wasm, groupEl, radioName, onChange) {
    groupEl.innerHTML = '';
    wasm.file_formats().forEach(fmt => {
        const option = document.createElement('label');
        option.className = 'radio-option';

        const input = document.createElement('input');
        input.type = 'radio';
        input.name = radioName;
        input.value = fmt.value;
        if (fmt.is_default) input.checked = true;
        input.addEventListener('change', onChange);

        const span = document.createElement('span');
        span.textContent = fmt.label;

        option.appendChild(input);
        option.appendChild(span);
        groupEl.appendChild(option);
    });
}

// The checked value of a file-format radio group, defaulting to raw binary if
// the group has not been populated yet.
function readFileFormat(radioName) {
    const checked = document.querySelector(`input[name="${radioName}"]:checked`);
    return checked ? checked.value : 'binary';
}

// A clear message if an Intel HEX load address is invalid, else null. Blank is
// valid (means 0). Accepts decimal, 0x-hex or $-hex, matching onerom-gen's
// LoadAddress::parse_str exactly so the web and the CLI accept the same set of
// values. Pure: the caller decides whether Intel HEX is even selected.
function loadAddressError(raw) {
    const trimmed = raw.trim();
    if (trimmed === '') return null;
    const valid = /^\$[0-9a-fA-F]+$/.test(trimmed)      // $E000
        || /^0[xX][0-9a-fA-F]+$/.test(trimmed)          // 0xE000
        || /^[0-9]+$/.test(trimmed);                    // 57344 (decimal)
    return valid ? null
        : `Invalid load address "${trimmed}". Enter a decimal value (e.g. 57344), ` +
          `0x-prefixed hex (e.g. 0xE000) or $-prefixed hex (e.g. $E000), ` +
          `or leave it blank for 0.`;
}

// Whether chipType has a 16-bit mode and so offers Swap bytes. The CLI uses
// the same test before checking a slot's byte order.
function is16BitChip(wasm, chipType) {
    return !!chipType && wasm.chip_type_info(chipType).bit_modes.includes(16);
}

// The image's byte order from wasm.byte_order() or undefined where it isn't
// recognised. Only a raw binary is checked - an Intel HEX or S-record file is
// text until gen decodes it at build time.
function detectByteOrder(wasm, bytes, fileFormat) {
    if (!bytes || fileFormat !== 'binary') return undefined;
    return wasm.byte_order(bytes);
}

// The line shown under Swap bytes as { text, warning } or null for none.
// Nothing is shown where the byte order isn't recognised or where an image
// already low byte first is left unswapped.
function byteOrderNote(order, swapBytes) {
    if (!order) return null;
    const found = `Found ${order.evidence}`;
    if (order.needs_swap_bytes && swapBytes) {
        return { text: `${found} stored high byte first. Swap bytes ticked.`, warning: false };
    }
    if (order.needs_swap_bytes) {
        return {
            text: `${found} stored high byte first. Recommend ticking Swap bytes.`,
            warning: true
        };
    }
    if (swapBytes) {
        return {
            text: `${found} already stored low byte first. Recommend unticking Swap bytes.`,
            warning: true
        };
    }
    return null;
}

// The per-image config fragment: one ROM's { file, type, size_handling, ... }
// object. Non-binary formats add `format`; Intel HEX adds `load_address` only
// when a non-zero base is given (blank means 0). Swap bytes adds the
// `swap_bytes` transform for a 16-bit chip type only. CS lines are emitted in
// the order the chip type's configurable control lines appear, reading the
// matching entry from csSelectValues (index 0 = the first configurable line).
function buildRomConfig(wasm, { fileName, chipType, sizeHandling, fileFormat, loadAddress, swapBytes, csSelectValues }) {
    const romConfig = {
        file: fileName,
        type: chipType,
        size_handling: sizeHandling
    };

    if (fileFormat !== 'binary') {
        romConfig.format = fileFormat;
    }
    if (fileFormat !== 'binary' && loadAddress) {
        romConfig.load_address = loadAddress;
    }
    if (swapBytes && is16BitChip(wasm, chipType)) {
        romConfig.transform = ['swap_bytes'];
    }

    let csIndex = 1;
    wasm.chip_type_info(chipType).control_lines.forEach(line => {
        if (line.cs_type === 'configurable') {
            romConfig[`cs${csIndex}`] = csSelectValues[csIndex - 1];
            csIndex++;
        }
    });

    return romConfig;
}

// Download the board+MCU base firmware for a release from images.onerom.org.
// Path components fall back to their names when the manifest gives no explicit
// path override.
async function downloadBaseFirmware(version, board, mcu) {
    const response = await fetch(ONEROM_RELEASES_MANIFEST_URL);
    const releases = await response.json();

    const release = releases.releases.find(r => r.version === version);
    if (!release) {
        throw new Error(`Release ${version} not found`);
    }

    const boardName = board.toLowerCase().replace(/_/g, '-');
    const boardData = release.boards.find(b => b.name === boardName);
    if (!boardData) {
        throw new Error(`Board ${board} not found in release ${version}`);
    }

    const mcuName = mcu.toLowerCase();
    const mcuData = boardData.mcus.find(m => m.name === mcuName);
    if (!mcuData) {
        throw new Error(`MCU ${mcu} not found for board ${board} in release ${version}`);
    }

    const releasePath = release.path || release.version;
    const boardPath = boardData.path || boardData.name;
    const mcuPath = mcuData.path || mcuData.name;
    const url = `https://images.onerom.org/${releasePath}/${boardPath}/${mcuPath}/firmware.bin`;

    console.log('Downloading base firmware from:', url);

    const fwResponse = await fetch(url);
    if (!fwResponse.ok) {
        throw new Error(`Failed to download base firmware: ${fwResponse.status}`);
    }

    return new Uint8Array(await fwResponse.arrayBuffer());
}

// ---- Plugins (Fire only) -----------------------------------------------

// Load the plugin catalogue via the WASM PluginCatalog, which fetches the
// manifests through the supplied (url) => Uint8Array callback. The catalogue is
// shared reference data, not intent, so a manager may own its own handle.
async function loadPluginCatalog(wasm, fetchCb) {
    return await wasm.plugin_catalog(fetchCb);
}

// The plugins of a given type with a release compatible with the selected
// firmware, as [{ name, display, version, url, sha256 }]. A plugin with no
// compatible release for this firmware is dropped. Empty when the catalogue is
// absent or no firmware is selected.
function compatiblePluginsForType(catalog, pluginType, fw) {
    if (!catalog || !fw) return [];
    return catalog.plugins()
        .filter(p => p.plugin_type === pluginType)
        .map(p => {
            const rel = catalog.newest_compatible(p.name, fw);
            if (!rel) return null;
            return {
                name: p.name,
                display: p.display_name || p.name,
                version: rel.version,
                url: rel.url,
                sha256: rel.sha256
            };
        })
        .filter(Boolean);
}

// Resolve a plugin name to its newest release compatible with the firmware, as
// { name, url, sha256, version }, or null for None (or no compatible release).
function resolvePluginRelease(catalog, name, fw) {
    if (!name || !catalog) return null;
    const rel = catalog.newest_compatible(name, fw);
    if (!rel) return null;
    return { name, url: rel.url, sha256: rel.sha256, version: rel.version };
}

// Choose size_handling for a plugin binary. Plugins come from the catalogue with
// a verified SHA-256, so the "wrong image" risk that pad's strictness guards
// against does not apply here: a binary that exactly fills the slot is
// legitimate. Pad when smaller than the slot; use none when it exactly fills it
// (pad would reject a zero-length pad). A plugin larger than its slot must never
// happen, so it is a hard error.
function pluginSizeHandling(wasm, type, length) {
    // chip_type_info() resolves names via ChipType::try_from_str, which accepts
    // a plugin's PascalCase key but not the snake_case form used in the config
    // (only serde deserialisation accepts the latter). Map to the key it accepts
    // so the slot size stays a real lookup.
    const chipType = { system_plugin: 'SystemPlugin', user_plugin: 'UserPlugin' }[type];
    if (!chipType) {
        throw new Error(`Unknown plugin type: ${type}`);
    }
    const slotSize = wasm.chip_type_info(chipType).size_bytes;
    if (length > slotSize) {
        throw new Error(
            `Plugin '${type}' is ${length} bytes, larger than its ` +
            `${slotSize}-byte slot`);
    }
    return length === slotSize ? 'none' : 'pad';
}

// A plugin chip_set for the config: a single set holding one plugin chip, with
// its size_handling chosen from the (already pre-fetched) binary's length.
function pluginChipSet(wasm, url, bytes, type) {
    if (!bytes) {
        throw new Error(`Plugin not pre-fetched: ${url}`);
    }
    const size_handling = pluginSizeHandling(wasm, type, bytes.length);
    return { type: 'single', roms: [{ file: url, type, size_handling }] };
}

// Fetch a plugin binary and verify its SHA-256 against the manifest digest.
async function fetchAndVerifyPlugin(url, expectedSha) {
    const resp = await fetch(url);
    if (!resp.ok) {
        throw new Error(`Failed to fetch plugin ${url} (HTTP ${resp.status})`);
    }
    const buffer = await resp.arrayBuffer();

    if (expectedSha) {
        const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
        const hashHex = Array.from(new Uint8Array(hashBuffer))
            .map(b => b.toString(16).padStart(2, '0')).join('');
        if (hashHex !== expectedSha.toLowerCase()) {
            throw new Error(`Plugin SHA-256 mismatch for ${url}`);
        }
    }
    return new Uint8Array(buffer);
}

// Fetch and SHA-256 verify every given plugin (nulls skipped), returning a
// Map<url, Uint8Array>. Done before buildConfig so size_handling can be chosen
// from each plugin's real length, and so the later file-spec loop reuses these
// bytes rather than fetching a second time.
async function prefetchPlugins(plugins) {
    const map = new Map();
    for (const plugin of plugins) {
        if (plugin) {
            map.set(plugin.url, await fetchAndVerifyPlugin(plugin.url, plugin.sha256));
        }
    }
    return map;
}

// Custom Image Manager
const CustomImageManager = {
    wasmInitialized: false,
    wasm: null,
    chipFile: null,
    chipFileName: null,

    // Bumped on every ROM file selection. Nothing about a file's name or length
    // distinguishes one selection from the next: rebuilding a ROM from source
    // produces the same filename, and ROM images are a fixed size, so both are
    // identical every time. Hashing the contents on each change event would
    // cost more than it is worth. The generation is exact and free - a fresh
    // selection is a new generation, whatever the bytes turn out to be.
    chipFileGeneration: 0,

    // The image's byte order from detectByteOrder() and the key
    // applyByteOrder() last set it for.
    chipByteOrder: undefined,
    byteOrderKey: null,
    builtFirmware: null,

    // The configSignature() at the moment builtFirmware was produced. Any
    // difference from the current signature means the image is stale.
    builtFrom: null,

    // Last staleness reported to the console, so the diagnostic in
    // hasCurrentBuild() reports each change once rather than on every event.
    lastStaleLogged: null,
    selectedBoard: null,
    selectedMcu: null,
    excludedRomTypes: [], // Global exclude list (empty for now)

    // Plugins (Fire only). pluginCatalog is the WASM PluginCatalog handle,
    // loaded lazily the first time the Fire model is selected. The selected
    // plugins hold { name, url, sha256, version } or null.
    pluginCatalog: null,
    pluginCatalogLoaded: false,
    selectedSystemPlugin: null,
    selectedUserPlugin: null,
    // Plugin binaries fetched (and SHA-256 verified) up front by URL, so that
    // buildConfig can pick each plugin's size_handling from its actual length,
    // and the file-spec loop can reuse the bytes rather than fetching twice.
    // Populated per build by prefetchPlugins(); a Map<url, Uint8Array>.
    pluginBytes: null,
    // User INTENT (chosen plugin name; '' means None), tracked separately from
    // the <select> value so it survives repopulation on re-detect. See the
    // architectural notes at the top of this file. System defaults to USB.
    systemPluginIntent: 'usb',
    userPluginIntent: '',
    // User INTENT for the firmware version: the version the user explicitly
    // chose, or null if they have never picked one. Set only by a genuine
    // 'change' on the version select - the programmatic repopulate in
    // onMcuChange sets .value without dispatching 'change', so it never
    // touches this. onMcuChange re-applies it so an explicit choice survives
    // re-detects (e.g. after a flash) instead of snapping back to latest.
    versionIntent: null,
    // User INTENT for the Board Size: the size the user chose, or the one taken
    // from the device on Connect. onPcbChange re-applies it where the board
    // offers it, otherwise selects M, without forgetting it. boardSizeConnect
    // is the connectCount of the device it was last taken from.
    boardSizeIntent: 'M',
    boardSizeConnect: 0,
    
    async init() {
        if (this.wasmInitialized) return;
        
        try {
            // Reuse the single shared WASM instance; do NOT initialise the
            // module again (concurrent/double init corrupts its memory).
            this.wasm = await wasmReady;
            this.wasmInitialized = true;
            
            // Populate Model dropdown
            const models = ['Ice', 'Fire'];
            const modelSelect = document.getElementById('customModelSelect');
            models.forEach(model => {
                const option = document.createElement('option');
                option.value = model;
                option.textContent = model;
                modelSelect.appendChild(option);
            });
            
            // Setup event listeners
            this.setupEventListeners();

            // Build the File Format radio group from the formats onerom-gen
            // supports, so it stays in step with the crate automatically.
            this.populateFileFormats();

            await applyDetectedDeviceToCustom();
        } catch (error) {
            console.error('Error initializing Custom Image Manager:', error);
            alert('Failed to initialize Custom Image Builder: ' + error.message);
        }
    },
    
    setupEventListeners() {
        // Model selection
        document.getElementById('customModelSelect').addEventListener('change', (e) => {
            if (e.target.value) {
                this.onModelChange(e.target.value);
            } else {
                this.updateBuildButton();
            }
        });
        
        // PCB selection
        document.getElementById('customPcbSelect').addEventListener('change', (e) => {
            if (e.target.value) {
                this.onPcbChange(e.target.value);
            } else {
                this.updateBuildButton();
            }
        });
        
        // MCU selection
        document.getElementById('customMcuSelect').addEventListener('change', (e) => {
            if (e.target.value) {
                this.onMcuChange(e.target.value);
            } else {
                this.updateBuildButton();
            }
        });
        
        // Firmware version selection
        document.getElementById('customVersionSelect').addEventListener('change', (e) => {
            // A genuine user pick. Record it as intent (null for the empty
            // placeholder) so it survives future repopulates in onMcuChange.
            this.versionIntent = e.target.value || null;
            this.onPluginVersionChange();
            this.updateBuildButton();
        });

        // Board Size selection. A genuine user pick, recorded as intent so it
        // survives future repopulates in onPcbChange.
        document.getElementById('customBoardSizeSelect').addEventListener('change', (e) => {
            this.boardSizeIntent = e.target.value;
            this.updateBuildButton();
        });

        // Plugin selections
        document.getElementById('customSystemPluginSelect').addEventListener('change', () => {
            this.onSystemPluginChange();
        });
        document.getElementById('customUserPluginSelect').addEventListener('change', () => {
            this.onUserPluginChange();
        });
        
        // ROM file upload
        document.getElementById('customRomFile').addEventListener('change', async (e) => {
            await this.onRomFileChange(e);
        });

        // Load address is a build input (part of configSignature), so a change
        // can make a built image stale - updateBuildButton reflects that. The
        // file-format radios are wired as they are created (populateFileFormats).
        document.getElementById('customLoadAddress').addEventListener('input', () => {
            this.updateBuildButton();
        });
        
        // ROM type selection
        document.getElementById('customRomTypeSelect').addEventListener('change', (e) => {
            if (e.target.value) {
                this.onRomTypeChange(e.target.value);
            } else {
                this.applyByteOrder();
                this.updateBuildButton();
            }
        });

        // Swap bytes is a build input and changes the byte order note.
        document.getElementById('customSwapBytes').addEventListener('change', () => {
            this.updateByteOrderNote();
            this.updateBuildButton();
        });

        // Size handling selection
        document.querySelectorAll('input[name="customSizeHandling"]').forEach(radio => {
            radio.addEventListener('change', () => {
                this.updateBuildButton();
            });
        });
        
        // CS selections
        ['customCs1Select', 'customCs2Select', 'customCs3Select'].forEach(id => {
            document.getElementById(id).addEventListener('change', () => {
                this.updateBuildButton();
            });
        });
        
        // Build button
        document.getElementById('customBuildBtn').addEventListener('click', async () => {
            await this.buildFirmware();
        });
        
        // Save button
        document.getElementById('customSaveBtn').addEventListener('click', () => {
            this.saveFirmware();
        });
    },
    
    async onModelChange(model) {
        // Get family from model
        const family = model === 'Fire' ? 'RP2350' : 'STM32F4';

        // Populate the PCB dropdown with the family's USB-capable boards.
        populateSelect(
            document.getElementById('customPcbSelect'),
            usbBoardsForFamily(this.wasm, family));

        // Reset downstream
        this.populateBoardSize(null);
        this.resetSelect('customMcuSelect');
        this.resetSelect('customVersionSelect');
        this.resetSelect('customRomTypeSelect');
        this.hideCs();
        this.applyByteOrder();

        // Plugins are Fire-only. Show/hide synchronously and load the catalogue
        // in the background, so plugin loading never blocks or breaks the
        // device-config auto-fill that runs through this method.
        this.showPluginSection(model);

        // The MCU variant selector is redundant for Fire (always RP2350): the
        // single-MCU path in onPcbChange sets the value regardless, so the row
        // only adds noise. Hide it for Fire; Ice keeps it.
        this.showMcuRow(model);

        this.updateBuildButton();
    },
    
    async onPcbChange(boardName) {
        this.selectedBoard = boardName;
        this.populateBoardSize(boardName);
        
        // Get board info
        const boardInfo = this.wasm.board_info(boardName);
        const family = boardInfo.mcu_family;

        // Populate the MCU dropdown with the family's offered variants.
        const mcus = mcusForFamily(this.wasm, family);
        const mcuSelect = document.getElementById('customMcuSelect');
        populateSelect(mcuSelect, mcus);

        // Auto-select the MCU when it is the only one on offer. This must test
        // the filtered list - the options the user can actually see - not the
        // raw list from the WASM. The Rp2350 family has two variants but only
        // one survives the filter, so testing the raw list never fired here and
        // Fire boards were left with an unselected MCU, and no version.
        if (mcus.length === 1) {
            mcuSelect.value = mcus[0].value;
            await this.onMcuChange(mcus[0].value);
        } else {
            // Reset downstream
            this.resetSelect('customVersionSelect');
        }
        this.updateRomTypes();
        this.applyByteOrder();
        this.updateBuildButton();
    },
    
    async onMcuChange(mcuVariant) {
        this.selectedMcu = mcuVariant;
        
        // Fetch firmware versions from releases.json
        try {
            const { versions, latest } = await fetchCompatibleVersions(
                this.selectedBoard, mcuVariant);

            // Populate version dropdown
            const versionSelect = document.getElementById('customVersionSelect');
            populateSelect(
                versionSelect,
                versions.map(version => ({ value: version, label: `v${version}` })));

            // Re-apply the user's explicit version choice if they made one and
            // it is still offered - so it survives re-detects - otherwise
            // default to latest. versionIntent is null until a genuine user
            // change, so an untouched picker always lands on latest.
            if (this.versionIntent && versions.includes(this.versionIntent)) {
                versionSelect.value = this.versionIntent;
            } else if (versions.includes(latest)) {
                versionSelect.value = latest;
            }

        } catch (error) {
            console.error('Error fetching firmware versions:', error);
            alert('Failed to fetch firmware versions');
        }

        // The version was set programmatically above (no change event fires),
        // so refresh the plugin dropdowns for the newly-selected firmware.
        this.onPluginVersionChange();

        this.updateBuildButton();
    },
    
    async onRomFileChange(e) {
        const file = e.target.files[0];
        const fileNameSpan = document.getElementById('customRomFileName');
        
        if (!file) {
            this.chipFile = null;
            this.chipFileName = null;
            this.chipFileGeneration++;
            fileNameSpan.textContent = 'No file selected';
            fileNameSpan.classList.remove('selected');
            this.resetSelect('customRomTypeSelect');
            this.applyByteOrder();
            this.updateBuildButton();
            return;
        }
        
        this.chipFileName = file.name;
        this.chipFile = new Uint8Array(await file.arrayBuffer());
        this.chipFileGeneration++;

        // Auto-select the file format from the extension, user-overridable. The
        // format is explicit (not sniffed from the bytes) - this only sets the
        // default selection, which the user can change before building.
        const wanted = /\.(hex|ihex|ihx|mcs)$/i.test(file.name) ? 'ihex'
            : /\.(s19|s28|s37|srec|mot)$/i.test(file.name) ? 'srec' : 'binary';
        const radio = document.querySelector(`input[name="customFileFormat"][value="${wanted}"]`);
        if (radio) radio.checked = true;
        this.updateLoadAddressUi();

        // Clear the input now the bytes are safely in hand. A file input only
        // fires change when its value differs, and its value is the path - so
        // re-selecting the same file after rebuilding it from source fires
        // nothing, and the old contents stay silently in place. Clearing means
        // the next selection always fires, same path or not. Nothing else reads
        // this input's files; the filename is displayed from the captured File.
        e.target.value = '';

        fileNameSpan.textContent = file.name;
        fileNameSpan.classList.add('selected');
        
        // Enable ROM type selection
        if (this.selectedBoard) {
            this.updateRomTypes();
        }

        this.applyByteOrder();
        this.updateBuildButton();
    },
    
    // Build the File Format radio group into this tab's group element, wiring
    // each radio to refresh the Intel HEX UI and the Build button.
    populateFileFormats() {
        buildFileFormatRadios(
            this.wasm,
            document.getElementById('customFormatGroup'),
            'customFileFormat',
            () => {
                this.updateLoadAddressUi();
                this.applyByteOrder();
                this.updateBuildButton();
            });
    },

    // The currently-selected file format's config value, defaulting to raw
    // binary if the group has not been populated yet.
    selectedFileFormat() {
        return readFileFormat('customFileFormat');
    },

    // Show the load-address row only for a record format. It is not meaningful
    // for a raw binary, and irrelevant even for most record files - only those
    // whose data sits at a non-zero base address need it.
    updateLoadAddressUi() {
        const isRecord = this.selectedFileFormat() !== 'binary';
        document.getElementById('customLoadAddressRow').classList.toggle('hidden', !isRecord);
    },

    // A clear message if the load address is invalid, else null. Only meaningful
    // for a record format - the check itself lives in the shared
    // loadAddressError helper.
    loadAddressValidationMessage() {
        if (this.selectedFileFormat() === 'binary') return null;
        return loadAddressError(document.getElementById('customLoadAddress').value);
    },

    // Show Swap bytes for a 16-bit ROM type and set it from the image's byte
    // order where that is recognised. The box is set only when the file, its
    // format or whether the type is 16-bit has changed since it was last set.
    // This is safe to call from any change and a click on the box stays.
    applyByteOrder() {
        const chipType = document.getElementById('customRomTypeSelect').value;
        const is16 = is16BitChip(this.wasm, chipType);
        document.getElementById('customSwapBytesRow').classList.toggle('hidden', !is16);

        const format = this.selectedFileFormat();
        const key = `${this.chipFileGeneration}:${format}:${is16}`;
        if (key !== this.byteOrderKey) {
            this.byteOrderKey = key;
            this.chipByteOrder = is16 ? detectByteOrder(this.wasm, this.chipFile, format) : undefined;
            if (this.chipByteOrder) {
                document.getElementById('customSwapBytes').checked = this.chipByteOrder.needs_swap_bytes;
            }
        }
        this.updateByteOrderNote();
    },

    updateByteOrderNote() {
        const note = byteOrderNote(
            this.chipByteOrder, document.getElementById('customSwapBytes').checked);
        const el = document.getElementById('customByteOrderNote');
        el.textContent = note ? note.text : '';
        el.classList.toggle('hidden', !note);
        el.classList.toggle('warning', !!note && note.warning);
    },

    updateRomTypes() {
        if (!this.selectedBoard) {
            this.resetSelect('customRomTypeSelect');
            return;
        }
        
        const compatibleTypes = compatibleRomTypesForBoard(
            this.wasm, this.selectedBoard, this.excludedRomTypes);

        const chipTypeSelect = document.getElementById('customRomTypeSelect');
        const previousValue = chipTypeSelect.value;
        
        chipTypeSelect.innerHTML = '<option value="">Select...</option>';
        compatibleTypes.forEach(alias => {
            const option = document.createElement('option');
            option.value = alias;
            option.textContent = alias;
            chipTypeSelect.appendChild(option);
        });
        chipTypeSelect.disabled = false;

        if (previousValue && compatibleTypes.includes(previousValue)) {
            chipTypeSelect.value = previousValue;
        }
    },
    
    onRomTypeChange(chipType) {
        // Get ROM type info to check for CS lines
        const chipInfo = this.wasm.chip_type_info(chipType);
        
        // Hide all CS rows first
        this.hideCs();
        
        // Show CS rows based on control lines
        let csCount = 0;
        chipInfo.control_lines.forEach(line => {
            if (line.cs_type === 'configurable') {
                csCount++;
                const csRow = document.getElementById(`customCs${csCount}Row`);
                if (csRow) {
                    csRow.classList.add('visible');
                }
            }
        });

        this.applyByteOrder();
        this.updateBuildButton();
    },
    
    // Hide the CS rows. Deliberately does NOT clear their values.
    //
    // Which rows are shown, and which values reach the config, are both decided
    // by the chip type's control_lines (see onRomTypeChange and buildConfig) -
    // never by what a dropdown happens to hold. A hidden row is exactly a row
    // buildConfig will not read, so leaving its value alone cannot affect a
    // build. It is simply remembered, and reappears if the user comes back to a
    // chip type that has that line.
    //
    // Clearing here used to lose the user's CS selections on every repopulate:
    // the auto-fill after a device read calls onModelChange (hides) and then
    // onRomTypeChange (hides, then re-shows), so the rows came back empty. That
    // also invalidated any built firmware, since CS is part of configSignature.
    hideCs() {
        ['customCs1Row', 'customCs2Row', 'customCs3Row'].forEach(id => {
            document.getElementById(id).classList.remove('visible');
        });
    },
    
    // A snapshot of every input the built firmware is derived from. Compared
    // against the snapshot taken at build time to tell whether the image in
    // hand still corresponds to what the form says - see hasCurrentBuild().
    //
    // Reads the controls directly rather than going via buildConfig(), which
    // assumes a complete, valid form and throws on a partial one. This runs on
    // every change event, valid or not.
    //
    // The plugins are identified by URL, not by the select value, because the
    // URL is what the build actually fetches and embeds. selectedBoard and
    // selectedMcu are omitted as they are just echoes of the pcb/mcu selects.
    configSignature() {
        const value = (id) => document.getElementById(id).value;
        const sizeHandling = document.querySelector('input[name="customSizeHandling"]:checked');

        return JSON.stringify({
            model: value('customModelSelect'),
            pcb: value('customPcbSelect'),
            mcu: value('customMcuSelect'),
            version: value('customVersionSelect'),
            // The size built for, rather than the one selected: firmware that
            // doesn't support the selected size builds the same image for M.
            boardSize: this.imageBoardSize(),
            romType: value('customRomTypeSelect'),
            sizeHandling: sizeHandling ? sizeHandling.value : '',
            // File format and load address both feed the build, so a change to
            // either must invalidate a built image.
            fileFormat: this.selectedFileFormat(),
            loadAddress: value('customLoadAddress').trim(),
            swapBytes: document.getElementById('customSwapBytes').checked,
            cs: ['customCs1Select', 'customCs2Select', 'customCs3Select'].map(value),
            systemPlugin: this.selectedSystemPlugin ? this.selectedSystemPlugin.url : '',
            userPlugin: this.selectedUserPlugin ? this.selectedUserPlugin.url : '',
            // The generation, not the name or size, is what identifies the ROM
            // contents - see chipFileGeneration. The name is carried too, since
            // the build embeds it in the config.
            romFile: this.chipFileName,
            romFileGeneration: this.chipFileGeneration
        });
    },

    // Whether we hold a built image that still matches the form.
    //
    // Truthiness of builtFirmware is not enough: the form can move on after a
    // build - including when the code repopulates it after a device read - and
    // an image built from a different configuration must not be programmed or
    // saved as though it were the current one.
    hasCurrentBuild() {
        if (!this.builtFirmware) return false;
        if (this.builtFrom === this.configSignature()) return true;

        // Report what moved. Without this, a build going stale is indistinguishable
        // from the tool being broken - and the form can be changed by the code
        // itself (a device read repopulates it), not just by the user.
        const stale = this.staleFields().join(', ');
        if (stale !== this.lastStaleLogged) {
            console.log('Built firmware is stale - changed since build:', stale);
            this.lastStaleLogged = stale;
        }
        return false;
    },

    // Which parts of the configuration have moved since the build.
    staleFields() {
        if (!this.builtFrom) return [];
        const was = JSON.parse(this.builtFrom);
        const now = JSON.parse(this.configSignature());
        return Object.keys(now).filter(
            k => JSON.stringify(was[k]) !== JSON.stringify(now[k])
        );
    },

    // Throw away the built image, requiring a rebuild before it can be
    // programmed or saved again.
    discardBuild() {
        this.builtFirmware = null;
        this.builtFrom = null;
        document.getElementById('customSaveBtn').disabled = true;
        updateOneRomControls();
    },

    updateBuildButton() {
        const model = document.getElementById('customModelSelect').value;
        const pcb = document.getElementById('customPcbSelect').value;
        const mcu = document.getElementById('customMcuSelect').value;
        const version = document.getElementById('customVersionSelect').value;
        const chipType = document.getElementById('customRomTypeSelect').value;
        
        // Check if all required fields are filled
        let allFilled = model && pcb && mcu && version && this.chipFile && chipType;
        
        // Check CS lines if visible
        if (allFilled) {
            ['customCs1Row', 'customCs2Row', 'customCs3Row'].forEach(rowId => {
                const row = document.getElementById(rowId);
                if (row.classList.contains('visible')) {
                    const select = document.getElementById(rowId.replace('Row', 'Select'));
                    if (!select.value) {
                        allFilled = false;
                    }
                }
            });
        }
        
        // Plugin validation: a user plugin requires a system plugin. Show the
        // reason visibly rather than silently disabling the user control.
        const pluginMsg = this.getPluginValidationMessage();
        this.showPluginMessage(pluginMsg);
        if (pluginMsg) {
            allFilled = false;
        }

        // Where the firmware doesn't support the selected Board Size, the
        // select keeps its value and the image is built for M.
        document.getElementById('customBoardSizeNote').textContent = boardSizeNote(
            this.wasm, version, document.getElementById('customBoardSizeSelect').value);

        document.getElementById('customBuildBtn').disabled = !allFilled;

        // A built image belongs to the form it was built from. Once the form
        // moves on the image is stale - neither programmable nor worth saving -
        // until it is rebuilt.
        document.getElementById('customSaveBtn').disabled = !this.hasCurrentBuild();
        updateOneRomControls();
    },
    
    async buildFirmware() {
        const buildBtn = document.getElementById('customBuildBtn');

        // Validate the Intel HEX load address up front, so a malformed value
        // gives a clear message here rather than a raw decode error from gen.
        const addrErr = this.loadAddressValidationMessage();
        if (addrErr) {
            alert(addrErr);
            return;
        }

        buildBtn.disabled = true;
        buildBtn.textContent = 'Building...';
        
        try {
            // Fetch plugin binaries first: buildConfig needs each plugin's
            // actual length to choose its size_handling (see pluginChipSet).
            buildBtn.textContent = 'Fetching plugins...';
            await this.prefetchPlugins();

            // Build JSON config
            const config = this.buildConfig();
            const configJson = JSON.stringify(config);
            
            console.log('Config JSON:', configJson);
            
            // Get firmware version and family
            const version = document.getElementById('customVersionSelect').value;
            const boardInfo = this.wasm.board_info(this.selectedBoard);
            const family = boardInfo.mcu_family;
            
            // Download base firmware
            buildBtn.textContent = 'Downloading base firmware...';
            const baseFirmware = await downloadBaseFirmware(version, this.selectedBoard, this.selectedMcu);
            console.log('Base firmware:', baseFirmware.length, 'bytes');
            
            // Create builder
            buildBtn.textContent = 'Building config...';
            const builder = this.wasm.gen_builder_from_json(version, family, configJson);
            
            // Get file specs. With plugins there is one spec per plugin binary
            // (by URL) plus one for the ROM (by its in-memory filename).
            const fileSpecs = this.wasm.gen_file_specs(builder);
            console.log('File specs:', fileSpecs);

            // Add each file: the ROM from memory, plugin binaries fetched from
            // their URLs and SHA-256 verified against the manifest.
            for (const spec of fileSpecs) {
                if (spec.source === this.chipFileName) {
                    this.wasm.gen_add_file(builder, spec.id, Array.from(this.chipFile));
                } else {
                    // Plugin: already fetched and verified by prefetchPlugins().
                    const bytes = this.pluginBytes.get(spec.source);
                    if (!bytes) {
                        throw new Error(`Plugin not pre-fetched: ${spec.source}`);
                    }
                    this.wasm.gen_add_file(builder, spec.id, Array.from(bytes));
                }
            }
            
            // Build properties
            const versionParts = version.split('.');
            const properties = {
                version: {
                    major: parseInt(versionParts[0]),
                    minor: parseInt(versionParts[1]),
                    patch: parseInt(versionParts[2]),
                    build: 0
                },
                board: this.selectedBoard,
                mcu_variant: this.selectedMcu,
                board_size: this.imageBoardSize(),
                serve_alg: 'default',
                boot_logging: true
            };
            
            // Build firmware
            buildBtn.textContent = 'Building metadata...';
            const images = this.wasm.gen_build(builder, properties);
            const metadata = new Uint8Array(images.metadata);
            const romImages = new Uint8Array(images.firmware_images);
                
            console.log('Metadata:', metadata.length, 'bytes');
            console.log('ROM images:', romImages.length, 'bytes');
            
            // Combine base firmware + metadata + ROM images
            buildBtn.textContent = 'Combining...';
            this.builtFirmware = await this.wasm.gen_assemble(properties, baseFirmware, metadata, romImages);
            this.builtFrom = this.configSignature();
            this.lastStaleLogged = null;
            
            console.log('Complete firmware:', this.builtFirmware.length, 'bytes');
            
            // Enable save and program buttons
            document.getElementById('customSaveBtn').disabled = false;
            updateOneRomControls();

            buildBtn.textContent = 'Build Complete!';
            setTimeout(() => {
                try {
                    buildBtn.textContent = 'Build Firmware';
                    buildBtn.disabled = false;
                    updateOneRomControls();
                } catch (error) {
                    console.error('Error in build button reset:', error);
                }
            }, 2000);
            
        } catch (error) {
            console.error('Build error:', error);
            alert('Failed to build firmware: ' + error);
            buildBtn.textContent = 'Build Firmware';
            buildBtn.disabled = false;
        }
    },
    
    buildConfig() {
        // The uploaded bytes are handed to gen unchanged (gen_add_file); the
        // format/load_address fields tell gen how to decode them at build time.
        const romConfig = buildRomConfig(this.wasm, {
            fileName: this.chipFileName,
            chipType: document.getElementById('customRomTypeSelect').value,
            sizeHandling: document.querySelector('input[name="customSizeHandling"]:checked').value,
            fileFormat: this.selectedFileFormat(),
            loadAddress: document.getElementById('customLoadAddress').value.trim(),
            swapBytes: document.getElementById('customSwapBytes').checked,
            csSelectValues: ['customCs1Select', 'customCs2Select', 'customCs3Select']
                .map(id => document.getElementById(id).value)
        });

        // Build full config. Plugin chip_sets come first (system at index 0,
        // user at index 1), then the ROM set. rom_sets and chip_sets are
        // synonyms in the config, so array order is slot order.
        const romSets = this.getPluginChipSets();
        romSets.push({
            type: 'single',
            roms: [romConfig]
        });

        return {
            version: 1,
            description: `Custom single ROM: ${this.chipFileName}`,
            rom_sets: romSets
        };
    },
    
    async saveFirmware() {
        if (!this.hasCurrentBuild()) return;

        const pcbSelect = document.getElementById('customPcbSelect');
        const pcbName = pcbSelect.options[pcbSelect.selectedIndex].text
            .toLowerCase()
            .replace(/\s+/g, '-');
        const version = document.getElementById('customVersionSelect').value;
        const filename = `onerom-${pcbName}-v${version}-custom.bin`;

        if (window.showSaveFilePicker) {
            try {
                const handle = await window.showSaveFilePicker({
                    suggestedName: filename,
                    types: [{
                        description: 'Binary Files',
                        accept: { 'application/octet-stream': ['.bin'] }
                    }]
                });
                const writable = await handle.createWritable();
                await writable.write(this.builtFirmware);
                await writable.close();
            } catch (error) {
                if (error.name !== 'AbortError') {
                    console.error('Save error:', error);
                    alert('Failed to save file: ' + error.message);
                }
            }
        } else {
            const blob = new Blob([this.builtFirmware], { type: 'application/octet-stream' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
        }
    },
    
    resetSelect(id) {
        const select = document.getElementById(id);
        select.innerHTML = '<option value="">Select...</option>';
        select.disabled = true;
    },

    // ---- Board Size ----------------------------------------------------

    // Fill the Board Size select for a board, or for none, and re-apply the
    // intent.
    populateBoardSize(board) {
        populateBoardSizeSelect(
            this.wasm,
            document.getElementById('customBoardSizeSelect'),
            [document.getElementById('customBoardSizeRow')],
            board,
            this.boardSizeIntent);
    },

    // The board size the image is built for.
    imageBoardSize() {
        return imageBoardSize(
            this.wasm,
            document.getElementById('customVersionSelect').value,
            document.getElementById('customBoardSizeSelect').value);
    },

    // Take the board size of the device read by the latest Connect as intent,
    // once per Connect. A device without a size, such as an Ice, sets M. The
    // caller re-populates the select.
    applyDeviceBoardSize(device) {
        if (!device || device.connectCount === this.boardSizeConnect) return;
        this.boardSizeIntent = device.boardSize || 'M';
        this.boardSizeConnect = device.connectCount;
    },

    // ---- Plugins (Fire only) -------------------------------------------

    // Show or hide the MCU variant row for the current model. Fire is always
    // RP2350, so the selector is redundant and hidden; the value is still set
    // by onPcbChange's single-MCU path. Ice keeps the row.
    showMcuRow(model) {
        document.getElementById('customMcuRow')
            .classList.toggle('hidden', model === 'Fire');
    },

    // Show or hide the plugins section for the current model. Loading the
    // catalogue happens in the background (Fire only) and never blocks this.
    showPluginSection(model) {
        const section = document.getElementById('customPluginsSection');
        if (model !== 'Fire') {
            section.classList.add('hidden');
            this.selectedSystemPlugin = null;
            this.selectedUserPlugin = null;
            this.clearPluginDropdowns();
            return;
        }
        section.classList.remove('hidden');
        if (this.pluginCatalogLoaded) {
            this.populatePluginDropdowns();
        } else {
            // Fire-and-forget: load then populate. Errors are contained here so
            // they can never propagate into the device-config flow.
            this.loadPluginsInBackground();
        }
    },

    // Load the catalogue (once) then populate the dropdowns. Self-contained:
    // any failure is logged, never thrown.
    async loadPluginsInBackground() {
        try {
            await this.initPluginCatalog();
            this.populatePluginDropdowns();
        } catch (error) {
            console.error('Plugin load failed:', error);
        }
    },

    clearPluginDropdowns() {
        document.getElementById('customSystemPluginSelect').innerHTML = '<option value="">None</option>';
        document.getElementById('customUserPluginSelect').innerHTML = '<option value="">None</option>';
    },

    // Load the plugin catalogue (once) via the WASM PluginCatalog, which fetches
    // the manifests through the JS callback below.
    async initPluginCatalog() {
        if (this.pluginCatalogLoaded) return;
        try {
            this.pluginCatalog = await loadPluginCatalog(
                this.wasm, (url) => this.pluginFetchCallback(url));
            this.pluginCatalogLoaded = true;
        } catch (error) {
            console.error('Failed to load plugin catalogue:', error);
            this.pluginCatalog = null;
            // Section stays visible but the dropdowns offer only None.
        }
    },

    // JS fetch callback handed to the WASM catalogue loader: (url) => Uint8Array.
    async pluginFetchCallback(url) {
        const resp = await fetch(url);
        if (!resp.ok) {
            throw new Error(`Failed to fetch ${url} (HTTP ${resp.status})`);
        }
        return new Uint8Array(await resp.arrayBuffer());
    },

    // Re-populate the plugin dropdowns for the currently-selected firmware
    // version. Called when the version changes (a plugin may gain or lose a
    // compatible release).
    onPluginVersionChange() {
        const model = document.getElementById('customModelSelect').value;
        if (model === 'Fire' && this.pluginCatalogLoaded) {
            this.populatePluginDropdowns();
        }
    },

    // Fill both dropdowns with plugins that have a release compatible with the
    // selected firmware, then re-apply the user's intent (see architectural
    // notes). Falls back when the intended plugin has no compatible release for
    // this firmware, but the intent is retained so it reappears when available.
    populatePluginDropdowns() {
        const fw = document.getElementById('customVersionSelect').value;
        const systemSelect = document.getElementById('customSystemPluginSelect');
        const userSelect = document.getElementById('customUserPluginSelect');

        this.fillPluginSelect(systemSelect, 'system_plugin', fw);
        this.fillPluginSelect(userSelect, 'user_plugin', fw);

        // Re-apply intent against the newly-available options (system falls back
        // to USB, user to None). Does NOT change the intent.
        this.applyPluginIntent(systemSelect, this.systemPluginIntent, 'usb');
        this.applyPluginIntent(userSelect, this.userPluginIntent, '');

        // Sync the resolved selections from the applied values.
        this.resolvePluginSelections();
    },

    // Fill one plugin select with the compatible plugins of the given type.
    fillPluginSelect(select, pluginType, fw) {
        select.innerHTML = '<option value="">None</option>';
        compatiblePluginsForType(this.pluginCatalog, pluginType, fw).forEach(p => {
            const option = document.createElement('option');
            option.value = p.name;
            option.textContent = `${p.display} (v${p.version})`;
            select.appendChild(option);
        });
    },

    // Apply an intent to a select: '' means the user intends None; a name that
    // is offered is selected; a name that is not offered (no compatible release
    // for this firmware) falls back, without altering the intent.
    applyPluginIntent(select, intent, fallback) {
        if (intent === '') {
            select.value = '';
        } else if (select.querySelector(`option[value="${intent}"]`)) {
            select.value = intent;
        } else if (fallback && select.querySelector(`option[value="${fallback}"]`)) {
            select.value = fallback;
        } else {
            select.value = '';
        }
    },

    // Resolve the selected plugins from the current <select> values, without
    // touching intent. Called after repopulation.
    resolvePluginSelections() {
        this.selectedSystemPlugin = this.resolveSelectedPlugin('customSystemPluginSelect');
        this.selectedUserPlugin = this.resolveSelectedPlugin('customUserPluginSelect');
        this.updateBuildButton();
    },

    // User changed the system dropdown: record the intent, then resolve.
    onSystemPluginChange() {
        this.systemPluginIntent = document.getElementById('customSystemPluginSelect').value;
        this.selectedSystemPlugin = this.resolveSelectedPlugin('customSystemPluginSelect');
        this.updateBuildButton();
    },

    // User changed the user dropdown: record the intent, then resolve.
    onUserPluginChange() {
        this.userPluginIntent = document.getElementById('customUserPluginSelect').value;
        this.selectedUserPlugin = this.resolveSelectedPlugin('customUserPluginSelect');
        this.updateBuildButton();
    },

    // Resolve the selected plugin in a dropdown to { name, url, sha256, version },
    // or null if None (or no compatible release).
    resolveSelectedPlugin(selectId) {
        return resolvePluginRelease(
            this.pluginCatalog,
            document.getElementById(selectId).value,
            document.getElementById('customVersionSelect').value);
    },

    // A user plugin requires a system plugin; return the reason to block the
    // build, or '' when valid.
    getPluginValidationMessage() {
        if (this.selectedUserPlugin && !this.selectedSystemPlugin) {
            return 'A user plugin requires a system plugin. Select a system plugin, or set the user plugin to None.';
        }
        return '';
    },

    showPluginMessage(msg) {
        const el = document.getElementById('customPluginMessage');
        el.textContent = msg;
        el.classList.toggle('hidden', !msg);
    },

    // Plugin chip_sets for the config: system first (slot 0), user second
    // (slot 1). Each is a single set with one plugin chip.
    getPluginChipSets() {
        const sets = [];
        if (this.selectedSystemPlugin) {
            const url = this.selectedSystemPlugin.url;
            sets.push(pluginChipSet(this.wasm, url, this.pluginBytes.get(url), 'system_plugin'));
        }
        if (this.selectedUserPlugin) {
            const url = this.selectedUserPlugin.url;
            sets.push(pluginChipSet(this.wasm, url, this.pluginBytes.get(url), 'user_plugin'));
        }
        return sets;
    },

    // Fetch and SHA-256 verify every selected plugin binary up front, caching
    // them by URL in this.pluginBytes, before buildConfig needs their lengths.
    async prefetchPlugins() {
        this.pluginBytes = await prefetchPlugins(
            [this.selectedSystemPlugin, this.selectedUserPlugin]);
    }
};

// =============================================================================
// ROM Slot Builder
// -----------------------------------------------------------------------------
// A second custom-builder tab, alongside the Custom ROM Image tab, that builds a
// MULTI-slot image: several ROM images, one selected at power-on by the board's
// image-select jumpers. It parallels CustomImageManager and reuses the shared
// stateless helpers above, but owns its own DOM ids and its own INTENT (the slot
// list, version, plugin choices), none of it hoisted or shared - mirroring the
// versionIntent/systemPluginIntent pattern so the two tabs cannot couple.
//
// Fire-only by construction: the flash tally and image_size are v2-schema (0.7.0+)
// only, so the version picker is gated to firmware >= min_schema_version(). That
// makes the tab RP2350-only, so there is no Model and no MCU-variant selector -
// the build's mcu_variant is the constant 'RP2350' (A/B silicon share firmware).
// =============================================================================

// Reserved-per-plugin flash footprint for the tally. Hard-coded (per the design
// brief): a plugin slot is padded to its 64KB slot size, so this matches the
// bytes a plugin actually contributes to the built image.
const SLOT_PLUGIN_SIZE = 64 * 1024;

// Format a byte count as KB/MB, matching the mockup's `kb()`.
function sbKb(n) {
    if (n >= 1048576) return (n / 1048576).toFixed(n % 1048576 ? 2 : 0) + 'MB';
    return (n / 1024).toFixed(n % 1024 ? 1 : 0) + 'KB';
}

// Escape a value for injection into an HTML attribute via innerHTML. Source stays
// ASCII; user text (filenames, descriptions, load addresses) is escaped here.
function sbAttr(v) {
    return String(v)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// Compare two "major.minor.patch(.build)" version strings numerically.
function sbVersionCmp(a, b) {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d) return d > 0 ? 1 : -1;
    }
    return 0;
}
function sbVersionGte(a, b) { return sbVersionCmp(a, b) >= 0; }

// ---- Jumper-legend helpers (ported verbatim from the locked mockup, class
// names namespaced sb-*). Driven by board_info().jumper_header. --------------

// Corner-to-corner cross, drawn in the box's own colour.
const SB_CROSS = `<svg viewBox="0 0 100 100" preserveAspectRatio="none"><line x1="0" y1="0" x2="100" y2="100"/><line x1="100" y1="0" x2="0" y2="100"/></svg>`;
const SB_EMPTY_CELL = `<div class="sb-jcell"><span class="sb-pin sb-blank"></span><span class="sb-lbl">&nbsp;</span></div>`;

function sbColTokens(c) { return [].concat(c.row1 || [], c.row2 || [], c.row3 || []); }

// A pin's label from its config name: "sel_c" -> "C", "x1" -> "X1".
function sbPinLetter(pin) {
    return pin.indexOf('sel_') === 0 ? pin.slice(4).toUpperCase() : pin.toUpperCase();
}

// Classify a physical column by the roles it carries. `sel` wins over power, so a
// column that is e.g. SEL_B on top / GND on bottom is a select column. Power is
// the 5V/GND pair, keyed on 5V - `gnd` alone is the bottom pad of every select
// column and of non-select ground pads, so it must not classify as power.
function sbClassifyColumn(c) {
    const toks = sbColTokens(c);
    const sel = toks.find(t => t.indexOf('sel_') === 0);
    if (sel) return { kind: 'select', pin: sel, letter: sbPinLetter(sel) };
    if (toks.indexOf('5v') >= 0) return { kind: 'power' };
    const np = r => Array.isArray(r) && r.length === 1 && r[0] === 'np';
    if (np(c.row1) && np(c.row2)) return { kind: 'np' };
    return { kind: 'other' };
}

function sbSortedCols(h) { return h.columns.slice().sort((a, b) => a.col - b.col); }

// The pins a board can reserve, as config names: its image select pins, then X1
// and X2 where it has them.
function sbReservablePins(info) {
    const pins = info.sel_pins.map((_, i) => 'sel_' + String.fromCharCode(97 + i));
    if (info.pin_x1 != null) pins.push('x1');
    if (info.pin_x2 != null) pins.push('x2');
    return pins;
}

// "A", "A and B", "A, B and C".
function sbAndList(items) {
    if (items.length < 2) return items.join('');
    return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
}

// Short board code for the wireframe label: the board name with the Fire/Ice
// family prefix dropped and the rest uppercased - "fire-24-f" -> "24F",
// "fire-40-b" -> "40B", "ice-24-f" -> "24F".
function sbBoardShortCode(name) {
    return name.split('-').slice(1).join('').toUpperCase();
}

// [path, value] for each setting in obj, a nested config object.
function flattenSettings(obj, path = []) {
    return Object.entries(obj).flatMap(([key, value]) =>
        value !== null && typeof value === 'object' && !Array.isArray(value)
            ? flattenSettings(value, path.concat(key))
            : [[path.concat(key), value]]);
}

// A firmware override's config name from its path, for example led_enabled for
// led.enabled.
function overrideName(path) {
    const key = path[path.length - 1];
    return path[0] === 'led' ? `led_${key}` : key;
}

async function saveBytes(bytes, filename) {
    if (window.showSaveFilePicker) {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: filename,
                types: [{
                    description: 'Binary Files',
                    accept: { 'application/octet-stream': ['.bin'] }
                }]
            });
            const writable = await handle.createWritable();
            await writable.write(bytes);
            await writable.close();
        } catch (error) {
            if (error.name !== 'AbortError') {
                console.error('Save error:', error);
                alert('Failed to save file: ' + error.message);
            }
        }
    } else {
        const blob = new Blob([bytes], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
    }
}

// ROM Slot Builder manager
const SlotBuilderManager = {
    wasmInitialized: false,
    wasm: null,

    // v2-schema floor, read once from the WASM in init().
    minSchemaVersion: null,

    // Device config. selectedMcu is the constant 'RP2350' (exposed for C2's
    // Program step); A/B share the RP2350 firmware, so there is no selector.
    selectedBoard: null,
    selectedMcu: 'RP2350',

    // Board-derived, refreshed on every PCB change: the jumper-header descriptor
    // (null when the board isn't characterised -> generic-text legend), the pins
    // the board can reserve (sbReservablePins), and the ROM types compatible with
    // the board.
    jumperHeader: null,
    reservable: [],
    romTypes: [],

    // Reserved-pin INTENT: the ticked pins' config names. A pin the selected
    // board doesn't have stays ticked here but isn't reserved.
    reservedIntent: new Set(),

    // Refreshed by render(): the image select pins the firmware reads, lowest
    // bit first, from image_select_pins, and each ROM slot whose layout uses a
    // reserved pin, from slotsUsingReservedPins.
    selectPins: [],
    pinClashes: [],

    // Slots are user INTENT: an ordered array of slot objects, untouched by device
    // re-detect (mirrors versionIntent). uid gives each slot a stable id; the file
    // generation identifies a slot's uploaded bytes for staleness (see the note on
    // CustomImageManager.chipFileGeneration).
    slots: [],
    uid: 0,
    fileGeneration: 0,

    // Firmware-version INTENT: the version the user explicitly chose, or null.
    versionIntent: null,

    // Board Size INTENT, as CustomImageManager's, taken from the device on
    // Connect or Detect. boardSizeFromDevice records whether the device chose
    // it, for the over-capacity warning.
    boardSizeIntent: 'M',
    boardSizeFromDevice: false,
    boardSizeConnect: 0,

    // Plugins (Fire only). Same shape/flow as CustomImageManager, reading this
    // tab's own slot* ids. Intent is tracked separately from the <select> value so
    // it survives repopulation. System defaults to USB.
    pluginCatalog: null,
    pluginCatalogLoaded: false,
    selectedSystemPlugin: null,
    selectedUserPlugin: null,
    pluginBytes: null,
    systemPluginIntent: 'usb',
    userPluginIntent: '',

    // Whether a slot doesn't fit on any flash chip (set by updateCapacity, read
    // by updateBuildButton to block the build).
    over: false,

    // The built image and the configSignature() it was built from. Any change to
    // the form makes the image stale - see hasCurrentBuild().
    builtFirmware: null,
    builtFrom: null,

    // filename-key -> bytes for the current build, populated by buildConfig and
    // read in the gen_add_file loop.
    slotFileMap: null,

    async init() {
        if (this.wasmInitialized) return;
        try {
            // Reuse the single shared WASM instance; never re-init the module.
            this.wasm = await wasmReady;
            this.wasmInitialized = true;

            this.minSchemaVersion = this.wasm.min_schema_version();

            this.slots = [this.newSlot()];

            const pcbSelect = document.getElementById('slotPcbSelect');
            populateSelect(pcbSelect, usbBoardsForFamily(this.wasm, 'RP2350'));

            this.setupEventListeners();

            // Fire always offers plugins: load the catalogue in the background.
            this.loadPluginsInBackground();

            // Reconcile the board + version with any connected device. A
            // recognised Fire selects its board (and renders via onBoardChange);
            // otherwise the tab opens on "Select..." - render() draws the empty
            // state (placeholder legend + slot hints). Slots are user intent and
            // are left untouched (see applyDetectedDeviceToSlots).
            await applyDetectedDeviceToSlots();
            if (!this.selectedBoard) this.render();
        } catch (error) {
            console.error('Error initializing ROM Slot Builder:', error);
        }
    },

    setupEventListeners() {
        document.getElementById('slotPcbSelect').addEventListener('change', (e) => {
            if (e.target.value) {
                this.onBoardChange(e.target.value);
            } else {
                // Back to "Select...": drop the board but keep the slots intact.
                this.clearBoard();
            }
        });

        document.getElementById('slotVersionSelect').addEventListener('change', (e) => {
            // A genuine user pick; record it as intent so it survives repopulates.
            this.versionIntent = e.target.value || null;
            this.onPluginVersionChange();
            // image_size ignores the version for v2, but the size the image is
            // built for, plugin availability, reserved pin support and build
            // staleness may move.
            this.render();
        });

        document.getElementById('slotBoardSizeSelect').addEventListener('change', (e) => {
            // A genuine user pick, recorded as intent so it survives repopulates.
            this.boardSizeIntent = e.target.value;
            this.boardSizeFromDevice = false;
            this.updateCapacity();
        });

        document.getElementById('slotSystemPluginSelect').addEventListener('change', () => {
            this.onSystemPluginChange();
        });
        document.getElementById('slotUserPluginSelect').addEventListener('change', () => {
            this.onUserPluginChange();
        });

        document.getElementById('slotAddBtn').addEventListener('click', () => {
            this.slots.push(this.newSlot(this.slots[this.slots.length - 1]));
            this.render();
        });

        document.getElementById('slotDetectBtn').addEventListener('click', () => useOneRomClaimed(() => this.detectDevice()));

        document.getElementById('slotLoadDeviceBtn').addEventListener('click', () => useOneRomClaimed(() => this.loadFromDevice()));
        document.getElementById('slotLoadFileBtn').addEventListener('click', () =>
            document.getElementById('slotLoadFileInput').click());
        document.getElementById('slotLoadFileInput').addEventListener('change', e => this.loadFromFile(e));

        document.getElementById('slotBuildBtn').addEventListener('click', () => this.buildFirmware());
        document.getElementById('slotSaveBtn').addEventListener('click', () => this.saveFirmware());
    },

    // Detect: run the same connect-and-read flow as the page's Connect button.
    // readAndDisplayDeviceInfo sets detectedDevice and calls
    // applyDetectedDeviceToSlots, which auto-selects the One ROM type for a
    // recognised Fire (changing it even if one was already picked) and leaves it
    // on "Select..." otherwise. An Ice gets an explicit warning here, since the
    // user pressed Detect expecting a result.
    async detectDevice() {
        const btn = document.getElementById('slotDetectBtn');
        const original = btn.textContent;

        // Anchor the view to the Detect button. connectAndRead un-hides the Device
        // Information panel, which sits above the tabs, so it pushes this button
        // (and the PCB row) down the page. Record the button's viewport position
        // now; the finally block restores it, so the user's view doesn't jump.
        const anchorTop = btn.getBoundingClientRect().top;

        btn.textContent = 'Detecting...';
        try {
            // Releases the device itself (readAndReleaseDevice) - do not disconnect
            // again here.
            await connectAndRead();

            if (detectedDevice && detectedDevice.model === 'ice') {
                alert('The connected device is a One ROM Ice. This tab is Fire-only ' +
                    '- use the Custom ROM Image tab or the One ROM CLI for Ice. One ' +
                    'ROM type left unchanged.');
            } else if (detectedDevice && !this.selectedBoard) {
                alert('Connected, but this revision of One ROM is not supported by ' +
                    'this tab.');
            }
        } catch (error) {
            // The user dismissing the device picker is not an error.
            if (error.name === 'NotFoundError') return;
            console.error('ROM Slot Builder detect error:', error);
            alertStage('Failed to detect One ROM: ', error);
            try { await dfu.disconnect(); } catch (e) { /* already released */ }
        } finally {
            btn.textContent = original;
            // Restore the anchor: scroll by however far the button moved, so it
            // ends up back where it was on screen (0 if nothing shifted). Reading
            // getBoundingClientRect here forces a settled layout first.
            window.scrollBy(0, btn.getBoundingClientRect().top - anchorTop);
        }
    },

    // A fresh slot. Add-slot inherits the previous slot's ROM type + CS (and
    // format/size handling), never its file, label or Swap bytes. Swap bytes
    // goes with the file. byteOrder and byteOrderKey are as applyByteOrder sets
    // them.
    newSlot(prev) {
        return {
            id: ++this.uid,
            filename: null,
            fileBytes: null,
            fileGen: 0,
            typeAlias: prev ? prev.typeAlias : '',
            sizeHandling: prev ? prev.sizeHandling : 'none',
            fileFormat: prev ? prev.fileFormat : 'binary',
            loadAddr: '',
            swapBytes: false,
            byteOrder: undefined,
            byteOrderKey: null,
            csValues: prev ? [...prev.csValues] : ['active_low', 'active_low', 'active_low'],
            label: '',
            standby: false,
            bootSlot: false
        };
    },

    maxSlots() { return 1 << this.selectPins.length; },   // 2^(image select pins read)
    version() { return document.getElementById('slotVersionSelect').value; },
    boardSize() { return document.getElementById('slotBoardSizeSelect').value; },
    imageBoardSize() { return imageBoardSize(this.wasm, this.version(), this.boardSize()); },

    // The reserved pins as config names, in board order: the ticked pins the
    // selected board has.
    reservedPins() {
        if (!this.selectedBoard) return [];
        return this.reservable.filter(p => this.reservedIntent.has(p));
    },

    // Whether pins are reserved and the selected firmware doesn't support
    // reserved pins.
    reservedUnsupported() {
        const version = this.version();
        return this.reservedPins().length > 0 && !!version && !this.wasm.supports_reserved_pins(version);
    },

    // Whether a slot is in standby mode and the selected firmware doesn't
    // support standby mode.
    standbyUnsupported() {
        const version = this.version();
        return this.slots.some(s => s.standby) && !!version && !this.wasm.supports_standby(version);
    },

    // Whether a slot is the boot slot and the selected firmware doesn't support
    // a boot slot.
    bootSlotUnsupported() {
        const version = this.version();
        return this.slots.some(s => s.bootSlot) && !!version && !this.wasm.supports_boot_slot(version);
    },

    // " with C and D reserved" where image select pins are reserved, else "".
    withReservedJumpers() {
        const letters = this.reservedPins().filter(p => p.indexOf('sel_') === 0).map(sbPinLetter);
        return letters.length ? ` with ${sbAndList(letters)} reserved` : '';
    },

    // Whether the jumpers can't select slot i.
    unselectable(i) { return !!this.selectedBoard && i >= this.maxSlots(); },

    // The reserved pin slot i uses, or undefined.
    pinClash(i) {
        const clash = this.pinClashes.find(c => c.card === i);
        return clash && clash.pin;
    },

    async onBoardChange(boardName) {
        this.selectedBoard = boardName;
        const info = this.wasm.board_info(boardName);
        this.jumperHeader = info.jumper_header || null;
        this.reservable = sbReservablePins(info);
        this.romTypes = compatibleRomTypesForBoard(this.wasm, boardName, []);

        // Drop any slot type no longer compatible (the picker will show
        // "- select -" again).
        this.slots.forEach(s => {
            if (s.typeAlias && !this.romTypes.includes(s.typeAlias)) s.typeAlias = '';
        });

        this.populateBoardSize();
        await this.loadVersions();
        this.render();
    },

    // Deselecting the One ROM type (back to "Select..."). The slots are user
    // intent and are left completely intact - their files, ROM types, chip
    // selects, size handling, and labels all persist. Only the board-derived
    // DISPLAY reverts to the no-board state: the wireframe and each slot's jumper
    // diagram show their placeholders (keyed on selectedBoard), and the version
    // picker returns to its disabled "Select..." placeholder. Reselecting a board
    // runs onBoardChange, which re-validates the still-intact slots, so nothing is
    // lost - reselect the same board and everything is exactly as it was.
    clearBoard() {
        this.selectedBoard = null;

        const version = document.getElementById('slotVersionSelect');
        version.innerHTML = '<option value="">Select...</option>';
        version.disabled = true;
        const message = document.getElementById('slotVersionMessage');
        message.className = 'sb-note';
        message.textContent = '';
        this.populateBoardSize();

        this.render();
    },

    // Populate the version picker with the board's compatible firmware, filtered
    // to the v2-schema floor (making the tab Fire-only). An empty result is
    // handled gracefully: the picker is disabled with a short message, not left a
    // dead dropdown, and the Build button stays disabled.
    async loadVersions() {
        const select = document.getElementById('slotVersionSelect');
        const message = document.getElementById('slotVersionMessage');
        try {
            const { versions, latest } = await fetchCompatibleVersions(this.selectedBoard, 'RP2350');
            const min = this.minSchemaVersion;
            const filtered = versions.filter(v => sbVersionGte(v, min));

            if (filtered.length === 0) {
                select.innerHTML = '<option value="">None available</option>';
                select.disabled = true;
                message.className = 'sb-note sb-error';
                message.textContent =
                    `No v${min}+ firmware is available for this board yet. The ROM Slot ` +
                    `Builder needs 0.7.0-series firmware; use the Custom ROM Image tab ` +
                    `for older firmware.`;
            } else {
                populateSelect(select, filtered.map(v => ({ value: v, label: `v${v}` })));
                // Re-apply an explicit choice if still offered; else latest; else
                // the newest v2 version available.
                if (this.versionIntent && filtered.includes(this.versionIntent)) {
                    select.value = this.versionIntent;
                } else if (filtered.includes(latest)) {
                    select.value = latest;
                } else {
                    select.value = filtered[0];
                }
                message.className = 'sb-note';
                message.textContent = '';
            }
        } catch (error) {
            console.error('Error fetching firmware versions:', error);
            message.className = 'sb-note sb-error';
            message.textContent = 'Failed to fetch firmware versions.';
        }
        // The version was set programmatically (no change event), so refresh the
        // plugin dropdowns for the newly-selected firmware.
        this.onPluginVersionChange();
    },

    render() {
        this.selectPins = this.selectedBoard
            ? this.wasm.image_select_pins(this.selectedBoard, this.reservedPins())
            : [];
        this.pinClashes = this.slotsUsingReservedPins();

        this.renderReserveRow();
        this.renderLegend();

        const host = document.getElementById('slotList');
        host.innerHTML = '';
        this.slots.forEach((s, i) => {
            this.applyByteOrder(s);
            host.appendChild(this.slotCard(s, i));
        });

        document.getElementById('slotCount').textContent =
            '(' + this.slots.length + (this.slots.length === 1 ? ' slot)' : ' slots)');

        // A slot's ROM types come from the board, so Add is disabled without one.
        const noBoard = !this.selectedBoard;
        document.getElementById('slotAddBtn').disabled = noBoard;
        document.getElementById('slotAddHint').textContent =
            noBoard ? 'Select a One ROM type to add slots.' : '';

        this.updateCapacity();
    },

    // The Reserved Pins row: a box per pin the board can reserve, and the note
    // where the firmware doesn't support reserved pins.
    renderReserveRow() {
        const row = document.getElementById('slotReserveRow');
        const shown = !!this.selectedBoard && this.reservable.length > 0;
        document.getElementById('slotReserveLabel').classList.toggle('hidden', !shown);
        row.classList.toggle('hidden', !shown);
        row.innerHTML = this.reservable.map(p =>
            `<label class="sb-reserve" title="${p.toUpperCase()}">` +
            `<input type="checkbox" data-pin="${p}" ${this.reservedIntent.has(p) ? 'checked' : ''}><span>${sbPinLetter(p)}</span></label>`
        ).join('') +
            `<span class="help-text" title="Reserve a pin for another use, for example a pin connected to a host's reset line. Requires firmware v0.8.0 or later.">&#9432;</span>`;
        row.querySelectorAll('input').forEach(box => box.addEventListener('change', e => {
            if (e.target.checked) this.reservedIntent.add(e.target.dataset.pin);
            else this.reservedIntent.delete(e.target.dataset.pin);
            this.render();
        }));

        const note = document.getElementById('slotReserveNote');
        const unsupported = this.reservedUnsupported();
        note.className = unsupported ? 'sb-note sb-error' : 'sb-note';
        note.textContent = unsupported
            ? `Firmware v${this.version()} doesn't support reserved pins. Choose v0.8.0 or later, or untick the reserved pins.`
            : '';
    },

    // ---- Jumper legend + per-slot hint (ported from the mockup) -------------

    // Board wireframe driven by the header descriptor, or a generic fallback (no
    // wireframe) for boards not yet characterised.
    renderLegend() {
        const host = document.getElementById('slotLegend');

        // No One ROM type chosen yet: the jumper count and wireframe are unknown.
        // The general mechanics live in the mainline Help above; here we just
        // prompt for a type to fill in this One ROM's specifics.
        if (!this.selectedBoard) {
            host.innerHTML =
                `<div class="sb-legend-note">` +
                    `<p class="sb-legend-empty">Select a One ROM type to see its jumper positions.</p>` +
                `</div>`;
            return;
        }

        const h = this.jumperHeader;
        const letters = this.selectPins.map(sbPinLetter);
        const jlist = letters.join('/');
        const plural = letters.length > 1;
        const reserved = this.reservedPins().map(sbPinLetter);
        const hasPower = !!h && sbSortedCols(h).some(c => sbClassifyColumn(c).kind === 'power');

        // The general encoding rule is in the mainline Help. The box beside the
        // wireframe contains this One ROM's revision-specific detail: which
        // jumpers select the slot, the reserved pins and the 5V/GND warning.
        const note =
            `<div class="sb-legend-note">` +
                (letters.length
                    ? `<p>This One ROM's slot select jumper${plural ? 's' : ''}: <b>${jlist}</b>${plural ? ` (<b>${letters[0]}</b> is the least significant bit)` : ''}.</p>`
                    : `<p>Every slot select pin is reserved so One ROM serves Slot 0 at power on.</p>`) +
                (reserved.length ? `<p>Reserved: <b>${reserved.join(', ')}</b>.</p>` : ``) +
                (hasPower ? `<p>The left-most pair is <b>5V/GND</b> &mdash; never jumper.</p>` : ``) +
            `</div>`;

        if (h) {
            const cols = sbSortedCols(h);
            const maxCol = cols.length ? cols[cols.length - 1].col : 0;
            const byCol = {};
            cols.forEach(c => byCol[c.col] = c);
            let cells = '';
            for (let col = 1; col <= maxCol; col++) {
                const c = byCol[col];
                if (!c) { cells += SB_EMPTY_CELL; continue; }
                const info = sbClassifyColumn(c);
                if (info.kind === 'power')
                    cells += `<div class="sb-jcell sb-power"><span class="sb-pin" title="5V / GND &mdash; power, never jumper">${SB_CROSS}</span><span class="sb-lbl">5V<br>GND</span></div>`;
                else if (info.kind === 'select' && !this.selectPins.includes(info.pin))
                    cells += `<div class="sb-jcell"><span class="sb-pin sb-unavail" title="${info.letter} is reserved &mdash; not a slot select jumper">${SB_CROSS}</span><span class="sb-lbl">${info.letter}</span></div>`;
                else if (info.kind === 'select')
                    cells += `<div class="sb-jcell sb-active"><span class="sb-pin sb-sel" title="Jumper ${info.letter}"></span><span class="sb-lbl">${info.letter}</span></div>`;
                else if (info.kind === 'np')
                    cells += SB_EMPTY_CELL;
                else
                    cells += `<div class="sb-jcell"><span class="sb-pin sb-unavail" title="Not a slot-select jumper &mdash; leave open">${SB_CROSS}</span><span class="sb-lbl">&nbsp;</span></div>`;
            }
            host.innerHTML =
                `<div class="sb-board"><div class="sb-pin1"></div><div class="sb-jblock">${cells}</div>` +
                    `<div class="sb-brand">One R<span class="o">O</span>M<span class="sb-variant">${sbBoardShortCode(this.selectedBoard)}</span></div><div class="sb-usb">USB</div></div>` +
                note;
        } else {
            host.innerHTML =
                note +
                (letters.length ? `<div class="sb-caveat">This One ROM's jumper header isn't drawn yet &mdash; check the silkscreen for jumper${plural ? 's' : ''} <b>${jlist}</b>.</div>` : ``);
        }
    },

    // Per-slot mini physical block from the header (when known), plus the
    // always-correct "close jumper X" text.
    slotJumperHint(i) {
        // No board chosen yet: the jumper count and header are unknown, so show a
        // muted prompt instead of a misleading "all jumpers open".
        if (!this.selectedBoard) {
            return `<span class="sb-jhint sb-jhint-empty"><span>Select a One ROM type</span></span>`;
        }
        if (this.unselectable(i)) {
            return `<span class="sb-jhint"><span class="sb-slot-err">cannot be selected by jumpers${this.withReservedJumpers()}</span></span>`;
        }
        const closed = this.selectPins.filter((_, bit) => (i >> bit) & 1);
        const text = i === 0 ? 'all jumpers open' : 'close jumper' + (closed.length > 1 ? 's' : '') + ' ' + closed.map(sbPinLetter).join(', ');
        const h = this.jumperHeader;
        if (!h) return `<span class="sb-jhint"><span>${text}</span></span>`;
        const cols = sbSortedCols(h);
        const maxCol = cols[cols.length - 1].col;
        const byCol = {};
        cols.forEach(c => byCol[c.col] = c);
        let pins = '';
        for (let col = 1; col <= maxCol; col++) {
            const c = byCol[col];
            if (!c) { pins += `<span class="sb-pin sb-blank"></span>`; continue; }
            const info = sbClassifyColumn(c);
            if (info.kind === 'power') pins += `<span class="sb-pin sb-power" title="5V/GND &mdash; leave alone">${SB_CROSS}</span>`;
            else if (info.kind === 'select' && !this.selectPins.includes(info.pin)) pins += `<span class="sb-pin sb-unavail" title="${info.letter} is reserved">${SB_CROSS}</span>`;
            else if (info.kind === 'select') pins += `<span class="sb-pin${closed.includes(info.pin) ? ' sb-closed' : ' sb-sel'}" title="Jumper ${info.letter}"></span>`;
            else if (info.kind === 'np') pins += `<span class="sb-pin sb-blank"></span>`;
            else pins += `<span class="sb-pin sb-unavail">${SB_CROSS}</span>`;
        }
        return `<span class="sb-jhint"><span class="sb-pins">${pins}</span><span>${text}</span></span>`;
    },

    // ---- Slot card ----------------------------------------------------------

    slotCard(s, i) {
        const el = document.createElement('div');
        el.className = 'sb-slot';

        // ROM type size + CS count for the current type (a real, board-compatible
        // alias). CS count is the type's control lines whose cs_type is
        // 'configurable'; those are the CS dropdowns to show.
        let sizeBytes = 0;
        let csCount = 0;
        if (s.typeAlias) {
            const info = this.wasm.chip_type_info(s.typeAlias);
            sizeBytes = info.size_bytes;
            csCount = info.control_lines.filter(l => l.cs_type === 'configurable').length;
        }
        const is16 = is16BitChip(this.wasm, s.typeAlias);
        const note = is16 ? byteOrderNote(s.byteOrder, s.swapBytes) : null;
        const clash = this.pinClash(i);

        const typeOpts = ['<option value="">&mdash; select &mdash;</option>']
            .concat(this.romTypes.map(a =>
                `<option value="${sbAttr(a)}" ${a === s.typeAlias ? 'selected' : ''}>${sbAttr(a)}</option>`))
            .join('');

        // File-format options from wasm.file_formats() so the list follows
        // onerom-gen, presented as the design's dropdown (not the shared radio
        // helper, which cannot serve a per-slot dropdown).
        const fmtOpts = this.wasm.file_formats().map(f =>
            `<option value="${sbAttr(f.value)}" ${f.value === s.fileFormat ? 'selected' : ''}>${sbAttr(f.label)}</option>`).join('');

        const csUnits = [];
        for (let c = 0; c < csCount; c++) {
            const v = s.csValues[c] || 'active_low';
            csUnits.push(`<span class="sb-cs-unit"><select class="sb-cs-select" data-cs="${c}">
                    <option value="active_low" ${v === 'active_low' ? 'selected' : ''}>Active Low</option>
                    <option value="active_high" ${v === 'active_high' ? 'selected' : ''}>Active High</option>
                </select><span class="sb-cs-tag">CS${c + 1}</span></span>`);
        }

        const isRecord = s.fileFormat !== 'binary';
        el.innerHTML = `
            <div class="sb-slot-head">
                <span class="sb-handle" title="Drag to reorder">&#10303;</span>
                <span class="sb-slot-title">Slot <span class="sb-idx">${i}</span></span>
                ${this.slotJumperHint(i)}
                <span class="sb-spacer"></span>
                <button class="sb-icon-btn sb-up" title="Move up" ${i === 0 ? 'disabled' : ''}>&#8593;</button>
                <button class="sb-icon-btn sb-down" title="Move down" ${i === this.slots.length - 1 ? 'disabled' : ''}>&#8595;</button>
                <button class="sb-icon-btn sb-remove" title="Remove slot" ${this.slots.length === 1 ? 'disabled' : ''}>&#10005;</button>
            </div>
            <div class="sb-slot-body">

                <div class="sb-group-title">Source file</div>
                <div class="sb-field-grid">
                    <label>Image:</label>
                    <div class="sb-row-inline">
                        <span class="file-button sb-pick">Upload Image</span>
                        <input type="file" class="sb-file-input" accept=".bin,.rom,.hex,.ihex,.ihx,.mcs,.s19,.s28,.s37,.srec,.mot" style="display:none">
                        <span class="sb-filename ${s.filename ? 'sb-set' : ''}">${s.filename ? sbAttr(s.filename) : 'No file selected'}</span>
                        ${s.filename ? '<button class="sb-icon-btn sb-clear-file" title="Remove image">&#10005;</button>' : ''}
                        ${s.fileBytes ? '<button class="file-button sb-save-image" type="button">Save Image</button>' : ''}
                    </div>
                    <label>Format:</label>
                    <div class="sb-row-inline">
                        <select class="sb-fmt sb-fmt-select">${fmtOpts}</select>
                        <span class="help-text" title="How the uploaded file is interpreted. Binary: a raw ROM image, byte-for-byte. Intel HEX and S-record: text files holding address-tagged records, decoded before use. Auto-selected from the file extension - change to override.">&#9432;</span>
                        <span class="sb-addr-row" style="${isRecord ? 'display:inline-flex;align-items:center;gap:0.5rem;' : 'display:none'}">
                            <span class="sb-inline-lbl">Load address:</span>
                            <input type="text" class="sb-addr-input" placeholder="0x0000" value="${sbAttr(s.loadAddr)}">
                            <span class="help-text" title="Only needed if the Intel HEX or S-record file holds its data at a non-zero base address. Set this to that base (e.g. 0xE000) - it is subtracted so that becomes byte 0. Blank means 0. Accepts 57344, 0xE000, or $E000.">&#9432;</span>
                        </span>
                    </div>
                </div>

                <div class="sb-group-title">Emulated chip</div>
                <div class="sb-field-grid">
                    <label>ROM Type:</label>
                    <div class="sb-row-inline"><select class="sb-rtype sb-rtype-select">${typeOpts}</select>${sizeBytes ? `<span class="sb-rom-size">Size: ${sbKb(sizeBytes)}</span>` : ''}</div>
                    ${clash ? `<span></span><div class="sb-slot-err">This slot requires a fly-lead to ${clash}, which is a reserved pin. Untick ${clash} or choose another ROM type.</div>` : ''}

                    ${is16 ? `<label>Options:</label>
                    <div class="sb-row-inline">
                        <label class="sb-swap"><input type="checkbox" class="sb-swap-input" ${s.swapBytes ? 'checked' : ''}><span>Swap bytes</span></label>
                        <span class="help-text" title="Swaps each pair of bytes in the image. Required for a 16-bit image stored high byte first as 68000 ROM images such as Amiga Kickstart usually are. Set automatically when the image's first bytes identify its byte order.">&#9432;</span>
                    </div>` : ''}
                    ${note ? `<span></span><div class="byte-order-note${note.warning ? ' warning' : ''}">${sbAttr(note.text)}</div>` : ''}

                    <label>Size handling:</label>
                    <div class="sb-row-inline">
                        <select class="sb-sh sb-sh-select">
                            <option value="none" ${s.sizeHandling === 'none' ? 'selected' : ''}>None</option>
                            <option value="duplicate" ${s.sizeHandling === 'duplicate' ? 'selected' : ''}>Duplicate</option>
                            <option value="truncate" ${s.sizeHandling === 'truncate' ? 'selected' : ''}>Truncate</option>
                            <option value="pad" ${s.sizeHandling === 'pad' ? 'selected' : ''}>Pad</option>
                        </select>
                        <span class="help-text" title="How the image is fitted to the chip size. None: must match exactly. Duplicate: repeat the image to fill (size must divide the chip). Truncate: cut to fit. Pad: fill the remainder with padding.">&#9432;</span>
                    </div>

                    ${csCount ? `<label class="sb-cs-label">Chip selects:</label><div class="sb-row-inline sb-cs-row">${csUnits.join('')}</div>` : ''}
                </div>

                <div class="sb-group-title">Slot</div>
                <div class="sb-field-grid">
                    <label>Label:</label>
                    <div class="sb-row-inline">
                        <input type="text" class="sb-label-input" placeholder="optional, e.g. C64 KERNAL 901227-03" value="${sbAttr(s.label)}">
                        <span class="help-text" title="A short name for this ROM image, stored in the firmware metadata and shown when the device is loaded. Replaces the filename as the image's label. Leave blank to use the uploaded filename.">&#9432;</span>
                    </div>
                    <label>Options:</label>
                    <div class="sb-row-inline">
                        <label class="sb-standby"><input type="checkbox" class="sb-standby-input" ${s.standby ? 'checked' : ''}><span>Standby Mode</span></label>
                        <span class="help-text" title="With standby mode selected, One ROM doesn't serve a ROM for this slot. The image is optional.">&#9432;</span>
                        <label class="sb-boot-slot"><input type="checkbox" class="sb-boot-slot-input" ${s.bootSlot ? 'checked' : ''}><span>Boot Slot</span></label>
                        <span class="help-text" title="With boot slot selected, One ROM serves this slot at power on and ignores the image select jumpers.">&#9432;</span>
                    </div>
                </div>
            </div>`;

        // Wire events. Text inputs (description, load address) and the size-
        // handling dropdown update state WITHOUT a re-render, so typing keeps
        // focus. Only structural changes (type, file, format, Swap bytes,
        // Standby Mode, Boot Slot, CS, add/remove/move) rebuild the card list. A CS can
        // move a slot onto a reserved pin.
        el.querySelector('.sb-label-input').addEventListener('input', e => { s.label = e.target.value; this.onInputChanged(); });
        el.querySelector('.sb-rtype').addEventListener('change', e => { s.typeAlias = e.target.value; this.render(); });
        el.querySelector('.sb-pick').addEventListener('click', () => el.querySelector('.sb-file-input').click());
        el.querySelector('.sb-file-input').addEventListener('change', e => this.onFileChange(s, e));
        const clearFile = el.querySelector('.sb-clear-file');
        if (clearFile) clearFile.addEventListener('click', () => {
            s.filename = null;
            s.fileBytes = null;
            s.fileGen = ++this.fileGeneration;
            this.render();
        });
        const saveImage = el.querySelector('.sb-save-image');
        if (saveImage) saveImage.addEventListener('click', () => saveBytes(s.fileBytes, s.filename || `slot${i}.bin`));
        el.querySelector('.sb-standby-input').addEventListener('change', e => { s.standby = e.target.checked; this.render(); });
        el.querySelector('.sb-boot-slot-input').addEventListener('change', e => {
            this.slots.forEach(other => { other.bootSlot = false; });
            s.bootSlot = e.target.checked;
            this.render();
        });
        el.querySelector('.sb-fmt').addEventListener('change', e => { s.fileFormat = e.target.value; this.render(); });
        el.querySelector('.sb-sh').addEventListener('change', e => { s.sizeHandling = e.target.value; this.onInputChanged(); });
        const swap = el.querySelector('.sb-swap-input');
        if (swap) swap.addEventListener('change', e => { s.swapBytes = e.target.checked; this.render(); });
        const addr = el.querySelector('.sb-addr-input');
        if (addr) addr.addEventListener('input', e => { s.loadAddr = e.target.value; this.onInputChanged(); });
        el.querySelectorAll('.sb-cs-select').forEach(sel =>
            sel.addEventListener('change', e => { s.csValues[+e.target.dataset.cs] = e.target.value; this.render(); }));

        el.querySelector('.sb-up').addEventListener('click', () => this.move(i, i - 1));
        el.querySelector('.sb-down').addEventListener('click', () => this.move(i, i + 1));
        el.querySelector('.sb-remove').addEventListener('click', () => {
            if (this.slots.length > 1) { this.slots.splice(i, 1); this.render(); }
        });

        const handle = el.querySelector('.sb-handle');
        handle.addEventListener('mousedown', () => el.draggable = true);
        el.addEventListener('dragstart', e => { el.classList.add('sb-dragging'); e.dataTransfer.setData('text/plain', i); });
        el.addEventListener('dragend', () => {
            el.classList.remove('sb-dragging');
            el.draggable = false;
            document.querySelectorAll('#slotList .sb-slot').forEach(x => x.classList.remove('sb-drop-target'));
        });
        el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('sb-drop-target'); });
        el.addEventListener('dragleave', () => el.classList.remove('sb-drop-target'));
        el.addEventListener('drop', e => { e.preventDefault(); this.move(+e.dataTransfer.getData('text/plain'), i); });

        return el;
    },

    async onFileChange(s, e) {
        const file = e.target.files[0];
        if (!file) return;   // cancelled: keep the existing selection

        s.filename = file.name;
        s.fileBytes = new Uint8Array(await file.arrayBuffer());
        s.fileGen = ++this.fileGeneration;

        // Auto-select the file format from the extension (user-overridable).
        s.fileFormat = /\.(hex|ihex|ihx|mcs)$/i.test(file.name) ? 'ihex'
            : /\.(s19|s28|s37|srec|mot)$/i.test(file.name) ? 'srec' : 'binary';

        // Clear the input so re-selecting the same path fires change again (see
        // the same trick in CustomImageManager.onRomFileChange).
        e.target.value = '';

        this.render();
    },

    // Set a slot's Swap bytes from its image's byte order where that is
    // recognised. As in CustomImageManager.applyByteOrder the box is set only
    // when the file, its format or whether the type is 16-bit has changed. A
    // click on the box stays.
    applyByteOrder(s) {
        const is16 = is16BitChip(this.wasm, s.typeAlias);
        const key = `${s.fileGen}:${s.fileFormat}:${is16}`;
        if (key === s.byteOrderKey) return;
        s.byteOrderKey = key;
        s.byteOrder = is16 ? detectByteOrder(this.wasm, s.fileBytes, s.fileFormat) : undefined;
        if (s.byteOrder) s.swapBytes = s.byteOrder.needs_swap_bytes;
    },

    move(from, to) {
        if (to < 0 || to >= this.slots.length || from === to) { this.render(); return; }
        const [it] = this.slots.splice(from, 1);
        this.slots.splice(to, 0, it);
        this.render();
    },

    // A non-structural input changed (description, load address, size
    // handling): no re-render, but the built image may be stale and the Build
    // gate may move.
    onInputChanged() { this.updateBuildButton(); },

    // ---- Board Size ---------------------------------------------------------

    // Fill the Board Size select for the selected board and re-apply the intent.
    populateBoardSize() {
        const select = document.getElementById('slotBoardSizeSelect');
        populateBoardSizeSelect(
            this.wasm,
            select,
            [document.getElementById('slotBoardSizeLabel'), select],
            this.selectedBoard,
            this.boardSizeIntent);
    },

    // Take the board size of the device read by the latest Connect or Detect as
    // intent, once per press. A device without a size, such as One ROM Lab,
    // sets M. Returns whether it was taken.
    applyDeviceBoardSize(device) {
        if (!device || device.connectCount === this.boardSizeConnect) return false;
        this.boardSizeIntent = device.boardSize || 'M';
        this.boardSizeFromDevice = !!device.boardSize;
        this.boardSizeConnect = device.connectCount;
        return true;
    },

    // Whether the One ROM may be size L: Board Size is M because a device didn't
    // set it, and the board and firmware support L.
    boardSizeMayBeL() {
        const version = this.version();
        return this.boardSize() === 'M' && !this.boardSizeFromDevice
            && !!this.selectedBoard && !!version
            && this.wasm.board_info(this.selectedBoard).board_sizes.includes('L')
            && this.wasm.supports_board_size(version, 'L');
    },

    // ---- Flash tally --------------------------------------------------------

    // flash_layout places the slots as gen_build does, for the size the image is
    // built for, so the bar and its "over" match a real build.
    updateCapacity() {
        const version = this.version() || this.minSchemaVersion;

        // Every slot in config order, as buildConfig orders them: plugins, then
        // the ROM slots. flash_layout's sections index this list, and `card` is
        // a ROM slot's index in this.slots.
        const slots = [];
        if (this.selectedSystemPlugin) slots.push({ cls: 'sb-plugin', bytes: SLOT_PLUGIN_SIZE, label: `System plugin ${sbKb(SLOT_PLUGIN_SIZE)}` });
        if (this.selectedUserPlugin) slots.push({ cls: 'sb-plugin', bytes: SLOT_PLUGIN_SIZE, label: `User plugin ${sbKb(SLOT_PLUGIN_SIZE)}` });
        // Per-slot ROM sizing needs a board (image_size is board-specific). With no
        // board selected the slots are preserved but not sized here - the tally is
        // not meaningful without a board and Build is disabled anyway.
        if (this.selectedBoard) this.slots.forEach((s, i) => {
            // A standby or RAM slot without an image doesn't occupy flash.
            if (!s.typeAlias || (!s.fileBytes && (s.standby || this.isRam(s)))) return;
            let b = 0;
            try {
                b = this.wasm.image_size(this.selectedBoard, s.typeAlias, version);
            } catch (error) {
                // Types come from the board-compatible list, so this should not
                // happen; if it does, count it as 0 rather than breaking the bar.
                console.warn('image_size failed for', s.typeAlias, error);
            }
            if (b) slots.push({ cls: 'sb-seg-rom', bytes: b, label: `Slot ${i} ${sbKb(b)}`, card: i });
        });

        const layout = this.wasm.flash_layout(
            this.selectedMcu, this.imageBoardSize(), slots.map(s => s.bytes));
        const total = layout.total;

        // The first slot that doesn't fit on any flash chip, or null. The
        // sections stop before it.
        const notFit = layout.does_not_fit ?? null;
        this.over = notFit !== null;

        // Used counts every slot from the one that doesn't fit on, so "over"
        // shows by how much the slots exceed the flash.
        const used = layout.sections.reduce((a, sec) => a + (sec.kind === 'unused' ? 0 : sec.len), 0)
            + (this.over ? slots.slice(notFit).reduce((a, s) => a + s.bytes, 0) : 0);

        // Render each section at its offset, proportional to the total flash.
        // The slot that doesn't fit on any flash chip follows in red, clamped to
        // the space left.
        const bar = document.getElementById('slotCapBar');
        bar.innerHTML = '';
        const pct = n => (n / total * 100) + '%';
        let end = 0;
        const addSeg = (cls, offset, len, label) => {
            const d = document.createElement('div');
            d.className = 'sb-seg ' + cls;
            d.style.marginLeft = pct(offset - end);
            d.style.width = pct(len);
            d.title = label;
            bar.appendChild(d);
            end = offset + len;
        };
        for (const sec of layout.sections) {
            if (sec.kind === 'firmware') {
                addSeg('sb-fw', sec.offset, sec.len, `Firmware ${sbKb(sec.len)}`);
            } else if (sec.kind === 'slot') {
                addSeg(slots[sec.slot].cls, sec.offset, sec.len, slots[sec.slot].label);
            } else {
                addSeg('sb-unused', sec.offset, sec.len,
                    `Unused ${sbKb(sec.len)} - only a slot of ${sbKb(sec.len)} or smaller fits here`);
            }
        }
        if (this.over) {
            const s = slots[notFit];
            addSeg(s.cls + ' sb-over', end, Math.min(s.bytes, total - end), s.label);
        }

        // That slot's card shows red too, as does the card of a slot the
        // jumpers can't select or one using a reserved pin.
        const overCard = this.over ? slots[notFit].card : undefined;
        document.querySelectorAll('#slotList .sb-slot').forEach((el, i) =>
            el.classList.toggle('sb-over', i === overCard || this.unselectable(i) || !!this.pinClash(i)));

        document.getElementById('slotCapWrap').classList.toggle('sb-over', this.over);
        document.getElementById('slotCapFigs').innerHTML =
            `${sbKb(used)} / ${sbKb(total)} used &nbsp;&middot;&nbsp; ${used > total ? sbKb(used - total) + ' over' : sbKb(total - used) + ' free'}`;

        this.updateBuildButton();
    },

    updateBuildButton() {
        const board = this.selectedBoard;
        const version = this.version();
        const unready = [];
        this.slots.forEach((s, i) => {
            // A RAM slot's image is optional.
            const imageMissing = !s.fileBytes && !s.standby && !this.isRam(s);
            if (imageMissing && !s.typeAlias) unready.push(`Slot ${i} requires an image and ROM type.`);
            else if (imageMissing) unready.push(`Slot ${i} requires an image.`);
            else if (!s.typeAlias) unready.push(`Slot ${i} requires a ROM type.`);
        });
        const filled = this.slots.length >= 1 && !unready.length;
        const pluginMsg = this.getPluginValidationMessage();
        this.showPluginMessage(pluginMsg);

        // Lines under Build. A reserved pin, standby mode or boot slot problem
        // disables Build. Slots the jumpers can't select leave it enabled.
        const problems = [];
        if (this.reservedUnsupported()) problems.push('Reserved pins require firmware v0.8.0 or later.');
        if (this.standbyUnsupported()) problems.push('Standby mode requires firmware v0.8.0 or later.');
        if (this.bootSlotUnsupported()) problems.push('Boot Slot requires firmware v0.8.2 or later.');
        this.pinClashes.forEach(c => problems.push(`Slot ${c.card} uses reserved pin ${c.pin}.`));
        const warnings = [];
        const first = this.maxSlots();
        if (board && this.slots.length > first) {
            const last = this.slots.length - 1;
            const which = first === last ? `Slot ${first}` : `Slots ${first} to ${last}`;
            warnings.push(`${which} cannot be selected by jumpers${this.withReservedJumpers()}.`);
        }
        warnings.push(...this.pluginsWithoutRelease());
        const lines = problems.concat(warnings);

        const ok = board && version && filled && !this.over && !pluginMsg && !problems.length;
        document.getElementById('slotBuildBtn').disabled = !ok;

        // A built image belongs to the form it was built from; once the form moves
        // on it is stale until rebuilt.
        document.getElementById('slotSaveBtn').disabled = !this.hasCurrentBuild();

        const note = document.getElementById('slotProgNote');
        if (!board || !version) note.textContent = '';
        else if (!filled) note.innerText = unready.join('\n');
        else if (this.over || pluginMsg || lines.length) note.textContent = '';
        else note.textContent = 'Ready to build.';

        const buildWarn = document.getElementById('slotBuildWarn');
        buildWarn.style.display = lines.length ? 'block' : 'none';
        buildWarn.innerText = lines.join('\n');

        const warn = document.getElementById('slotOverWarn');
        warn.style.display = this.over ? 'block' : 'none';
        warn.textContent = this.over
            ? 'These images exceed the flash capacity. Remove a slot, or choose ROM types with smaller image sizes.'
            : '';
        if (this.over && this.boardSizeMayBeL()) {
            warn.append(document.createElement('br'), 'If your One ROM is size L, set Board Size to L.');
        }

        // Where the firmware doesn't support the selected Board Size, the select
        // keeps its value and the image is built for M.
        document.getElementById('slotBoardSizeNote').textContent =
            boardSizeNote(this.wasm, version, this.boardSize());

        // Keep the shared Program button in step with the build state (it gates on
        // hasCurrentBuild for this tab). Without this, a fresh build enables Save
        // but leaves Program stale-disabled until the next tab switch or edit -
        // mirrors CustomImageManager.updateBuildButton.
        updateOneRomControls();
    },

    // ---- Config + build (reuses the shared pipeline) ------------------------

    // The build config: plugin chip_sets first (system then user), then one
    // single-ROM set per slot, in slot order.
    //
    // The config `label` field is what the metadata records in place of the
    // synthetic `file` key (see slotRomConfig), and is what shows on device
    // read-back: the user's Label when given, else the real filename.
    buildConfig() {
        const chipSets = this.getPluginChipSets();
        const plugins = chipSets.length;
        this.slotFileMap = new Map();

        this.slots.forEach((s, i) => {
            const chipSet = this.slotChipSet(s, i);
            const romConfig = chipSet.roms[0];
            if (s.fileBytes) this.slotFileMap.set(romConfig.file, s.fileBytes);

            const label = s.label.trim() || s.filename;
            if (label) romConfig.label = label;

            chipSets.push(chipSet);
        });

        const config = this.configOf(chipSets);
        const boot = this.slots.findIndex(s => s.bootSlot);
        if (boot >= 0) config.boot_slot = plugins + boot;
        return config;
    },

    slotChipSet(s, i) {
        const chipSet = { type: 'single', roms: [this.slotRomConfig(s, i)] };
        if (s.standby) chipSet.firmware_overrides = { fire: { standby: true } };
        return chipSet;
    },

    // Slot i's ROM config. Each slot gets a UNIQUE config `file` key
    // (index-prefixed), so gen never dedupes two slots that happen to share a
    // filename - each slot's bytes are served correctly, even for distinct
    // files with the same name. A slot without a file has the prefix alone. A
    // standby slot without an image doesn't have a `file`.
    slotRomConfig(s, i) {
        const romConfig = buildRomConfig(this.wasm, {
            fileName: `${i}:${s.filename || ''}`,
            chipType: s.typeAlias,
            sizeHandling: s.sizeHandling,
            fileFormat: s.fileFormat,
            loadAddress: s.loadAddr.trim(),
            swapBytes: s.swapBytes,
            csSelectValues: s.csValues
        });
        if ((s.standby || this.isRam(s)) && !s.fileBytes) delete romConfig.file;
        return romConfig;
    },

    isRam(s) {
        return !!s.typeAlias && this.wasm.chip_type_info(s.typeAlias).chip_function === 'Ram';
    },

    // A config of chipSets, with the reserved pins where any is ticked.
    configOf(chipSets) {
        const config = {
            version: 1,
            description: `ROM Slot Builder: ${this.slots.length} slot${this.slots.length === 1 ? '' : 's'}`,
            rom_sets: chipSets
        };
        const reserved = this.reservedPins();
        if (reserved.length) config.reserved_pins = reserved;
        return config;
    },

    // The firmware properties gen builds for.
    buildProperties() {
        const versionParts = this.version().split('.');
        return {
            version: {
                major: parseInt(versionParts[0]),
                minor: parseInt(versionParts[1]),
                patch: parseInt(versionParts[2]),
                build: 0
            },
            board: this.selectedBoard,
            mcu_variant: this.selectedMcu,
            board_size: this.imageBoardSize(),
            serve_alg: 'default',
            boot_logging: true
        };
    },

    // ROM slots whose layout uses a reserved pin, as { card, pin }, card being
    // the slot's index in this.slots. gen checks a config of the ROM slots
    // alone, so plugins don't shift the slot numbers. It works before any file
    // is loaded. A slot without a ROM type is left out. Where gen can't check
    // the config the result is empty, and Build fails with gen's error.
    slotsUsingReservedPins() {
        const version = this.version();
        if (!this.selectedBoard || !version || !this.reservedPins().length || this.reservedUnsupported()) return [];

        const cards = [];
        const chipSets = [];
        this.slots.forEach((s, i) => {
            if (!s.typeAlias) return;
            cards.push(i);
            chipSets.push(this.slotChipSet(s, i));
        });

        const family = this.wasm.board_info(this.selectedBoard).mcu_family;
        let builder = null;
        try {
            builder = this.wasm.gen_builder_from_json(version, family, JSON.stringify(this.configOf(chipSets)));
            return this.wasm.gen_slots_using_reserved_pins(builder, this.buildProperties())
                .map(u => ({ card: cards[u.slot], pin: u.pin }));
        } catch {
            return [];
        } finally {
            if (builder) builder.free();
        }
    },

    async buildFirmware() {
        const buildBtn = document.getElementById('slotBuildBtn');

        // Validate every record file's load address up front, so a malformed
        // value gives a clear message here rather than a raw decode error from gen.
        for (let i = 0; i < this.slots.length; i++) {
            const s = this.slots[i];
            if (s.fileFormat !== 'binary') {
                const err = loadAddressError(s.loadAddr);
                if (err) { alert(`Slot ${i}: ${err}`); return; }
            }
        }

        buildBtn.disabled = true;
        buildBtn.textContent = 'Building...';

        try {
            buildBtn.textContent = 'Fetching plugins...';
            await this.prefetchPlugins();

            const config = this.buildConfig();
            const configJson = JSON.stringify(config);
            console.log('ROM Slot Builder config JSON:', configJson);

            const version = this.version();
            const family = this.wasm.board_info(this.selectedBoard).mcu_family;

            buildBtn.textContent = 'Downloading base firmware...';
            const baseFirmware = await downloadBaseFirmware(version, this.selectedBoard, this.selectedMcu);

            buildBtn.textContent = 'Building config...';
            const builder = this.wasm.gen_builder_from_json(version, family, configJson);

            // One spec per unique file: slots (by their index-prefixed key) served
            // from slotFileMap, plugins (by URL) from the pre-fetched bytes.
            const fileSpecs = this.wasm.gen_file_specs(builder);
            for (const spec of fileSpecs) {
                if (this.slotFileMap.has(spec.source)) {
                    this.wasm.gen_add_file(builder, spec.id, Array.from(this.slotFileMap.get(spec.source)));
                } else {
                    const bytes = this.pluginBytes.get(spec.source);
                    if (!bytes) throw new Error(`Plugin not pre-fetched: ${spec.source}`);
                    this.wasm.gen_add_file(builder, spec.id, Array.from(bytes));
                }
            }

            buildBtn.textContent = 'Building metadata...';
            const images = this.wasm.gen_build(builder, this.buildProperties());
            const metadata = new Uint8Array(images.metadata);
            const romImages = new Uint8Array(images.firmware_images);

            buildBtn.textContent = 'Combining...';
            this.builtFirmware = await this.wasm.gen_assemble(this.buildProperties(), baseFirmware, metadata, romImages);
            this.builtFrom = this.configSignature();

            console.log('Complete firmware:', this.builtFirmware.length, 'bytes');

            document.getElementById('slotSaveBtn').disabled = false;
            // Light up the shared Program button immediately (it gates on
            // hasCurrentBuild for this tab). Without this it stays stale-disabled
            // until the 2s reset timer fires updateBuildButton - mirrors
            // CustomImageManager, which refreshes it right after the build.
            updateOneRomControls();

            buildBtn.textContent = 'Build Complete!';
            setTimeout(() => {
                try {
                    buildBtn.textContent = 'Build Firmware';
                    this.updateBuildButton();
                } catch (error) {
                    console.error('Error in build button reset:', error);
                }
            }, 2000);
        } catch (error) {
            console.error('ROM Slot Builder build error:', error);
            alert('Failed to build firmware: ' + error);
            buildBtn.textContent = 'Build Firmware';
            this.updateBuildButton();
        }
    },

    async saveFirmware() {
        if (!this.hasCurrentBuild()) return;

        const pcbSelect = document.getElementById('slotPcbSelect');
        const pcbName = pcbSelect.options[pcbSelect.selectedIndex].text
            .toLowerCase()
            .replace(/\s+/g, '-');
        const version = this.version();
        const filename = `onerom-${pcbName}-v${version}-slots.bin`;

        if (window.showSaveFilePicker) {
            try {
                const handle = await window.showSaveFilePicker({
                    suggestedName: filename,
                    types: [{
                        description: 'Binary Files',
                        accept: { 'application/octet-stream': ['.bin'] }
                    }]
                });
                const writable = await handle.createWritable();
                await writable.write(this.builtFirmware);
                await writable.close();
            } catch (error) {
                if (error.name !== 'AbortError') {
                    console.error('Save error:', error);
                    alert('Failed to save file: ' + error.message);
                }
            }
        } else {
            const blob = new Blob([this.builtFirmware], { type: 'application/octet-stream' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
        }
    },

    // A snapshot of every input the built firmware derives from. Reads state
    // directly (not via buildConfig, which assumes a complete form). Plugins are
    // keyed by URL, the thing the build actually embeds.
    configSignature() {
        return JSON.stringify({
            board: this.selectedBoard,
            version: this.version(),
            // The size built for, as in CustomImageManager.configSignature.
            boardSize: this.imageBoardSize(),
            reservedPins: this.reservedPins(),
            systemPlugin: this.selectedSystemPlugin ? this.selectedSystemPlugin.url : '',
            userPlugin: this.selectedUserPlugin ? this.selectedUserPlugin.url : '',
            slots: this.slots.map(s => ({
                filename: s.filename,
                gen: s.fileGen,
                type: s.typeAlias,
                sizeHandling: s.sizeHandling,
                fileFormat: s.fileFormat,
                loadAddr: s.loadAddr.trim(),
                swapBytes: s.swapBytes,
                cs: s.csValues,
                label: s.label,
                standby: s.standby,
                bootSlot: s.bootSlot
            }))
        });
    },

    hasCurrentBuild() {
        if (!this.builtFirmware) return false;
        return this.builtFrom === this.configSignature();
    },

    // Drop the built image and re-disable Save/Program. Used when the user
    // cancels the pre-programming board check, so a rejected image is not left
    // one click from being flashed (mirrors CustomImageManager.discardBuild).
    discardBuild() {
        this.builtFirmware = null;
        this.builtFrom = null;
        document.getElementById('slotSaveBtn').disabled = true;
        updateOneRomControls();
    },

    // ---- Load from a device or an image file ---------------------------------

    async loadFromDevice() {
        const btn = document.getElementById('slotLoadDeviceBtn');
        const original = btn.textContent;
        btn.textContent = 'Reading...';
        let connected = false;
        try {
            await connectDevice();
            connected = true;
            connectCount++;
            if (dfu.isUnreachable()) {
                await displayUnreachable();
                return;
            }
            if (dfu.getDeviceType() !== 'Fire') {
                alert('The connected device is a One ROM Ice. This tab is Fire-only.');
                return;
            }
            const flash = await dfu.upload(65536);
            const load = await this.wasm.load_device(
                flash,
                (addr, len) => dfu.readMemory(addr, len),
                (row, count, ecc) => dfu.readOtp(row, count, ecc));
            await this.applyLoad(load, true);
        } catch (error) {
            // The user dismissing the device picker is not an error.
            if (error.name === 'NotFoundError') return;
            console.error('ROM Slot Builder load error:', error);
            if (error.firmware_too_new) {
                alert(this.firmwareTooNewText('The One ROM', error.firmware_too_new));
            } else {
                alertStage('Failed to load from One ROM: ', error);
            }
        } finally {
            if (connected) {
                try { await dfu.disconnect(); } catch (e) { /* already released */ }
            }
            btn.textContent = original;
        }
    },

    async loadFromFile(e) {
        const file = e.target.files[0];
        // Clear the input so loading the same file again fires change.
        e.target.value = '';
        if (!file) return;
        try {
            const load = await this.wasm.load_file(new Uint8Array(await file.arrayBuffer()));
            await this.applyLoad(load, false);
        } catch (error) {
            console.error('ROM Slot Builder load error:', error);
            alert(error.firmware_too_new
                ? this.firmwareTooNewText(file.name, error.firmware_too_new)
                : 'Failed to load ' + file.name + ': ' + (error.message || error));
        }
    },

    // Error text for a subject whose firmware is newer than One ROM Web
    // supports.
    firmwareTooNewText(subject, version) {
        return `${subject}'s firmware v${version} is newer than this version of One ROM Web supports.\n` +
            'Update One ROM Web.';
    },

    // Fill the Builder from load, once the user accepts losing what the
    // Builder can't hold. fromDevice is whether the board size is the device's.
    async applyLoad(load, fromDevice) {
        try {
            const loaded = JSON.parse(load.config_json());
            const board = load.board();
            const boardSize = load.board_size();
            const version = load.version();
            const files = load.files();
            const bytesOf = name => load.file(name);
            const problems = load.problems();

            // A config can contain a ROM type in any case, for example "27c400".
            const romTypes = compatibleRomTypesForBoard(this.wasm, board, []);
            loaded.chip_sets.forEach(set => set.chips.forEach(chip => {
                chip.type = romTypes.find(t => t.toLowerCase() === chip.type.toLowerCase()) || chip.type;
            }));

            const state = this.stateFrom(loaded, files, bytesOf, problems);
            const unsupported = await this.unsupportedSettings(loaded, state, board, version, problems);
            if (unsupported.length && !confirm(
                `This firmware has settings One ROM Web doesn't support:\n\n` +
                unsupported.map(entry => `* ${entry}`).join('\n') +
                `\n\nThese settings will be discarded.\n\nContinue?`)) {
                return;
            }

            this.versionIntent = version;
            this.boardSizeIntent = boardSize || 'M';
            this.boardSizeFromDevice = fromDevice && !!boardSize;
            this.reservedIntent = new Set(loaded.reserved_pins || []);
            this.systemPluginIntent = state.systemPlugin;
            this.userPluginIntent = state.userPlugin;
            this.slots = state.slots;

            document.getElementById('slotPcbSelect').value = board;
            await this.onBoardChange(board);
        } finally {
            load.free();
        }
    },

    // The Builder's plugins and slots for loaded, a config from a One ROM or
    // image file. A banked or multi-chip set, or one whose chip selects couldn't
    // be loaded, becomes an empty slot so later slot numbers don't change.
    // The system plugin is the published USB plugin unless loaded contains a
    // published system plugin.
    stateFrom(loaded, files, bytesOf, problems) {
        const unrecovered = new Set(problems.filter(p => p.kind === 'chip_select').map(p => p.set));
        const state = { systemPlugin: 'usb', userPlugin: '', slots: [] };
        loaded.chip_sets.forEach((set, index) => {
            const chip = set.chips[0];
            if (chip.type === 'system_plugin' || chip.type === 'SystemPlugin') {
                if (chip.plugin) state.systemPlugin = chip.plugin;
                return;
            }
            if (chip.type === 'user_plugin' || chip.type === 'UserPlugin') {
                state.userPlugin = chip.plugin || '';
                return;
            }
            const slot = this.newSlot();
            slot.bootSlot = loaded.boot_slot === index;
            state.slots.push(slot);
            if (set.type !== 'single' || unrecovered.has(index)) return;

            const file = files.find(f => f.name === chip.file);
            slot.typeAlias = chip.type;
            if (file) {
                slot.filename = file.name;
                slot.fileBytes = new Uint8Array(bytesOf(file.name));
                slot.fileGen = ++this.fileGeneration;
            }
            slot.label = chip.label || '';
            slot.standby = !!(set.firmware_overrides && set.firmware_overrides.fire &&
                set.firmware_overrides.fire.standby === true);
            // A value the Builder can't set, for example ignore, becomes the
            // Builder's default.
            let line = 0;
            slot.csValues = this.wasm.chip_type_info(chip.type).control_lines
                .filter(l => l.cs_type === 'configurable')
                .map(() => {
                    const value = chip[`cs${++line}`];
                    return value === 'active_high' ? value : 'active_low';
                });
        });
        return state;
    },

    // Each setting in loaded that the Builder's config from state doesn't have.
    async unsupportedSettings(loaded, state, board, version, problems) {
        const entries = [];
        const name = key => key.replace(/_/g, ' ');
        const setting = (key, value) => value === true ? name(key) : `${name(key)} ${JSON.stringify(value)}`;

        let versions = [];
        try {
            versions = (await fetchCompatibleVersions(board, 'RP2350')).versions;
        } catch (error) {
            console.error('Error fetching firmware versions:', error);
        }
        if (!versions.includes(version)) entries.push(`firmware version v${version}`);

        const reservable = sbReservablePins(this.wasm.board_info(board));
        const romTypes = compatibleRomTypesForBoard(this.wasm, board, []);
        const built = {
            reserved_pins: (loaded.reserved_pins || []).filter(p => reservable.includes(p)),
            rom_sets: state.slots.map((s, i) => s.typeAlias ? this.slotChipSet(s, i) : null),
            boot_slot: state.slots.some(s => s.bootSlot) ? loaded.boot_slot : undefined
        };

        Object.keys(loaded)
            .filter(key => !['version', 'description', 'chip_sets'].includes(key))
            .filter(key => JSON.stringify(loaded[key]) !== JSON.stringify(built[key]))
            .forEach(key => entries.push(setting(key, loaded[key])));

        let slot = 0;
        loaded.chip_sets.forEach((set, index) => {
            const chip = set.chips[0];
            const plugin = { system_plugin: 'system plugin', SystemPlugin: 'system plugin',
                user_plugin: 'user plugin', UserPlugin: 'user plugin' }[chip.type];
            if (plugin) {
                if (!chip.plugin) entries.push(`${plugin} ${JSON.stringify(chip.label || chip.file)}`);
                return;
            }
            if (chip.type === 'pio_plugin' || chip.type === 'PioPlugin') {
                entries.push(`PIO plugin ${JSON.stringify(chip.label || chip.file)}`);
                return;
            }

            const prefix = `slot ${slot}`;
            const builtSet = built.rom_sets[slot];
            slot++;
            if (set.type !== 'single') {
                entries.push(`${prefix} - a ${set.type === 'banked' ? 'banked set' : 'multi-ROM set'}`);
                return;
            }
            if (problems.some(p => p.set === index && p.kind === 'chip_select')) {
                entries.push(`${prefix} - chip-select settings that aren't recognised`);
                return;
            }
            if (!romTypes.includes(chip.type)) {
                entries.push(`${prefix} - type ${JSON.stringify(chip.type)}`);
                return;
            }
            const builtChip = builtSet.roms[0];
            Object.keys(chip)
                .filter(key => !['file', 'type', 'label', 'size_handling'].includes(key))
                .filter(key => JSON.stringify(chip[key]) !== JSON.stringify(builtChip[key]))
                .forEach(key => entries.push(`${prefix} - ${setting(key, chip[key])}`));
            flattenSettings(set.firmware_overrides || {})
                .filter(([path]) => path.join('.') !== 'fire.standby')
                .forEach(([path, value]) => entries.push(`${prefix} - ${setting(overrideName(path), value)}`));
        });

        problems
            .filter(p => p.kind !== 'chip_select')
            .forEach(p => entries.push(p.text.charAt(0).toLowerCase() + p.text.slice(1)));
        return entries;
    },

    // ---- Plugins (Fire only) -----------------------------------------------
    // Same flow as CustomImageManager, reading this tab's own slot* ids and
    // reusing the shared stateless plugin helpers.

    async loadPluginsInBackground() {
        try {
            await this.initPluginCatalog();
            this.populatePluginDropdowns();
        } catch (error) {
            console.error('Plugin load failed:', error);
        }
    },

    async initPluginCatalog() {
        if (this.pluginCatalogLoaded) return;
        try {
            this.pluginCatalog = await loadPluginCatalog(this.wasm, (url) => this.pluginFetchCallback(url));
            this.pluginCatalogLoaded = true;
        } catch (error) {
            console.error('Failed to load plugin catalogue:', error);
            this.pluginCatalog = null;
        }
    },

    async pluginFetchCallback(url) {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`Failed to fetch ${url} (HTTP ${resp.status})`);
        return new Uint8Array(await resp.arrayBuffer());
    },

    onPluginVersionChange() {
        if (this.pluginCatalogLoaded) this.populatePluginDropdowns();
    },

    populatePluginDropdowns() {
        const fw = this.version();
        const systemSelect = document.getElementById('slotSystemPluginSelect');
        const userSelect = document.getElementById('slotUserPluginSelect');

        this.fillPluginSelect(systemSelect, 'system_plugin', fw);
        this.fillPluginSelect(userSelect, 'user_plugin', fw);

        this.applyPluginIntent(systemSelect, this.systemPluginIntent, 'usb');
        this.applyPluginIntent(userSelect, this.userPluginIntent, '');

        this.resolvePluginSelections();
    },

    fillPluginSelect(select, pluginType, fw) {
        select.innerHTML = '<option value="">None</option>';
        compatiblePluginsForType(this.pluginCatalog, pluginType, fw).forEach(p => {
            const option = document.createElement('option');
            option.value = p.name;
            option.textContent = `${p.display} (v${p.version})`;
            select.appendChild(option);
        });
    },

    applyPluginIntent(select, intent, fallback) {
        if (intent === '') {
            select.value = '';
        } else if (select.querySelector(`option[value="${intent}"]`)) {
            select.value = intent;
        } else if (fallback && select.querySelector(`option[value="${fallback}"]`)) {
            select.value = fallback;
        } else {
            select.value = '';
        }
    },

    // Resolve the selected plugins, then refresh the tally (a plugin adds a
    // segment) and the Build gate.
    resolvePluginSelections() {
        this.selectedSystemPlugin = this.resolveSelectedPlugin('slotSystemPluginSelect');
        this.selectedUserPlugin = this.resolveSelectedPlugin('slotUserPluginSelect');
        this.updateCapacity();
    },

    onSystemPluginChange() {
        this.systemPluginIntent = document.getElementById('slotSystemPluginSelect').value;
        this.selectedSystemPlugin = this.resolveSelectedPlugin('slotSystemPluginSelect');
        this.updateCapacity();
    },

    onUserPluginChange() {
        this.userPluginIntent = document.getElementById('slotUserPluginSelect').value;
        this.selectedUserPlugin = this.resolveSelectedPlugin('slotUserPluginSelect');
        this.updateCapacity();
    },

    resolveSelectedPlugin(selectId) {
        return resolvePluginRelease(
            this.pluginCatalog,
            document.getElementById(selectId).value,
            this.version());
    },

    // A line for each chosen plugin without a release compatible with the
    // selected firmware, which the drop-down then can't show.
    pluginsWithoutRelease() {
        const version = this.version();
        if (!this.pluginCatalogLoaded || !this.pluginCatalog || !version) return [];
        return [this.systemPluginIntent, this.userPluginIntent]
            .filter(name => name && !resolvePluginRelease(this.pluginCatalog, name, version))
            .map(name => {
                const plugin = this.pluginCatalog.plugins().find(p => p.name === name);
                const display = (plugin && plugin.display_name) || name;
                return `${display} doesn't have a release compatible with firmware v${version}.`;
            });
    },

    getPluginValidationMessage() {
        if (this.selectedUserPlugin && !this.selectedSystemPlugin) {
            return 'A user plugin requires a system plugin. Select a system plugin, or set the user plugin to None.';
        }
        return '';
    },

    showPluginMessage(msg) {
        const el = document.getElementById('slotPluginMessage');
        el.textContent = msg;
        el.className = msg ? 'sb-note sb-error' : 'sb-note';
    },

    getPluginChipSets() {
        const sets = [];
        if (this.selectedSystemPlugin) {
            const url = this.selectedSystemPlugin.url;
            sets.push(pluginChipSet(this.wasm, url, this.pluginBytes.get(url), 'system_plugin'));
        }
        if (this.selectedUserPlugin) {
            const url = this.selectedUserPlugin.url;
            sets.push(pluginChipSet(this.wasm, url, this.pluginBytes.get(url), 'user_plugin'));
        }
        return sets;
    },

    async prefetchPlugins() {
        this.pluginBytes = await prefetchPlugins(
            [this.selectedSystemPlugin, this.selectedUserPlugin]);
    }
};

// Helper functions to check if tabs are ready
function isUrlTabReady() {
    const mcuSelect = document.getElementById('mcuSelectUrl');
    const urlInput = document.getElementById('fileLocationBox');
    return mcuSelect.value !== '' && urlInput.value.trim() !== '';
}

function isFileTabReady() {
    const mcuSelect = document.getElementById('mcuSelectFile');
    const fileInput = document.getElementById('fileUploadBox');
    return mcuSelect.value !== '' && fileInput.files && fileInput.files.length > 0;
}

function isPrebuiltTabReady() {
    return PrebuiltManager.selectedArtifact !== null;
}

// Whether the active tab has what Program needs. Run mode is no longer a bar
// to programming: startUpdate stops the device itself, and restarts it
// afterwards if asked.
function programTabReady() {
    const activeTab = document.querySelector('.tab-button.active').getAttribute('data-tab');
    if (activeTab === 'url') {
        return isUrlTabReady();
    } else if (activeTab === 'file') {
        return isFileTabReady();
    } else if (activeTab === 'prebuilt') {
        return isPrebuiltTabReady();
    } else if (activeTab === 'custom') {
        return CustomImageManager.hasCurrentBuild();
    } else if (activeTab === 'builder') {
        return SlotBuilderManager.hasCurrentBuild();
    }
    return false;
}

// Add event listeners for pre-built selectors
document.getElementById('modelSelect')?.addEventListener('change', function() {
    if (this.value) {
        PrebuiltManager.filterByModel(this.value);
    }
    updateOneRomControls();
});

document.getElementById('hwRevSelect')?.addEventListener('change', function() {
    const model = document.getElementById('modelSelect').value;
    if (this.value && model) {
        PrebuiltManager.filterByHwRev(model, this.value);

        // Auto-select MCU if only one option available
        const mcuSelect = document.getElementById('mcuSelectPrebuilt');
        if (mcuSelect.options.length === 2) { // placeholder + one option
            mcuSelect.selectedIndex = 1;
            mcuSelect.dispatchEvent(new Event('change'));
        }
    }
    updateOneRomControls();
});

document.getElementById('mcuSelectPrebuilt')?.addEventListener('change', function() {
    const model = document.getElementById('modelSelect').value;
    const hwRev = document.getElementById('hwRevSelect').value;
    if (this.value && model && hwRev) {
        PrebuiltManager.filterByMcu(model, hwRev, this.value);
    }
    updateOneRomControls();
});

document.getElementById('versionSelect')?.addEventListener('change', function() {
    const model = document.getElementById('modelSelect').value;
    const hwRev = document.getElementById('hwRevSelect').value;
    const mcu = document.getElementById('mcuSelectPrebuilt').value;
    if (this.value && model && hwRev && mcu) {
        PrebuiltManager.filterByVersion(model, hwRev, mcu, this.value);
    }
    updateOneRomControls();
});

document.getElementById('romConfigSelect')?.addEventListener('change', function() {
    if (this.value) {
        PrebuiltManager.selectRomConfig(this.value);
    }
    updateOneRomControls();
});

// Move the Programming Options block into the given tab.
//
// The block applies to every tab, but has to appear inside whichever one is
// showing to read sensibly. Rather than duplicating it per tab - four controls
// to keep in step, and four ids to choose between when programming - the single
// element is moved into that tab's anchor. Its state therefore cannot drift
// between tabs, because there is only one of it.
function showProgrammingOptionsInTab(targetTab) {
    const options = document.getElementById('programmingOptions');
    const anchor = document.querySelector(
        `.programming-options-anchor[data-tab="${targetTab}"]`);
    if (anchor && options) {
        anchor.appendChild(options);
    }
}

// Handle tab switching
tabButtons.forEach(button => {
    button.addEventListener('click', function() {
        const targetTab = this.getAttribute('data-tab');
        
        // Update button states
        tabButtons.forEach(btn => btn.classList.remove('active'));
        this.classList.add('active');

        showProgrammingOptionsInTab(targetTab);
        
        // Show/hide appropriate input
        tabInputs.forEach(input => {
            if (input.getAttribute('data-tab') === targetTab) {
                input.style.display = 'block';
            } else {
                input.style.display = 'none';
            }
        });
        
        // Every programming tab - including the ROM Slot Builder - shares the one
        // Program button and progress bar (plus Stop/Run). Keep them shown.
        document.querySelector('.firmware-section .buttons-and-bar').style.display = 'flex';

        // Update program button for the new active tab
        updateOneRomControls();

        // Initialize prebuilt manager if pre-built tab is active on load
        if (targetTab === 'prebuilt' && PrebuiltManager.manifests.length === 0) {
            PrebuiltManager.init();
        } else if (targetTab === 'prebuilt') {
            applyDetectedDeviceToPrebuilt();
        }

        // Initialize custom image manager on first view
        if (targetTab === 'custom' && !CustomImageManager.wasmInitialized) {
            CustomImageManager.init();
        } else if (targetTab === 'custom') {
            applyDetectedDeviceToCustom();
        }

        // Initialize the ROM Slot Builder on first view; on later views reconcile
        // the board/version with the connected device. The slot list is user
        // intent and is never touched by the re-apply (see applyDetectedDeviceToSlots).
        if (targetTab === 'builder' && !SlotBuilderManager.wasmInitialized) {
            SlotBuilderManager.init();
        } else if (targetTab === 'builder') {
            applyDetectedDeviceToSlots();
        }
    });
});

// Initialize correct tab on page load
(function() {
    const activeButton = document.querySelector('.tab-button.active');
    if (activeButton) {
        const activeTab = activeButton.getAttribute('data-tab');

        showProgrammingOptionsInTab(activeTab);

        // Show only the active tab's content
        tabInputs.forEach(input => {
            if (input.getAttribute('data-tab') === activeTab) {
                input.style.display = 'block';
            } else {
                input.style.display = 'none';
            }
        });
        
        // Initialize the manager for whichever tab is active on load, so a
        // device connected before any tab switch still auto-fills.
        if (activeTab === 'prebuilt') {
            PrebuiltManager.init();
        } else if (activeTab === 'custom') {
            CustomImageManager.init();
        } else if (activeTab === 'builder') {
            SlotBuilderManager.init();
        }
    }

})();

document.getElementById('fileUploadBox').addEventListener('change', function() {
    const fileNameSpan = document.getElementById('fileName');
    if (this.files.length > 0) {
        fileNameSpan.textContent = this.files[0].name;
        fileNameSpan.style.color = 'var(--one-rom-gold)';
    } else {
        fileNameSpan.textContent = 'No file selected';
        fileNameSpan.style.color = 'var(--text-secondary)';
    }
    updateOneRomControls();
});

// URL tab event listeners
document.getElementById('mcuSelectUrl').addEventListener('change', updateOneRomControls);
document.getElementById('fileLocationBox').addEventListener('input', updateOneRomControls);

// File tab event listeners
document.getElementById('mcuSelectFile').addEventListener('change', updateOneRomControls);

function applyDetectedDeviceToPrebuilt() {
    if (PrebuiltManager.manifests.length === 0) return;

    const device = detectedDevice ?? { model: 'fire', hw_rev: 'fire-28-a', mcu: 'RP2350' };

    const modelSelect = document.getElementById('modelSelect');
    modelSelect.value = device.model;
    PrebuiltManager.filterByModel(device.model);

    if (!device.hw_rev) return;

    const hwRevSelect = document.getElementById('hwRevSelect');
    if (!hwRevSelect.querySelector(`option[value="${device.hw_rev}"]`)) return;
    hwRevSelect.value = device.hw_rev;
    PrebuiltManager.filterByHwRev(device.model, device.hw_rev);

    const mcuLower = device.mcu.toLowerCase();
    const mcuSelect = document.getElementById('mcuSelectPrebuilt');
    if (!mcuSelect.querySelector(`option[value="${mcuLower}"]`)) return;
    mcuSelect.value = mcuLower;
    PrebuiltManager.filterByMcu(device.model, device.hw_rev, mcuLower);

    // Select latest version (manifests loaded latest-first, so first option after placeholder)
    const versionSelect = document.getElementById('versionSelect');
    if (versionSelect.options.length > 1) {
        versionSelect.selectedIndex = 1;
        const version = versionSelect.value;
        PrebuiltManager.filterByVersion(device.model, device.hw_rev, mcuLower, version);
    }

    updateOneRomControls();
}

async function applyDetectedDeviceToCustom() {
    if (!CustomImageManager.wasmInitialized) return;

    // Before onPcbChange below, which shows the size where the board offers it.
    CustomImageManager.applyDeviceBoardSize(detectedDevice);

    const device = detectedDevice ?? {
        model: 'Fire',
        hw_rev: 'fire-28-a',
        mcu: 'RP2350'
    };

    const previousRomType = document.getElementById('customRomTypeSelect').value;

    const modelSelect = document.getElementById('customModelSelect');

    const modelValue = device.model === 'fire' ? 'Fire' : device.model === 'ice' ? 'Ice' : device.model;
    modelSelect.value = modelValue;
    await CustomImageManager.onModelChange(modelValue);

    if (!device.hw_rev) return;

    const pcbSelect = document.getElementById('customPcbSelect');
    if (!pcbSelect.querySelector(`option[value="${device.hw_rev}"]`)) return;
    pcbSelect.value = device.hw_rev;
    await CustomImageManager.onPcbChange(device.hw_rev);

    const mcuSelect = document.getElementById('customMcuSelect');
    if (!mcuSelect.querySelector(`option[value="${device.mcu}"]`)) return;
    mcuSelect.value = device.mcu;
    await CustomImageManager.onMcuChange(device.mcu);
    // onMcuChange already auto-selects latest version

    const romTypeSelect = document.getElementById('customRomTypeSelect');
    if (previousRomType && romTypeSelect.querySelector(`option[value="${previousRomType}"]`)) {
        romTypeSelect.value = previousRomType;
        CustomImageManager.onRomTypeChange(previousRomType);
    }
}

// Reconcile the ROM Slot Builder's board and firmware version with the connected
// device. Unlike the Custom tab, the slot list is user INTENT and is NEVER
// touched here (see the architectural notes at the top of this file, and the
// versionIntent/slots handling in SlotBuilderManager): only the board picker and,
// through it, the version picker reconcile with the device, and the Board Size
// once per Connect or Detect.
//
// The builder is Fire-only (its version floor is the v2 schema, which Ice never
// reaches). So an Ice - or any board not in the Fire-only picker - reconciles
// nothing: the current board and slots are kept, and a short note points the user
// elsewhere. onBoardChange is only called when the target board actually differs
// from the current one, so a post-flash re-read of the same board triggers no
// redundant version refetch and no slot churn. Board selection drives the version
// to the latest compatible via loadVersions (honouring versionIntent), which is
// what turns an older-firmware device into an offered upgrade rather than an error.
async function applyDetectedDeviceToSlots() {
    if (!SlotBuilderManager.wasmInitialized) return;

    const pcbSelect = document.getElementById('slotPcbSelect');
    const note = document.getElementById('slotDeviceNote');
    note.className = 'sb-note';
    note.textContent = '';

    const device = detectedDevice;
    const hwRev = device && device.hw_rev;
    const onOffer = hwRev && pcbSelect.querySelector(`option[value="${hwRev}"]`);

    // Ice (Fire-only tab): flag it and leave the One ROM type on its current
    // selection - "Select..." on a fresh load. Slots are user intent, untouched.
    if (device && device.model === 'ice') {
        note.className = 'sb-note sb-error';
        note.textContent = 'The connected device is a One ROM Ice. This tab is ' +
            'Fire-only - use the Custom ROM Image tab or the One ROM CLI for Ice.';
        return;
    }

    // A Fire whose board this tab offers: apply it, reconciling board, version
    // and Board Size only (never the slots). Anything else - no device, or an
    // unrecognised board - leaves the current selection untouched, so the tab
    // opens on "Select..." until the user picks a board or hits Detect.
    if (onOffer) {
        const sizeTaken = SlotBuilderManager.applyDeviceBoardSize(device);
        if (hwRev !== SlotBuilderManager.selectedBoard) {
            pcbSelect.value = hwRev;
            await SlotBuilderManager.onBoardChange(hwRev);
        } else if (sizeTaken) {
            SlotBuilderManager.populateBoardSize();
            SlotBuilderManager.updateCapacity();
        }
    }
}

// Read the board's current firmware from flash and parse it.
//
// Deliberately free of page side effects: it touches neither the DOM nor
// detectedDevice, and so does not repopulate the programming tabs. That makes
// it safe to call mid-Program, where a repopulate would discard the user's
// selections (see the architectural notes at the top of this file). Callers
// that want to display the result do so themselves.
//
// Phase changes ('Reading', 'Re-reading') are reported through onPhase so each
// caller can route them to its own control. Upload progress is not handled
// here: it goes to window.dfuProgressHandler, which the caller owns.
//
// Returns { summary, firmwareData }:
//   - summary        the parsed DeviceSummary, or null if the flash contents
//                    could not be parsed at all
//   - firmwareData   the raw flash read, always present
//
// Throws ONLY if the flash could not be read (USB/transport failure). Flash
// that reads fine but cannot be interpreted is reported as a null summary, so
// callers can tell "I could not talk to the board" apart from "the board is
// not running firmware I understand" - a distinction they act on differently.
async function readAndParseDevice({ onPhase = () => {} } = {}) {
    onPhase('Reading');

    // The parse needs the WASM. A connection over WiFi without a password
    // can be up before it has loaded. One that failed to load leaves the
    // firmware unrecognised, as before.
    await wasmReady.catch(() => null);

    // Read the first 64KB of flash. Metadata - and therefore the plugin/ROM
    // list - lives within this range for both firmware generations.
    let firmwareData = await dfu.upload(65536);

    // RAM read callback handed to parse_firmware. The parser calls it to
    // follow runtime pointers into RAM, which is what lets us report the
    // active ROM. Only a running Fire has live runtime info, so for anything
    // else (a stopped Fire in the bootloader, or an Ice device, which is
    // never running) we reject immediately, rather than reading and
    // misinterpreting stale RAM.
    //
    // Rejecting is not an error: both parsers log the failed read and carry on
    // with no runtime, so the device simply shows as stopped with nothing
    // marked active. It does not make the parse corrupt.
    const canReadRam = dfu.getDeviceType() === 'Fire' && dfu.isRunMode();
    const readCb = canReadRam
        ? (addr, len) => dfu.readMemory(addr, len)
        : () => Promise.reject(new Error('RAM unavailable: device not running'));

    // OTP read callback handed to parse_firmware, which calls it to read a
    // Fire's board size from OTP, running or stopped. An Ice doesn't have OTP.
    const otpCb = dfu.getDeviceType() === 'Fire'
        ? (row, count, ecc) => dfu.readOtp(row, count, ecc)
        : undefined;

    // Parse the flash image. RAM and OTP are fetched on demand through readCb
    // and otpCb. A parse error means unrecognisable contents, not a failure to
    // read, so it is contained here rather than thrown.
    const tryParse = async (data) => {
        try {
            return await parse_firmware(data, readCb, otpCb);
        } catch (error) {
            console.warn('Firmware parse failed:', error);
            return null;
        }
    };

    let summary = await tryParse(firmwareData);
    if (summary === null) return { summary: null, firmwareData };

    // Pre-v0.5.0 firmware read from a partial dump parses with errors. The
    // WASM reports the full chip size to re-read; do so and re-parse. An upload
    // failure here is still a read failure and propagates.
    if (summary.full_reread_size) {
        onPhase('Re-reading');
        console.log('Pre-v0.5.0 firmware: re-reading full chip for complete info');
        firmwareData = await dfu.upload(summary.full_reread_size);
        summary = await tryParse(firmwareData);
    }

    return { summary, firmwareData };
}

// Show the Board Size row with the size a Fire One ROM records - M, L, other or
// unknown - or hide it for a device without one.
function displayBoardSize(size) {
    document.getElementById('deviceBoardSize').textContent = size || '';
    document.getElementById('deviceBoardSizeRow').classList.toggle('hidden', !size);
}

// Render the device summary for a board whose firmware we cannot interpret:
// everything but the status line, the board size and a commissioned board type
// is unknown, and the details pane is hidden because there is nothing to put in
// it. A Fire records its board size and commissioned board type in OTP, so a
// board without readable firmware can still show them. summary is the parse,
// or null where there isn't one.
function displayUninterpretableFirmware(status, summary = null) {
    document.getElementById('deviceStatus').textContent = status;
    document.getElementById('deviceVersion').textContent = 'Unknown';
    document.getElementById('deviceMcu').textContent = 'Unknown';
    document.getElementById('deviceConfig').textContent = 'N/A';
    document.getElementById('devicePcbRevision').textContent =
        summary?.commissioned_board || 'Unknown';
    displayBoardSize(summary?.recorded_board_size);
    document.getElementById('deviceReservedPinsRow').classList.add('hidden');
    document.getElementById('devicePluginsRow').classList.add('hidden');
    document.getElementById('deviceSummary').classList.remove('hidden');
    document.getElementById('deviceDetailsContent').textContent = '';
    document.getElementById('deviceDetails').classList.add('hidden');
}

// Store a device read for pre-population of the programming tabs, and apply
// it to them. canRun comes straight from the WASM (has the USB system plugin)
// rather than being re-derived here.
//
// Not gated on a clean parse: errors are recorded per section, so a device
// whose ROM sets failed to parse can still have reported its board and MCU
// perfectly well. Refusing to pre-populate on any error left such a device's
// tabs on their defaults - pointing the user at the wrong board. Each field is
// used only when it is present, which is the same test.
//
// A commissioned board's type in OTP stands in for the board its firmware
// records, blank flash included. Only a Fire has OTP, so a commissioned board
// is a Fire and an RP2350 whatever the flash contains.
function setDetectedDevice(summary) {
    const commissioned = summary.commissioned_board;
    detectedDevice = {
        model: commissioned ? 'fire' : (summary.model || '').toLowerCase() || null,
        hw_rev: commissioned || summary.hw_rev || null,
        mcu: commissioned ? 'RP2350' : summary.mcu || null,
        canRun: summary.can_run,
        // The size to build for, and the Connect or Detect that read it.
        boardSize: summary.board_size || null,
        connectCount,
    };
    applyDetectedDeviceToPrebuilt();
    applyDetectedDeviceToCustom();
    applyDetectedDeviceToSlots();
}

async function readAndDisplayDeviceInfo() {
    showConnection();

    // Save the original progress handler
    const originalProgressHandler = window.dfuProgressHandler;

    // Temporarily replace it to use the connect progress bar
    window.dfuProgressHandler = function(value) {
        connectProgressBar.value = value;
    };

    try {
        const { summary, firmwareData } = await readAndParseDevice({
            onPhase: (phase) => { connectBtn.textContent = phase; }
        });

        // Flash read, but the contents could not be parsed at all.
        if (summary === null) {
            displayUninterpretableFirmware('✘ - Unrecognized firmware');
            updateDeviceButtons();
            return;
        }

        // No version means this is not recognisable One ROM firmware. Tell a
        // blank (all-0xFF) chip apart from unrecognised contents. A Lab whose
        // contents could not be read is still shown as a Lab.
        const lab = summary.firmware === 'lab';
        if (!summary.version && !lab) {
            const allFF = firmwareData.every(byte => byte === 0xFF);
            displayUninterpretableFirmware(allFF
                ? '✘ - No firmware (blank/erased chip)'
                : '✘ - Unrecognized firmware', summary);
            // A commissioned board's type is still in OTP, so the tabs
            // pre-populate from it.
            if (summary.commissioned_board) {
                setDetectedDevice(summary);
            }
            updateDeviceButtons();
            return;
        }

        // Status: firmware for a board type other than the one commissioned in
        // OTP overrides everything, then a corrupt parse. The run state comes
        // from the USB interface or Airfrog's TARGET (authoritative), not the parse.
        const firmwareName = lab ? 'One ROM Lab firmware' : 'One ROM firmware';
        const runState = dfu.isRunMode() ? 'Running' : 'Stopped';
        const typeMismatch = summary.commissioned_board && summary.hw_rev &&
            summary.commissioned_board !== summary.hw_rev;
        document.getElementById('deviceStatus').textContent = typeMismatch
            ? `✘ - Board type mismatch: firmware type ${summary.hw_rev}, commissioned type ${summary.commissioned_board} (${runState})`
            : summary.corrupt
            ? `⚠ - ${firmwareName} corrupt`
            : `✔ - ${firmwareName} good (${runState})`;

        document.getElementById('deviceVersion').textContent = summary.version || 'Unknown';
        document.getElementById('deviceMcu').textContent = summary.mcu || 'Unknown';
        // A commissioned board's type is in OTP, in place of the firmware's.
        document.getElementById('devicePcbRevision').textContent =
            summary.commissioned_board || summary.hw_rev || 'Unknown';
        displayBoardSize(summary.recorded_board_size);

        // Reserved pins get their own line, shown only when any is reserved.
        const reserved = summary.reserved_pins || [];
        document.getElementById('deviceReservedPins').textContent = reserved.join(', ');
        document.getElementById('deviceReservedPinsRow').classList.toggle('hidden', reserved.length === 0);

        // Plugins get their own line, shown only when present. The active entry
        // (running devices only) is marked. The labels are the raw image
        // sources at first; upgradePluginLabels then replaces them with friendly
        // names (manifest display name for official plugins, file stem for
        // local ones) as those resolve - best-effort, non-blocking.
        const pluginsRow = document.getElementById('devicePluginsRow');
        const pluginsEl = document.getElementById('devicePlugins');
        if (summary.plugins.length > 0) {
            pluginsEl.textContent = summary.plugins.map(formatRomEntry).join(', ');
            pluginsRow.classList.remove('hidden');
            // Fire-and-forget: enhance the labels in the background. A slow or
            // failed manifest fetch simply leaves the raw label in place.
            upgradePluginLabels(summary.plugins, pluginsEl);
        } else {
            pluginsRow.classList.add('hidden');
        }

        // ROMs line, truncated to the first three.
        const romLabels = summary.roms.map(formatRomEntry);
        if (lab) {
            // Lab doesn't serve ROMs.
            document.getElementById('deviceConfig').textContent = 'N/A';
        } else if (romLabels.length === 0) {
            document.getElementById('deviceConfig').textContent = 'No ROMs';
        } else if (romLabels.length <= 3) {
            document.getElementById('deviceConfig').textContent = romLabels.join(', ');
        } else {
            document.getElementById('deviceConfig').textContent =
                `${romLabels.slice(0, 3).join(', ')} (+${romLabels.length - 3} more)`;
        }

        setDetectedDevice(summary);

        // Show summary and details.
        document.getElementById('deviceSummary').classList.remove('hidden');
        document.getElementById('deviceDetails').classList.remove('hidden');

        // Details pane: the full parse, pretty-printed. Its shape differs by
        // format (Original vs Schema) - render whatever the dump contains.
        try {
            document.getElementById('deviceDetailsContent').textContent =
                JSON.stringify(JSON.parse(summary.dump), null, 2);
        } catch {
            document.getElementById('deviceDetailsContent').textContent = summary.dump;
        }

        updateDeviceButtons();
    } finally {
        // Always restore the original handler
        window.dfuProgressHandler = originalProgressHandler;
        connectProgressBar.value = 0;
    }
}

// Format a DeviceSummary ROM/plugin entry for display, appending "(selected)"
// to the slot One ROM records as served (running devices only). The record can
// be out of date where the ROM in use was changed while One ROM runs.
function formatRomEntry(entry) {
    return entry.active ? `${entry.label} (selected)` : entry.label;
}

// Fetch callback handed to resolve_plugin_label: (url) => Uint8Array. Mirrors
// the plugin-catalogue fetch; invoked by the WASM only for official plugins, to
// retrieve their release manifest. Local plugins never trigger a fetch.
async function pluginManifestFetch(url) {
    const resp = await fetch(url);
    if (!resp.ok) {
        throw new Error(`Failed to fetch ${url} (HTTP ${resp.status})`);
    }
    return new Uint8Array(await resp.arrayBuffer());
}

// Replace each plugin's raw image-source label with a friendly name resolved by
// the WASM `resolve_plugin_label`, then re-render the plugins line. Best-effort:
// a plugin that fails to resolve (or an unreachable manifest) keeps its raw
// label, and the "(selected)" marker is preserved throughout. Plugins are passed
// by their index in the list, which is their slot order (0 = system, 1 = user).
async function upgradePluginLabels(plugins, element) {
    if (!resolve_plugin_label) return; // WASM not initialised

    const labels = await Promise.all(
        plugins.map(async (entry, index) => {
            try {
                const info = await resolve_plugin_label(index, entry.label, pluginManifestFetch);
                const label = info?.label ?? entry.label;
                return entry.active ? `${label} (selected)` : label;
            } catch {
                // Keep the raw label on any failure.
                return formatRomEntry(entry);
            }
        })
    );

    element.textContent = labels.join(', ');
}

stopButtons.forEach(btn => btn.addEventListener('click', () => useOneRomClaimed(stopDevice)));
runButtons.forEach(btn => btn.addEventListener('click', () => useOneRomClaimed(runDevice)));
document.getElementById('connectBtn').addEventListener('click', () => useOneRomClaimed(async () => {
    const connectBtn = document.getElementById('connectBtn');
    const originalText = connectBtn.textContent;

    try {
        connectBtn.textContent = 'Connecting';
        
        await connectAndRead();
        
        connectBtn.textContent = 'Reconnect';
        
        await dfu.disconnect();
        
    } catch (error) {
        console.error('Error:', error);
        
        if (error.name === 'NotFoundError') {
            connectBtn.textContent = originalText;
            return;
        }
        
        alertStage('Failed to connect to One ROM: ', error);
        connectBtn.textContent = originalText;
        
        try {
            await dfu.disconnect();
        } catch (e) {
            // Ignore disconnect errors
        }
    }
}));

// The controls that use One ROM, greyed out while one of them does
addOneRomControl([document.getElementById('connectBtn')]);
addOneRomControl([connectProgramButton], programTabReady);
addOneRomControl(stopButtons);
addOneRomControl(runButtons);
addOneRomControl([document.getElementById('slotDetectBtn')]);
addOneRomControl([document.getElementById('slotLoadDeviceBtn')]);
addOneRomControl(connectOverInputs);

// Updates the button text. "Connecting", "Erasing", etc.
window.dfuStatusHandler = function(status) {
    connectProgramButton.innerHTML = status;
}

// Updates the progress bar value. 0 - 100%
window.dfuProgressHandler = function(value) {
    progressBar.value = value;
}

// This function is called on a disconnect event
window.dfuDisconnectHandler = function() {

    // Reset the button back to 'connect'
    connectProgramButton.innerHTML = "Program";

    // Enable the button again
    updateOneRomControls();

    // Reset the progress bar
    progressBar.value = 0;
}