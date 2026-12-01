# Spec Delta

## Purpose

Enable zero-config universal infrared blasting and learning by pairing on-demand Logitech Harmony IR Archive device lookup and Pronto Hex conversion on Homer Bridge with a protocol-agnostic ESP-IDF RMT TX/RX engine on docked ESP32-S3-BOX-3 satellites.

## ADDED Requirements

### Requirement: On-demand Logitech Harmony IR Archive search and import
Homer Bridge SHALL query `pickysysadmin/logitech-harmony-ir-archive` on demand without bundling the full archive in the Docker image, caching `index.json` locally and downloading only the selected device profile (`devices/<Manufacturer>/<Model>.json`) and its referenced codeset (`codesets/<xx>/<hash>.json`) when a user inspects or imports a device.

#### Scenario: Searching manufacturers and models in Web UI
- **WHEN** a user searches for a manufacturer (e.g., `Samsung`, `LG`, `Sony`) and model in the IR Devices tab
- **THEN** Homer Bridge returns matching manufacturers and device models with available Harmony command names

#### Scenario: Importing a Harmony device locally
- **WHEN** a user imports a Harmony device and assigns it a display name, room/area, and target IR-capable satellite
- **THEN** Homer Bridge persists the device and its Pronto Hex commands to `/data/ir-devices.json` so subsequent IR transmissions work completely offline without contacting GitHub

### Requirement: Pronto Hex to raw carrier and pulse timing conversion
Homer Bridge SHALL parse standard Pronto Hex (`0000` raw learned format) strings into carrier frequency (`carrierHz`) and alternating mark/space durations in microseconds (`timingsUs`) before transmitting to a satellite, rejecting malformed Pronto strings with a descriptive validation error.

#### Scenario: Valid 38 kHz Pronto Hex conversion
- **WHEN** Homer Bridge converts a Pronto Hex command starting with `0000 006D ...`
- **THEN** it computes `carrierHz` approximately equal to `38000` Hz and produces an even-length array of positive microsecond mark/space pulse durations

#### Scenario: Command without Pronto Hex in Harmony archive
- **WHEN** a Harmony archive command lacks a Pronto Hex string (e.g., RF/network-only command)
- **THEN** Homer Bridge excludes or marks that command as non-IR in the UI and prevents invalid transmission attempts

### Requirement: Universal RMT infrared transmission on BOX-3
An IR-capable satellite SHALL execute `ir_send` WebSocket commands from Homer Bridge using ESP-IDF RMT TX on `GPIO 39` modulated at the requested `carrierHz` with the provided `timingsUs` array and repeat count.

#### Scenario: Sending an IR command to a TV
- **WHEN** Homer Bridge sends `{ type: "ir_send", carrierHz: 38000, timingsUs: [...], repeats: 1 }` to a connected IR-capable satellite
- **THEN** the satellite modulates `GPIO 39` at 38 kHz with the exact mark/space sequence without crashing or disrupting voice/UI responsiveness

#### Scenario: Target satellite is offline or lacks IR capability
- **WHEN** an IR send is requested for a device whose assigned satellite is disconnected or lacks IR TX capability
- **THEN** Homer Bridge returns a clear error without sending malformed binary/text traffic to unrelated satellites

### Requirement: Infrared button learning via RMT RX
When a user triggers IR learning for a custom command on a satellite with `irRx = true`, the satellite SHALL listen on `GPIO 38` via ESP-IDF RMT RX until a valid IR frame is captured or a 10-second timeout elapses, and return the captured timings (encoded as Pronto Hex / raw timings) to Homer Bridge via `ir_learned`.

#### Scenario: Learning a button from a physical remote
- **WHEN** the user clicks "Learn IR Button" in the Web UI and presses a button on a physical remote pointed at the BOX-3 Sensor Dock within 10 seconds
- **THEN** the satellite sends `ir_learned` with the captured `timingsUs` and Homer Bridge saves it as a testable command on the IR device

#### Scenario: Learning times out with no signal
- **WHEN** no IR signal is received within 10 seconds
- **THEN** the satellite stops RMT RX cleanly and returns `ir_learned` with `ok: false` and `reason: "timeout"`
