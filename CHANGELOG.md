# Changelog

## 2027-01-01

- Identify page displays the header pins of each One ROM Fire board

## 2026-12-31

- WASM v0.6.4

## 2026-12-30

- Airfrog One ROM extension v0.1.1, with a homepage
- Airfrog error message when SEL_A and SEL_B aren't reserved
- Airfrog One ROM tab's message for a One ROM that can't be managed via Airfrog
- Airfrog One ROM tab no longer displays "Target in use" after Stop or Run

## 2026-12-12

- Amiga disk manager page - u/adm
- TRS-80 Model 1 Virtual Cassette Recorder - u/vcr

## 2026-12-11

- WASM v0.6.3
- Adds Airfrog One ROM support
- picoflash v0.2.0
- The slot a running One ROM records as served is marked (selected), as the record can be out of date
- URL Firmware Image, Pre-built and WASM downloads time out when nothing is received for 15 s
- One ROM Builder supports a boot slot
- Getting Started covers wireless programming in place of SWD programming

## 2026-11-21

- CLI and Studio downloads for 32-bit ARM Linux, including 32-bit Raspberry Pi OS

## 2026-11-08

- WASM v0.6.2
- Moves to logic shared with the CLI to combine and verify built firmware
- One ROM Builder loads config and ROM images from a One ROM or firmware file
- The One ROM Builder tab's Save Image button saves a slot's ROM image to a file
- One ROM Builder displays a warning when a selected plugin doesn't have a release compatible with the firmware version
- One ROM Builder no longer requires an image for a RAM slot

## 2026-10-28

- New page to identify which One ROM Fire board you have
- Simplified the Getting Started hardware section

## 2026-10-22

- The progress bar follows a Fire's write as it is programmed

## 2026-10-15

- The URL Firmware Image tab displays a clearer error when a URL returns a web page or can't be downloaded

## 2026-10-09

- WASM v0.6.1
- One ROM Builder supports standby mode

## 2026-10-06

- WASM v0.6.0, for firmware v0.8.0
- Web supports commissioning information and L sized boards
- A connected One ROM Lab is identified
- A One ROM Lab image fails to program
- One ROM Builder supports reading and writing reserved pins

## 2026-10-01

- WASM v0.5.3
- Swap bytes for 16-bit ROM types in the One ROM Builder and Custom ROM Image
  tabs. It is ticked automatically for an image recognised as stored high byte
  first. Amiga Kickstart images usually are.

## 2026-09-17

- WASM v0.5.2, adding the `27C400Pin31A17` and `27C200Pin31NC` chip types for
  the Amiga A500 rev 5 Kickstart socket, and `HN613128P` as an alias for `23128`

## 2026-09-16

- Stop, Run and Program no longer reconnect to a device Chrome lists but can
  no longer open, which failed with "Access denied" on Linux

## 2026-08-09

- WASM v0.5.0
- New One ROM Builder tab
