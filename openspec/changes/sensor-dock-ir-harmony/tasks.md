# Tasks

## 1. Shared Protocol, Config & IR Schemas (`@homer/shared`)

- [x] 1.1 Create `packages/shared/src/ir.ts` with Zod schemas for IR devices, commands, Harmony search results, and IR send/learn payloads, export from `packages/shared/src/index.ts`, and verify unit tests in `packages/shared/src/schemas.test.ts` pass.
- [x] 1.2 Extend `packages/shared/src/decision.ts` (`volume_up`, `volume_down`, `mute`), `packages/shared/src/config.ts` (optional `mqtt` config with redacted password + per-satellite `forceIrTx` override), `packages/shared/src/telemetry.ts` (`dock`, `capabilities`, `temperatureC`, `humidityPct`, `presence`), and `packages/shared/src/protocol.ts` (`ir_send`, `ir_learn_start`, `ir_learned`, `sensor_telemetry`), and verify `pnpm --filter @homer/shared build && pnpm --filter @homer/shared test` succeeds.

## 2. Harmony Archive Client, Pronto Parser & IR Store (`@homer/bridge`)

- [x] 2.1 Implement `packages/bridge/src/ir/pronto.ts` to parse standard `0000` Pronto Hex strings into `{ carrierHz, timingsUs, repeats }` and convert captured raw timings back to Pronto Hex, verified by unit tests in `packages/bridge/src/ir/pronto.test.ts` (including 38 kHz Samsung/NEC samples and malformed input rejection).
- [x] 2.2 Implement `packages/bridge/src/ir/harmony-client.ts` for on-demand lookup against `pickysysadmin/logitech-harmony-ir-archive` (`index.json` cached locally under `/data/harmony-cache/`, on-demand device + codeset fetch), verified by mocked HTTP unit tests in `packages/bridge/src/ir/harmony-client.test.ts`.
- [x] 2.3 Implement `packages/bridge/src/ir/store.ts` persisting configured IR devices and commands in `/data/ir-devices.json` with CRUD operations, verified by unit tests in `packages/bridge/src/ir/store.test.ts`.

## 3. Unified IR Execution, Decision Routing, Quick Tiles & MQTT Discovery (`@homer/bridge`)

- [x] 3.1 Extend `SatelliteHub` to track `dock`, `capabilities`, and live `sensor_telemetry` (`temperatureC`, `humidityPct`, `presence`), send `ir_send`, and coordinate `ir_learn_start` / `ir_learned` with a 10s timeout; verify via unit/integration tests in `packages/bridge/src/server.test.ts`.
- [x] 3.2 Implement `IrExecutionService` and wire it into `VoicePipeline` + `packages/bridge/src/decision/types.ts` so `ir.<deviceId>` targets (power/volume/mute) and `ir_cmd.<deviceId>.<cmd>` shortcuts route via the Decision API, plus support `ir:<deviceId>:<command>` targets in BOX-3 Quick Tiles `tile_action`; verify with tests in `packages/bridge/src/voice/pipeline.test.ts` and `packages/bridge/src/decision/router.test.ts`.
- [x] 3.3 Add `mqtt` dependency to `packages/bridge/package.json` and implement `packages/bridge/src/mqtt/bridge.ts` publishing Home Assistant MQTT Auto-Discovery configs for IR `button.*` entities and Sensor Dock `sensor.*` / `binary_sensor.*` telemetry, subscribing to command topics and degrading gracefully when disabled/offline; verify with mocked MQTT unit tests in `packages/bridge/src/mqtt/bridge.test.ts`.
- [x] 3.4 Expose REST endpoints in `packages/bridge/src/server.ts` (`GET /api/ir/harmony/manufacturers`, `GET /api/ir/harmony/models`, `GET /api/ir/harmony/device`, CRUD `/api/ir/devices`, `POST /api/ir/send`, `POST /api/ir/learn`), wire Sensor Dock AHT30 temperature fallback into `buildDashboardState()`, and verify `pnpm --filter @homer/bridge test` passes.

## 4. Web UI for IR Devices, MQTT & Satellite Capabilities (`@homer/web`)

- [x] 4.1 Add IR & Harmony API methods in `packages/web/src/api/client.ts` and build `packages/web/src/components/IrDevicesView.tsx` (Harmony manufacturer/model search & import, command list with live "Test" button, RMT RX "Learn IR Button" flow, target BOX-3 blaster selector, and voice-shortcut toggles), wired into `App.tsx`; verify `pnpm --filter @homer/web typecheck && pnpm --filter @homer/web test` passes.
- [x] 4.2 Update `packages/web/src/components/SatellitesView.tsx` to display detected dock type, capability badges (`IR`, `Radar`, `Temp/Hum`), live AHT30/radar readings, a manual "Force IR Blaster" override toggle, and IR command choices inside the 4 Quick Tile selectors; update `ProvidersView.tsx` with the optional MQTT broker settings card; verify `pnpm --filter @homer/web build` succeeds.

## 5. ESP32-S3-BOX-3 Sensor Dock & Universal IR Firmware (`firmware/`)

- [x] 5.1 Implement `firmware/main/homer_dock.h` and `firmware/main/homer_dock.c` to safely probe the Sensor Dock I2C bus (`GPIO 41` SDA / `GPIO 40` SCL) without conflicting with BSP I2C handles, detect `AHT30` (`0x38`) and `AT581X` (`0x28`), monitor radar presence on `GPIO 21` to wake the display from ambient dim mode, and sample AHT30 temp/humidity every 30s; verify clean ESP-IDF compilation.
- [x] 5.2 Implement `firmware/main/homer_ir.h` and `firmware/main/homer_ir.c` using ESP-IDF v5 `driver/rmt_tx.h` (`GPIO 39`, dynamic carrier frequency) for `ir_send` and lazy `driver/rmt_rx.h` (`GPIO 38`, 10s timeout) for `ir_learn_start`, wired into `homer_net.c`, `homer_ui.c` (`homer_ui_wake_display()` + local temp fallback), `main.c`, and `CMakeLists.txt`; bump firmware version to `0.3.0` and verify clean compile via GitHub Actions / Docker IDF build.

## 6. End-to-End Verification & Deployment

- [x] 6.1 Run full monorepo checks (`pnpm --filter @homer/shared build && pnpm -r typecheck && pnpm -r test && pnpm -r build`) and verify the firmware + Docker image build succeeds cleanly in CI.
- [ ] 6.2 Verify on real `ESP32-S3-BOX-3` + `SENSOR` dock hardware: boot detects `dock: "sensor"` with zero SRAM/I2C errors, radar wakes dimmed screen, AHT30 reports room climate, importing a TV from Logitech Harmony Archive blasts working IR via voice, Quick Tile, and Home Assistant.
