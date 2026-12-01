# Proposal

## Why

The `ESP32-S3-BOX-3-SENSOR` dock includes an infrared blaster (`GPIO 39`), infrared receiver (`GPIO 38`), 5.8 GHz microwave presence radar (`AT581X` on `GPIO 21`), and an `AHT30` temperature/humidity sensor (`0x38`), yet Homer currently leaves all of this hardware unused. Combining automatic Sensor Dock detection with the open-source Logitech Harmony IR Archive (`pickysysadmin/logitech-harmony-ir-archive`, 278k+ devices with Pronto Hex) turns every docked BOX-3 into a zero-configuration universal IR remote controllable via Homer voice commands, BOX-3 Quick Tiles, and Home Assistant—while unlocking presence-driven screen wake and local room climate telemetry.

## What Changes

- **Automatic Sensor Dock Detection & Telemetry (Firmware + Protocol)**:
  - Probe the secondary I2C bus (`GPIO 41` SDA / `GPIO 40` SCL) at boot for `0x38` (AHT30) and `0x28` (AT581X) to auto-detect whether a satellite sits on an `ESP32-S3-BOX-3-SENSOR` dock versus a standard dock/bracket.
  - Report detected dock type and hardware capabilities (`irTx`, `irRx`, `radar`, `tempHumidity`) in the satellite `hello` handshake, with an optional manual IR override in the Web UI for custom Pmod IR blasters on standard docks.
  - Read `AT581X` presence (`GPIO 21`) to automatically wake the BOX-3 display from ambient dim mode when someone approaches, and read `AHT30` temperature/humidity periodically for on-screen fallback and telemetry.
- **Universal IR Blaster & Learner + Logitech Harmony Archive (Bridge + Firmware + Web UI)**:
  - Add an on-demand Logitech Harmony IR Archive client in `@homer/bridge` that fetches `index.json` (304 KB) and only the selected device's `devices/<Manufacturer>/<Model>.json` + `codesets/<xx>/<hash>.json` (~10 KB) from GitHub Raw, storing configured IR devices locally in `/data/ir-devices.json`.
  - Convert Pronto Hex commands on the Bridge into `{ carrierHz, timingsUs, repeats }` payloads streamed over `/ws/satellite` (`ir_send`), executed by a universal ESP-IDF RMT TX driver on `GPIO 39` (zero protocol-specific firmware decoders needed).
  - Support IR learning via ESP-IDF RMT RX on `GPIO 38` (`ir_learn_start` -> `ir_learned`) for appliances not covered by the Harmony archive.
  - Add an **IR Devices** management view in `@homer/web` for searching Harmony devices, picking commands, assigning a target BOX-3 blaster, testing buttons live, and learning custom IR codes.
- **Unified Control Across Voice, BOX-3 Quick Tiles & Home Assistant**:
  - Extend `DecisionAction` with `volume_up`, `volume_down`, and `mute`, and inject configured IR devices (`ir.<deviceId>`) plus optional per-command shortcuts (`ir_cmd.<deviceId>.<cmd>`) into the Decision API target catalog so commands like *"Zet de TV aan"*, *"TV harder"*, or *"TV op mute"* route in a single ~140 ms decision call.
  - Allow BOX-3 Quick Tiles (Page 2) to bind to either Home Assistant entities or IR commands (`ir:<deviceId>:<command>`).
  - Expose REST endpoints (`POST /api/ir/send`, CRUD `/api/ir/devices`, Harmony search) and add optional **MQTT Auto-Discovery** in `@homer/bridge` so every IR command appears natively as a Home Assistant `button.*` entity and each Sensor Dock's AHT30 temperature/humidity and AT581X presence radar appear as native HA `sensor.*` / `binary_sensor.*` entities.

## Capabilities

### New Capabilities
- `sensor-dock-hardware`: Automatic `ESP32-S3-BOX-3-SENSOR` dock detection over I2C (`GPIO 41/40`), per-satellite hardware capability reporting, `AT581X` radar auto-wake, and `AHT30` local temperature/humidity sensing.
- `ir-blaster-harmony`: On-demand Logitech Harmony IR Archive lookup, Pronto Hex to raw RMT timing conversion, local IR device/command persistence, universal RMT TX blasting (`GPIO 39`), and RMT RX button learning (`GPIO 38`).
- `ir-control-routing`: End-to-end execution of IR commands via Homer's Decision API (`ir.*` virtual targets and media actions), BOX-3 touchscreen Quick Tiles, Bridge REST API, and optional Home Assistant MQTT Auto-Discovery (covering both IR buttons and Sensor Dock sensors).

### Modified Capabilities
<!-- No synced main specs exist under openspec/specs/ yet; all requirements are captured under the new capabilities above. -->

## Impact

- **`packages/shared`**: New IR device/command, Harmony search, satellite capability/telemetry, MQTT config, and WebSocket (`ir_send`, `ir_learn_start`, `ir_learned`, `sensor_telemetry`) schemas; `DecisionAction` extended with `volume_up`, `volume_down`, `mute`.
- **`packages/bridge`**: New `ir/` module (`HarmonyArchiveClient`, `ProntoParser`, `IrDeviceStore`), new optional `mqtt/` Home Assistant Discovery publisher (`mqtt` npm package), updates to `SatelliteHub`, `VoicePipeline`, `DecisionRouter`/`types.ts`, and `server.ts`.
- **`packages/web`**: New `IrDevicesView` tab (Harmony browser, live test, learn mode, satellite blaster assignment), MQTT settings section in `ProvidersView`, and IR action picker in `SatellitesView` Quick Tiles & satellite capability badges.
- **`firmware/`**: New `homer_dock.c` (I2C probe, AHT30 driver, AT581X radar monitor) and `homer_ir.c` (ESP-IDF v5 `driver/rmt_tx.h` + `driver/rmt_rx.h` universal carrier blaster & learner), wired into `homer_net.c`, `homer_ui.c` (radar screen wake + local temp fallback), and `main.c`.
- **Dependencies**: Adds `mqtt` (MQTT.js) to `@homer/bridge`; uses built-in ESP-IDF v5.3.2 `driver/rmt_tx.h`, `driver/rmt_rx.h`, and `driver/i2c_master.h` (zero new ESP-IDF external components).
