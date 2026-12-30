// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Before changing connect(), reboot() or rebootAndReconnect(), read note 7 in
// the architectural notes at the top of programmer.js: device identity here is
// subtler than it looks, and getting it wrong puts a device picker in front of
// the user on every Stop and Run.

// Every VID/PID a One ROM can present as.
//
// The Fire PID encodes the run state - f540 stopped, f542 running - so it
// changes whenever the device reboots. Anything that looks the device up by the
// PID it was last seen with therefore cannot find it after a reboot, which is
// why reconnection matches against this list rather than the last-seen PID.
const ONEROM_USB_DEVICES = [
    { vendorId: 0x0483, productId: 0xdf11 },  // STM32 DFU (Ice)
    { vendorId: 0x2e8a, productId: 0x000f },  // RP2350 Picoboot (Fire)
    { vendorId: 0x1209, productId: 0xf540 },  // One ROM Fire Bootloader
    { vendorId: 0x1209, productId: 0xf542 }   // One ROM Fire
];

// How long to wait for a device to re-enumerate after a reboot before giving
// up. Re-enumeration takes well under a second, so this is already generous.
//
// It must stay well inside Chrome's transient user activation window (~5s from
// the click), because the wait cannot distinguish "not back yet" from "this
// origin has never been granted that PID, so getDevices() will never return it".
// The second case can only be resolved by a picker, and a picker needs the
// activation the wait is spending. Waiting longer cannot help either case: the
// device is back in under a second or the grant does not exist.
const REBOOT_REENUMERATE_TIMEOUT_MS = 2500;

// Bytes each Fire FLASH_WRITE command writes. Writing a step in chunks lets the
// progress bar follow the write and the console log show where a write stopped.
const WRITE_CHUNK_BYTES = 64 * 1024;

// Fire over WiFi, through an Airfrog connected to it. Airfrog reaches One ROM's
// firmware over ORICP (PICOBOOT_ORICP) while it runs, and the RP2350's boot
// ROM over SWD (PICOBOOT_RP2350_SWD) while it is stopped. TARGET, the message
// in which Airfrog reports what it found, takes the place of the USB PID as
// the run state. web/index.html loads Airfrog's modules as
// window.AirfrogModules.

// Device Status's text, and the failure of a control, when One ROM isn't
// responding through Airfrog.
const ONEROM_NOT_RESPONDING = 'One ROM not responding. Press Stop to restart it in its bootloader.';

// Error when One ROM is running but doesn't support Airfrog.
const ONEROM_NOT_MANAGEABLE = 'This One ROM cannot be managed via Airfrog. For Airfrog support One ROM must be configured with SEL_A and SEL_B reserved.';

// How long to wait for Airfrog to identify One ROM, after connecting or a
// reboot. The onerom CLI waits as long.
const AIRFROG_TARGET_WAIT_MS = 5000;

// The wait for Airfrog's response to a claim.
const AIRFROG_CLAIM_TIMEOUT_MS = 5000;

// The PICOBOOT timeout for each command over WiFi, as the onerom CLI's for
// erases.
const AIRFROG_ENDPOINT_TIMEOUT_MS = 20000;

// One ROM's reset into its bootloader on Airfrog's J1 pins: RUN on J1-4 and
// BOOTSEL on J1-6, both active low. Used where Airfrog's pin map doesn't have
// a boot pin, as by the onerom CLI.
const ONEROM_RESET_PINS = {
    resetPin: 'J1-4', resetLevel: 1, resetMs: 20,
    bootPin: 'J1-6', bootLevel: 1, bootDelayMs: 10, bootHoldMs: 100,
};

// Speed estimates over WiFi (bytes per second), from Airfrog's AC2 design: a
// stopped Fire is programmed and read over SWD, a running one read over I2C.
const AIRFROG_SPEEDS = {
    READ: 125 * 1024,
    RUNNING_READ: 21 * 1024,
    ERASE: 400 * 1024,
    WRITE: 125 * 1024,
};

/**
 * What Airfrog's TARGET reaches with PICOBOOT: 'firmware' (One ROM running),
 * 'bootRom' (stopped), or null while Airfrog identifies the target or where
 * it reaches neither.
 * @param {Object} target - TargetInfo
 * @returns {string|null}
 */
function airfrogReached(target) {
    const { Operation, Service } = window.AirfrogModules;
    if (!target.identified()) {
        return null;
    } else if (target.supports(Service.PICOBOOT_ORICP, Operation.PICOBOOT_ORICP_COMMAND)) {
        return 'firmware';
    } else if (target.supports(Service.PICOBOOT_RP2350_SWD, Operation.PICOBOOT_RP2350_SWD_COMMAND)) {
        return 'bootRom';
    }
    return null;
}

/**
 * Returns the error to display when Airfrog can't connect to One ROM.
 * @param {Object} target - TargetInfo
 * @returns {string}
 */
function airfrogUnreachedText(target) {
    const { Firmware } = window.AirfrogModules;
    const running = target.identified() && target.firmware === Firmware.ONE_ROM && target.running();
    return running && !airfrogReached(target) ? ONEROM_NOT_MANAGEABLE : ONEROM_NOT_RESPONDING;
}

let OneRomAirfrogTarget = null;

/**
 * The picoflash transport to One ROM through airfrog. One ROM's firmware
 * answers PICOBOOT as it does over USB, with the USB plugin's VID and PID.
 * @param {Object} airfrog - an Airfrog connection
 */
function oneRomAirfrogTarget(airfrog) {
    if (!OneRomAirfrogTarget) {
        OneRomAirfrogTarget = class extends window.AirfrogModules.AirfrogTarget {
            getTarget() {
                return super.getTarget() ?? new window.PicobootTarget('CUSTOM', 0x1209, 0xf542);
            }
        };
    }
    return new OneRomAirfrogTarget(airfrog, window.AirfrogModules);
}

function isOneRomDevice(device) {
    return ONEROM_USB_DEVICES.some(known =>
        known.vendorId === device.vendorId && known.productId === device.productId);
}

// Unified device programmer supporting both Ice (STM32) and Fire (RP2350)
class UnifiedProgrammer {
    constructor() {
        this.deviceType = null;  // 'Ice' or 'Fire'
        this.airfrog = null;     // the connection to Airfrog, for Fire over WiFi
        this.airfrogUnreached = false;  // Airfrog reaches neither One ROM's firmware nor its boot ROM
        this.useActive = false;  // a use of One ROM is in progress, see beginUse()
        this.useClaim = null;    // the connection whose claim the use holds
        // Called when the connection over WiFi closes, with the AirfrogError
        // that closed it, or null where closeWifi() closed it.
        this.onWifiClose = null;
        // Called when Airfrog's window has logged in, before One ROM is read
        this.onWifiOpen = null;
        this.dfuDevice = null;
        this.picobootDevice = null;
        this.cachedUsbDevice = null;
        this.progressInterval = null;
        this.runMode = false;
        
        // Whether the next OTP read resets the interface first - see readOtp().
        this.resetBeforeOtp = true;

        // Speed estimates for RP2350 (bytes per second)
        this.RP2350_SPEEDS = {
            READ: 360 * 1024,    // 360 KB/s
            ERASE: 100 * 1024,   // 100 KB/s  
            WRITE: 240 * 1024    // 240 KB/s
        };
        
        // Flash parameters
        this.RP2350_FLASH_BASE = 0x10000000;
    }
    
    /**
     * Connect to a device
     * @param {boolean} forcePicker - Force device picker even if we have a cached device
     * @returns {Promise<void>}
     */
    async connect(forcePicker = false) {
        if (!forcePicker && this.airfrog) {
            await this._holdClaim();
        }
        // Already connected, and not being asked to choose a device: there is
        // nothing to do. Without this, connecting again builds a second device
        // object on top of the first - which happens whenever a caller reattaches
        // and something downstream connects again to read the device back. The
        // only thing that drops a connection underneath us is reboot(), which
        // disconnects and clears deviceType, so this cannot mask a stale handle.
        if (this.isConnected() && !forcePicker) {
            return;
        }

        // Connect is USB. Without it, a connection over WiFi stays in use.
        if (forcePicker) {
            this.closeWifi();
        } else if (this.airfrog) {
            await this._connectAirfrog();
            return;
        }

        let usbDevice;
        
        // If we have a previously authorised device and aren't forcing the picker,
        // try to get a *fresh* handle via getDevices() rather than reusing the
        // stale cached object (which becomes invalid after a physical unplug/replug).
        if (!forcePicker && this.cachedUsbDevice) {
            // Look for any authorised One ROM rather than the exact PID we saw
            // last: a reboot changes the PID, so matching it would miss the very
            // device we just rebooted. getDevices() only ever returns devices
            // the user has already authorised for this origin, so this cannot
            // reach a device they have not approved.
            const devices = await navigator.usb.getDevices();

            // Prefer the same physical device where the serial identifies it, so
            // that having two One ROMs attached does not silently reconnect to
            // the wrong one. Not every mode reports a serial, so fall back to
            // any One ROM.
            const serial = this.cachedUsbDevice.serialNumber;
            const refreshed =
                (serial && devices.find(d => isOneRomDevice(d) && d.serialNumber === serial)) ||
                devices.find(isOneRomDevice);

            if (refreshed) {
                usbDevice = refreshed;
                this.cachedUsbDevice = refreshed;  // keep cache current
            } else {
                // Device was unplugged and not yet re-paired; clear cache and
                // fall through to the picker so the user can re-select it.
                this.cachedUsbDevice = null;
            }
        }

        if (!usbDevice) {
            // Show picker...
            try {
                usbDevice = await navigator.usb.requestDevice({
                    filters: ONEROM_USB_DEVICES
                });
                
                this.cachedUsbDevice = usbDevice;
            } catch (error) {
                if (error.name === 'NotFoundError') {
                    throw new Error('No device selected');
                }
                throw error;
            }
        }
        
        // Auto-detect device type from VID/PID
        if ((usbDevice.vendorId === 0x2e8a && usbDevice.productId === 0x000f) ||
            (usbDevice.vendorId === 0x1209 && usbDevice.productId === 0xf540) ||
            (usbDevice.vendorId === 0x1209 && usbDevice.productId === 0xf542)) {
            this.deviceType = 'Fire';
            this.runMode = (usbDevice.productId === 0xf542);
            this.picobootDevice = Picoboot.fromDevice(usbDevice);
            await this.picobootDevice.connect();
        } else if (usbDevice.vendorId === 0x0483 && usbDevice.productId === 0xdf11) {
            this.deviceType = 'Ice';
            this.dfuDevice = new usbDfuDevice();
            this.runMode = false;
            await this.dfuDevice.connectWithDevice(usbDevice);
        } else {
            throw new Error('Unknown device type');
        }
    }
    
    /**
     * Connect to a Fire over WiFi, through the Airfrog at host. Call it from
     * a click: it opens Airfrog's page in a window, which only a click can
     * do. The window logs in to Airfrog and stays open while the connection
     * is in use. disconnect() leaves the connection open, so later
     * operations don't open the window again.
     * @param {string} host - Airfrog's host
     * @returns {Promise<void>}
     */
    async connectWifi(host) {
        this.closeWifi();
        // Opens the window before anything is awaited
        const pending = window.AirfrogModules.Airfrog.connectBridge(host);
        await this.disconnect();
        let airfrog;
        try {
            airfrog = await pending;
        } catch (error) {
            // Marks a failure to connect to Airfrog, before One ROM is reached
            error.airfrogConnect = true;
            throw error;
        }
        this.onWifiOpen?.();
        airfrog.addEventListener('close', (event) => {
            if (this.airfrog !== airfrog) {
                return;
            }
            this.airfrog = null;
            this.picobootDevice = null;
            this.deviceType = null;
            this.onWifiClose?.(event.detail);
        });
        this.airfrog = airfrog;
        await this._connectAirfrog();
    }

    /**
     * Starts a use of One ROM, which endUse() ends. Over WiFi the use holds
     * Airfrog's claim on the target from its first step, on the connection
     * that step uses, to endUse(). So another connection, such as Airfrog's
     * own page, can't use One ROM between the use's steps. Where the claim
     * can't be had, the step runs without it and reports the refusal itself.
     * Nothing is awaited here, so a use can still open Airfrog's window.
     */
    beginUse() {
        this.useActive = true;
    }

    /**
     * Ends the use beginUse() started, and its claim.
     */
    endUse() {
        this.useActive = false;
        this.useClaim?.release();
        this.useClaim = null;
    }

    /**
     * During a use, claims the target on the connection in use, once.
     * @private
     */
    async _holdClaim() {
        const airfrog = this.airfrog;
        if (!this.useActive || !airfrog || this.useClaim === airfrog) {
            return;
        }
        // A claim on a connection the use no longer uses
        this.useClaim?.release();
        this.useClaim = null;
        try {
            await airfrog.claim(AIRFROG_CLAIM_TIMEOUT_MS);
            this.useClaim = airfrog;
        } catch (error) {
            console.log('Claim failed: ' + error.message);
        }
    }

    /**
     * Close the connection over WiFi, and Airfrog's window.
     */
    closeWifi() {
        const airfrog = this.airfrog;
        if (!airfrog) {
            return;
        }
        this.airfrog = null;
        if (this.deviceType === 'Fire') {
            this.picobootDevice = null;
            this.deviceType = null;
        }
        airfrog.close();
        this.onWifiClose?.(null);
    }

    /**
     * Whether Fire is reached over WiFi.
     * @returns {boolean}
     */
    isWifi() {
        return this.airfrog !== null;
    }

    /**
     * Whether Fire is connected over WiFi but Airfrog reaches neither One
     * ROM's firmware nor its boot ROM, for example where One ROM isn't
     * responding. Stop resets One ROM into its bootloader, and Program
     * stops it first. Nothing else is available.
     * @returns {boolean}
     */
    isUnreachable() {
        return this.isWifi() && this.deviceType === 'Fire' && this.airfrogUnreached;
    }

    /**
     * Returns the error to display when isUnreachable() is true.
     * @returns {string}
     */
    unreachedText() {
        return airfrogUnreachedText(this.airfrog.getTarget());
    }

    /**
     * Airfrog's TARGET once it has identified One ROM, or the last one where
     * it doesn't within AIRFROG_TARGET_WAIT_MS.
     * @private
     */
    async _identifiedTarget() {
        const airfrog = this.airfrog;
        return await airfrog.waitForTarget(AIRFROG_TARGET_WAIT_MS, t => t.identified())
            ?? airfrog.getTarget();
    }

    /**
     * The PICOBOOT connection, which isn't there where Airfrog doesn't reach
     * One ROM.
     * @private
     */
    _picoboot() {
        if (!this.picobootDevice) {
            throw new Error(this.unreachedText());
        }
        return this.picobootDevice;
    }

    /**
     * Connect to the One ROM Airfrog reaches, as its last TARGET reports.
     * Where Airfrog reaches neither its firmware nor its boot ROM the
     * connection is made without PICOBOOT. See isUnreachable().
     * @private
     */
    async _connectAirfrog() {
        const airfrog = this.airfrog;
        await this._holdClaim();
        if (this.isConnected()) {
            return;
        }
        let target = await this._identifiedTarget();
        // Airfrog finds a One ROM built with SWD disabled only through an
        // IDENTIFY that lists it.
        if (target.identified() && !airfrogReached(target)) {
            try {
                await airfrog.identify(0, [window.AirfrogModules.Firmware.ONE_ROM]);
            } catch (error) {
                console.log('IDENTIFY failed: ' + error.message);
            }
            target = airfrog.getTarget();
        }
        const reached = airfrogReached(target);
        if (!reached) {
            this.picobootDevice = null;
            this.deviceType = 'Fire';
            this.runMode = true;
            this.airfrogUnreached = true;
            return;
        }

        const picoboot = window.Picoboot.fromTransport(oneRomAirfrogTarget(airfrog));
        picoboot.setTimeouts({ ...picoboot.timeouts, endpoint: AIRFROG_ENDPOINT_TIMEOUT_MS });
        await picoboot.connect();
        this.picobootDevice = picoboot;
        this.deviceType = 'Fire';
        this.runMode = (reached === 'firmware');
        this.airfrogUnreached = false;
    }

    /**
     * The Fire's PICOBOOT connection, over USB or WiFi.
     * @private
     */
    _fire() {
        return this.airfrog ? this._picoboot() : this.picobootDevice;
    }

    /**
     * Speed estimates for Fire's operations
     * @private
     */
    _speeds() {
        if (!this.airfrog) {
            return this.RP2350_SPEEDS;
        }
        return this.runMode
            ? { ...AIRFROG_SPEEDS, READ: AIRFROG_SPEEDS.RUNNING_READ }
            : AIRFROG_SPEEDS;
    }

    /**
     * Disconnect from the device
     * @returns {Promise<void>}
     */
    async disconnect() {
        // Clean up any active progress intervals
        this._stopProgressEstimation(0);
        
        if (this.deviceType === 'Fire') {
            if (this.picobootDevice) {
                await this.picobootDevice.disconnect();
                this.picobootDevice = null;
            }
        } else if (this.deviceType === 'Ice') {
            if (this.dfuDevice) {
                await this.dfuDevice.disconnect();
                this.dfuDevice = null;
            }
        }
        
        this.deviceType = null;
    }
    
    /**
     * Read firmware from device
     * @param {number} length - Number of bytes to read
     * @returns {Promise<Uint8Array>}
     */
    async upload(length) {
        if (!this.isConnected()) {
            await this.connect(false);  // false = use cached if available
        }
        
        if (this.deviceType === 'Fire') {
            const estimatedMs = (length / this._speeds().READ) * 1000;
            
            this._startProgressEstimation(estimatedMs);
            this.resetBeforeOtp = true;
            try {
                const data = await this._fire().flashRead(
                    this.RP2350_FLASH_BASE, 
                    length
                );
                this._stopProgressEstimation(100);
                return data;
            } catch (error) {
                this._stopProgressEstimation(0);
                throw error;
            }
        } else if (this.deviceType === 'Ice') {
            // Ice uses DFU's native progress reporting
            return await this.dfuDevice.upload(length);
        } else {
            throw new Error('No device connected');
        }
    }

    /**
     * Read `length` bytes from an absolute target address.
     *
     * Unlike upload(), which reads flash from the flash base, this reads from
     * an arbitrary address — the parser uses it to follow runtime pointers into
     * RAM (0x20000000+) on a running device. flashRead() accepts arbitrary
     * addresses, so the same picoboot command serves both flash and RAM.
     *
     * No progress estimation: these reads are small (a few hundred bytes) and
     * finish quickly, so a progress bar would only flicker.
     *
     * @param {number} addr - Absolute target address (e.g. 0x20000200)
     * @param {number} length - Number of bytes to read
     * @returns {Promise<Uint8Array>} Exactly `length` bytes at `addr`
     */
    async readMemory(addr, length) {
        if (!this.isConnected()) {
            await this.connect(false);  // false = use cached if available
        }

        if (this.deviceType === 'Fire') {
            // flashRead reads arbitrary addresses, RAM included.
            this.resetBeforeOtp = true;
            return await this._fire().flashRead(addr, length);
        } else if (this.deviceType === 'Ice') {
            // Ice only ever connects in STM32 DFU bootloader mode, so it is
            // never running and has no live runtime info to read. The parser
            // will not request RAM for an Ice device, so this should be
            // unreachable; throw rather than return bad data if it happens.
            throw new Error('readMemory is not supported on Ice devices');
        } else {
            throw new Error('No device connected');
        }
    }

    /**
     * Read OTP rows - parse_firmware reads a Fire's board size this way.
     *
     * A flash or RAM read can leave an endpoint halted, so the first OTP read
     * after one resets the interface. The CLI resets it before its OTP reads
     * too.
     *
     * @param {number} row - First row to read
     * @param {number} count - Number of rows to read
     * @param {boolean} ecc - true for ECC rows (16 bits each), false for raw
     *        rows (32 bits each)
     * @returns {Promise<Uint8Array>} The rows' raw bytes
     */
    async readOtp(row, count, ecc) {
        if (!this.isConnected()) {
            await this.connect(false);  // false = use cached if available
        }

        if (this.deviceType === 'Fire') {
            if (this.resetBeforeOtp) {
                await this._fire().resetInterface();
                this.resetBeforeOtp = false;
            }
            return await this._fire().getConnection().otpRead(row, count, ecc);
        } else if (this.deviceType === 'Ice') {
            // An STM32 doesn't have OTP, so readAndParseDevice doesn't pass the
            // parser an OTP callback for an Ice. Throw rather than return bad
            // data.
            throw new Error('readOtp is not supported on Ice devices');
        } else {
            throw new Error('No device connected');
        }
    }
    
    /**
     * Program firmware to device
     * @param {ArrayBuffer} fileArr - Firmware data to program
     * @param {string} mcuVariant - MCU variant (for validation)
     * @param {Array<Object>|null} plan - Fire only: flash_plan()'s steps for
     *        fileArr, run in order. Ice programs with DFU and doesn't use one.
     * @returns {Promise<void>}
     */
    async runUpdateSequence(fileArr, mcuVariant, plan) {
        // Auto-connect if not already connected
        if (!this.isConnected()) {
            await this.connect(false);  // false = use cached if available
        }
        
        if (this.deviceType === 'Fire') {
            const picoboot = this._fire();
            // Progress counts each operation's bytes at its estimated speed
            const speeds = this._speeds();
            const estimateMs = (op, len) => (len /
                (op === 'erase' ? speeds.ERASE : speeds.WRITE)) * 1000;
            const totalMs = plan.reduce((ms, step) => ms + estimateMs(step.op, step.len), 0);
            const showProgress = (ms) => dfuProgressHandler(Math.floor((ms / totalMs) * 100));
            let doneMs = 0;

            dfuProgressHandler(1);

            try {
                // Convert ArrayBuffer to Uint8Array if needed
                const dataArray = fileArr instanceof Uint8Array ? 
                    fileArr : new Uint8Array(fileArr);
                
                // flash_plan only returns erase and write steps - it throws for
                // any other.
                for (const step of plan) {
                    if (step.op === 'erase') {
                        dfuStatusHandler("Erasing");

                        // An erase is one command, so its progress is the time
                        // taken, up to its estimate
                        const stepMs = estimateMs(step.op, step.len);
                        const startTime = Date.now();
                        this.progressInterval = setInterval(() => showProgress(
                            doneMs + Math.min(Date.now() - startTime, stepMs)), 100);

                        await picoboot.flashErase(step.addr, step.len);

                        clearInterval(this.progressInterval);
                        this.progressInterval = null;
                        doneMs += stepMs;
                    } else {
                        dfuStatusHandler("Programming");
                        for (let chunk = 0; chunk < step.len; chunk += WRITE_CHUNK_BYTES) {
                            const len = Math.min(WRITE_CHUNK_BYTES, step.len - chunk);
                            const start = step.offset + chunk;
                            await picoboot.flashWrite(
                                step.addr + chunk,
                                dataArray.subarray(start, start + len)
                            );
                            doneMs += estimateMs(step.op, len);
                            showProgress(doneMs);
                        }
                    }
                }
                
                this._stopProgressEstimation(100);
                dfuStatusHandler("Complete");
            } catch (error) {
                this._stopProgressEstimation(0);
                dfuStatusHandler("Error");
                throw error;
            }
        } else if (this.deviceType === 'Ice') {
            // Ice uses DFU's native progress and status handling
            return await this.dfuDevice.runUpdateSequence(fileArr, mcuVariant);
        } else {
            throw new Error('No device connected');
        }
    }

    /**
     * Check if device is in Run mode (application mode, f542)
     * @returns {boolean}
     */
    isRunMode() {
        return this.runMode;
    }

    /**
     * Reboot the device into stopped (bootloader) or running (application) mode
     * @param {boolean} stopped - true for stopped/bootloader, false for running/application
     * @returns {Promise<void>}
     */
    async reboot(stopped) {
        if (this.airfrog) {
            return await this._rebootAirfrog(stopped);
        }
        if (!this.isConnected()) {
            await this.connect(false);
        }
        if (this.deviceType !== 'Fire') {
            throw new Error('Reboot only supported on Fire devices');
        }
        if (stopped) {
            await this.picobootDevice.rebootRp2350(0x0002, 0x01, 0, 10);
        } else {
            await this.picobootDevice.rebootRp2350(0x0000, 0, 0, 10);
        }
        await this.disconnect();
    }
    
    /**
     * Reboot into stopped (bootloader) or running (application) mode, then
     * reconnect once the device has re-enumerated.
     *
     * reboot() leaves us disconnected, and the device reappears under a
     * different PID a short time later. Callers that need to keep working with
     * the device - programming a running One ROM, or restarting it afterwards -
     * need it back, silently: by the time a flash has finished there is no user
     * activation left, so a picker may not even be permitted to appear.
     *
     * The reconnect is silent provided the target mode's PID has been authorised
     * before. Returning to a mode we have already talked to (the usual case -
     * stop, program, run within one session) always is. Entering a mode for the
     * first time on this origin is not, and cannot be rescued here: getDevices()
     * will never return an unauthorised device however long we wait, and only a
     * picker can grant it - which needs a user activation this call has already
     * spent. Returns false so the caller can tell the user to press Connect,
     * whose click is a fresh gesture that can grant it. Callers must NOT respond
     * by requesting a picker themselves; it will throw.
     *
     * @param {boolean} stopped - true for stopped/bootloader, false for running
     * @returns {Promise<boolean>} true if reconnected, false if the device did
     *          not reappear as an authorised device within the timeout
     */
    async rebootAndReconnect(stopped) {
        if (this.airfrog) {
            return await this._rebootAndReconnectAirfrog(stopped);
        }
        // Connecting can show the picker, which can allow a device that
        // getDevices() didn't list before.
        if (!this.isConnected()) {
            await this.connect(false);
        }
        const previousPid = this.cachedUsbDevice ? this.cachedUsbDevice.productId : null;

        // Taken before the reboot so the wait can demand a newcomer.
        const before = new Set(await navigator.usb.getDevices());

        await this.reboot(stopped);

        const device = await this._waitForReenumeration(before, previousPid);
        if (!device) {
            return false;
        }

        this.cachedUsbDevice = device;
        await this.connect(false);
        return true;
    }

    /**
     * reboot() over WiFi. Stop resets One ROM into its bootloader with
     * Airfrog's RESET when Airfrog reaches neither its firmware nor its boot
     * ROM, as `onerom control reboot --stopped` does.
     * @private
     */
    async _rebootAirfrog(stopped) {
        const airfrog = this.airfrog;
        await this._holdClaim();
        // A TARGET from a reset that Airfrog is still identifying doesn't
        // say what it reaches yet.
        const target = await this._identifiedTarget();
        if (stopped && !airfrogReached(target)) {
            const { Operation, Service } = window.AirfrogModules;
            await this.disconnect();
            if (target.supports(Service.RESET, Operation.RESET_RESET_BOOT)) {
                await airfrog.resetBoot();
            } else {
                await airfrog.resetPins(ONEROM_RESET_PINS);
            }
            return;
        }
        if (!this.picobootDevice) {
            await this.disconnect();
            await this.connect(false);
        }
        try {
            if (stopped) {
                await this._picoboot().rebootRp2350(0x0002, 0x01, 0, 10);
            } else {
                await this._picoboot().rebootRp2350(0x0000, 0, 0, 10);
            }
        } finally {
            await this.disconnect();
        }
    }

    /**
     * rebootAndReconnect() over WiFi. It waits for Airfrog's TARGET to report
     * One ROM in the new state, in place of USB re-enumeration. One ROM can
     * reset before Airfrog sends the reboot's response, so a failed reboot
     * that reaches the new state succeeds.
     * @private
     */
    async _rebootAndReconnectAirfrog(stopped) {
        const airfrog = this.airfrog;
        await this._holdClaim();
        let rebootError = null;
        try {
            await this._rebootAirfrog(stopped);
        } catch (error) {
            console.log('Reboot failed, waiting for One ROM: ' + error.message);
            rebootError = error;
        }
        const want = stopped ? 'bootRom' : 'firmware';
        const wait = () => airfrog.waitForTarget(AIRFROG_TARGET_WAIT_MS, t => airfrogReached(t) === want);
        let found = await wait();
        // Airfrog finds a One ROM built with SWD disabled only through an
        // IDENTIFY that lists it.
        if (!found && !stopped) {
            try {
                await airfrog.identify(0, [window.AirfrogModules.Firmware.ONE_ROM]);
            } catch (error) {
                console.log('IDENTIFY failed: ' + error.message);
            }
            found = await wait();
        }
        if (!found) {
            // BUSY: another client holds the target, so the reboot wasn't sent
            if ((rebootError?.code ?? rebootError?.cause?.code) === 'BUSY') {
                throw rebootError;
            }
            if (!stopped && airfrogUnreachedText(airfrog.getTarget()) === ONEROM_NOT_MANAGEABLE) {
                throw Object.assign(new Error(ONEROM_NOT_MANAGEABLE), { notManageable: true });
            }
            throw new Error(stopped
                ? "One ROM's bootloader didn't respond."
                : "One ROM's firmware didn't respond.");
        }
        await this.connect(false);
        return true;
    }

    /**
     * Wait for a One ROM that was not in getDevices() before the reboot.
     *
     * Anything already listed is not the device we want: the outgoing device,
     * a second One ROM, or a ghost. Chrome on Linux sometimes misses a udev
     * remove and then lists a device it can never open again until it restarts.
     * Chrome returns the same USBDevice object for a device on every call, so
     * the snapshot is compared by identity. The PID check stays as a fallback,
     * since a reboot always changes the PID.
     *
     * @private
     * @param {Set<USBDevice>} before - getDevices() as it stood before the reboot
     * @param {number|null} previousPid - PID before the reboot, if known
     * @returns {Promise<USBDevice|null>} the device, or null on timeout
     */
    async _waitForReenumeration(before, previousPid) {
        const deadline = Date.now() + REBOOT_REENUMERATE_TIMEOUT_MS;

        for (;;) {
            const devices = await navigator.usb.getDevices();
            const device = devices.find(d =>
                isOneRomDevice(d) && !before.has(d) && d.productId !== previousPid);
            if (device) {
                return device;
            }
            if (Date.now() >= deadline) {
                return null;
            }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }

    /**
     * Get device information
     * @returns {Object}
     */
    getDeviceInfo() {
        if (this.deviceType === 'Fire' && this.airfrog) {
            return null;
        } else if (this.deviceType === 'Fire') {
            return this.picobootDevice.getUsbDeviceInfo();
        } else if (this.deviceType === 'Ice') {
            // Construct similar info structure for Ice
            const device = this.dfuDevice.device;
            return {
                vendorId: device.vendorId,
                productId: device.productId,
                productName: device.productName,
                manufacturerName: device.manufacturerName,
                serialNumber: device.serialNumber,
                deviceVersionMajor: device.deviceVersionMajor,
                deviceVersionMinor: device.deviceVersionMinor,
                deviceVersionSubminor: device.deviceVersionSubminor
            };
        } else {
            return null;
        }
    }
    
    /**
     * Get the detected device type
     * @returns {string|null} - 'Ice', 'Fire', or null
     */
    getDeviceType() {
        return this.deviceType;
    }
    
    /**
     * Check if a device is currently connected
     * @returns {boolean}
     */
    isConnected() {
        return this.deviceType !== null;
    }
    
    // Private methods for progress estimation
    
    /**
     * Start progress estimation for Fire operations
     * @private
     * @param {number} totalMs - Estimated total milliseconds for operation
     */
    _startProgressEstimation(totalMs) {
        let progressPercent = 1;
        dfuProgressHandler(progressPercent);
        
        const startTime = Date.now();
        this.progressInterval = setInterval(() => {
            const elapsed = Date.now() - startTime;
            progressPercent = Math.min(95, Math.floor((elapsed / totalMs) * 100));
            dfuProgressHandler(progressPercent);
        }, 100);
    }
    
    /**
     * Stop progress estimation and set final value
     * @private
     * @param {number} finalPercent - Final progress percentage (0-100)
     */
    _stopProgressEstimation(finalPercent = 100) {
        if (this.progressInterval) {
            clearInterval(this.progressInterval);
            this.progressInterval = null;
        }
        dfuProgressHandler(finalPercent);
    }
}