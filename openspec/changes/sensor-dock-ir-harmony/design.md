# Design

## Context

See `proposal.md` for motivation and capability boundaries.

Key architectural constraints from the existing Homer codebase:
- **ESP32-S3-BOX-3 memory & bus layout**: The BOX-3 has 16 MB Octal PSRAM and constrained internal DMA SRAM (shared by Wi-Fi, LVGL, ESP-SR AFE, and TFLM). The `ESP32-S3-BOX-3-SENSOR` dock exposes a dedicated secondary I2C bus on `GPIO 41` (SDA) / `GPIO 40` (SCL) hosting `AHT30` (`0x38`) and `AT581X` radar (`0x28`, motion interrupt on `GPIO 21`), plus IR TX on `GPIO 39` and IR RX on `GPIO 38`.
- **Existing `v0.2.x` Bridge <-> Satellite WebSocket protocol**: `/ws/satellite` carries JSON control frames and binary PCM/TFLite frames; `SatelliteHub` tracks `SatelliteInfo` per connected device and pushes `dashboard_state` every 30s and on HA state changes.
- **System One Decision API limit**: Target choices are capped at 255 (`254` entities + `"none"`), and actions are evaluated in a single ~140 ms parallel question batch (`packages/bridge/src/decision/types.ts`).
- **Docker image footprint**: Homer runs as a lightweight Node 22 container on Unraid (`ghcr.io/sjroesink/homer:latest`) and HA Add-on; bundling the ~800 MB Harmony archive would bloat images unnecessarily.

## Goals / Non-Goals

**Goals:**
- Auto-detect `ESP32-S3-BOX-3-SENSOR` dock hardware reliably at boot without breaking standard docks or standalone BOX-3 units.
- Keep ESP32 firmware protocol-agnostic for IR (single universal RMT TX/RX driver accepting raw carrier frequency + microsecond timings).
- Support offline IR operation once a Harmony device is imported into `/data/ir-devices.json`.
- Unify voice (Decision API), BOX-3 Quick Tiles, REST API, and optional Home Assistant MQTT Auto-Discovery through one `IrExecutionService`.
- Keep internal SRAM impact minimal on ESP32-S3 by allocating RMT/sensor buffers cleanly and avoiding heavy extra tasks.

**Non-Goals:**
- Bundling or mirroring the full 800 MB Logitech Harmony archive inside Homer's Docker image.
- Tracking stateful TV power/volume in software via complex state machines (IR is inherently one-way; discrete `PowerOn`/`PowerOff` codes are preferred when present in Harmony, with `PowerToggle` fallback).
- Adding a dedicated full-screen multi-page TV D-pad remote to the 320×240 BOX-3 UI in this initial iteration (Quick Tiles cover instant tap actions; a dedicated remote page can be added later if desired).
- Implementing custom ESP-IDF third-party components for all 684 IR protocols.

## Decisions

### 1. Dock Auto-Detection via Secondary I2C Probe (`GPIO 41/40`)
- **Decision**: Create `firmware/main/homer_dock.c` using ESP-IDF's `driver/i2c_master.h` on `I2C_NUM_1` (`GPIO 41` SDA, `GPIO 40` SCL, 100 kHz — note: check BSP's internal I2C bus port `I2C_NUM_0` on GPIO 8/18 so there is zero bus conflict, and note that `esp-box-3` BSP already logs GPIO 41/40 initialization if sensor bus is enabled; reuse or claim cleanly without double-install!). Probe `0x38` (AHT30) and `0x28` (AT581X) with short 50 ms timeouts.
- **Rationale**: Standard docks and brackets have no devices on `0x38`/`0x28`, making I2C ACK a zero-false-positive fingerprint for the Sensor Dock.
- **Fallback**: Allow a per-satellite `forceIrTx` override stored in Bridge config for users who wire an external IR emitter to `GPIO 39` on the standard Pmod dock.
- **Alternatives considered**: Hardcoding IR enabled on all BOX-3s (rejected: clutters UI when using multiple docks and hides which satellites actually have blasters).

### 2. Universal Bridge-Side Pronto Hex Conversion + ESP32 RMT TX/RX
- **Decision**: Parse Harmony Pronto Hex (`0000 <freqWord> <oncePairs> <repeatPairs> <pairs...>`) in `@homer/bridge` (`packages/bridge/src/ir/pronto.ts`) into `{ carrierHz: number, timingsUs: number[], repeats: number }`. Send JSON `ir_send` over `/ws/satellite`. On ESP32 (`firmware/main/homer_ir.c`), use ESP-IDF v5 `driver/rmt_tx.h` (`rmt_new_tx_channel` on `GPIO 39`, `rmt_apply_carrier` at `carrierHz`, 33% duty cycle, `rmt_new_copy_encoder`) to transmit arbitrary pulse sequences, and `driver/rmt_rx.h` on `GPIO 38` for 10s learn mode.
- **Rationale**: Eliminates 684 protocol encoders on the microcontroller, guarantees compatibility with 99.98% of Harmony's 13.37M commands plus learned raw remotes, and keeps firmware flash/RAM tiny.
- **RC5/RC6 Toggle-Bit Consideration**: Harmony exports Pronto with toggle bit = `0`. For standard TV commands (Power, Volume, Mute, Inputs) single presses work cleanly; repeating the exact same key on strict RC5 Philips TVs can optionally send an alternate learned code or short inter-frame gap, documented as a known limitation.

### 3. On-Demand GitHub Raw Harmony Archive Client with Local Caching
- **Decision**: `@homer/bridge` fetches `https://raw.githubusercontent.com/pickysysadmin/logitech-harmony-ir-archive/main/index.json` (304 KB) on first search and caches it in `/data/harmony-cache/index.json` (24h TTL). Selecting a manufacturer lists models via GitHub Trees/Contents API or cached manufacturer index; importing a model downloads only `devices/<Manufacturer>/<Model>.json` and `codesets/<xx>/<hash>.json` (~10 KB total) and stores the selected commands permanently in `/data/ir-devices.json`.
- **Rationale**: Keeps Homer Docker image <420 MB, gives instant access to 278,220 devices, and makes all imported remotes 100% offline-resilient.
- **Alternatives considered**: Bundling SQLite/compressed archive in image (rejected: +800 MB image size and slow Watchtower pulls).

### 4. Decision API Integration (`ir.*` Virtual Targets + Media Actions)
- **Decision**:
  - Extend `DecisionActionSchema` with `volume_up`, `volume_down`, and `mute` (13 total actions).
  - Append each voice-enabled IR device to the Decision API target list as `id: "ir.<slug>"` (`domain: "ir_device"`, `description: "<name> (<area>, IR <category>: power/volume/mute)"`).
  - Optionally append individual command shortcuts marked `exposeToVoice: true` as `id: "ir_cmd.<slug>.<cmd>"` (`action: activate`).
  - In `VoicePipeline`, when `targetId` starts with `ir.` or `ir_cmd.`, dispatch to `IrExecutionService` instead of `HomeAssistantClient.callService`, mapping:
    - `turn_on` -> `PowerOn` (fallback `PowerToggle`)
    - `turn_off` -> `PowerOff` (fallback `PowerToggle`)
    - `toggle` -> `PowerToggle`
    - `volume_up` -> `VolumeUp` (`repeats: device.volumeStepRepeats ?? 3`)
    - `volume_down` -> `VolumeDown` (`repeats: device.volumeStepRepeats ?? 3`)
    - `mute` -> `Mute`
- **Rationale**: Uses only 1 target slot per TV/soundbar, preserves ~140 ms single-call Decision API latency, and works identically across Jev, OpenAI Decisions, Microsoft-Decision-1, and Ollama.

### 5. Dual Home Assistant Integration: Always-On REST + Optional MQTT Auto-Discovery
- **Decision**:
  - Always expose `/api/ir/devices`, `/api/ir/send`, `/api/ir/harmony/*`, and `/api/ir/learn`.
  - Add optional `mqtt: { enabled, url, username, password, discoveryPrefix }` in `HomerConfigSchema` and a `MqttDiscoveryBridge` (`packages/bridge/src/mqtt/bridge.ts`) using `mqtt` (MQTT.js).
  - When enabled, publish retained HA MQTT Discovery configs:
    - Per IR command: `<prefix>/button/homer_ir_<dev>_<cmd>/config` (grouped under an HA Device per IR appliance).
    - Per Sensor Dock satellite: `<prefix>/sensor/homer_<sat>_temp/config`, `humidity`, and `<prefix>/binary_sensor/homer_<sat>_radar/config` (grouped under the BOX-3 satellite HA Device).
  - Subscribe to `homer/ir/<dev>/<cmd>/set` -> dispatch to `IrExecutionService`.
- **Rationale**: Zero-YAML native HA entities for users running Mosquitto (e.g. alongside Zigbee2MQTT), while keeping standalone zero-dependency REST control working out of the box.

### 6. Sensor Dock Radar Wake & AHT30 Sampling on Firmware
- **Decision**: Poll `GPIO 21` (AT581X radar output) and sample `AHT30` every 30s inside a lightweight 250 ms FreeRTOS timer/task (or piggyback on an existing low-priority telemetry task with 3 KB stack, zero impact on audio core). On radar rising edge, call `homer_ui_wake_display()` directly and send `sensor_telemetry` over WebSocket. On AHT30 reading, update local fallback temp in `homer_ui` (used only when Bridge `dashboard_state.tempText` is empty) and send `sensor_telemetry`.
- **Rationale**: Instant (<100 ms) local screen wake even if Wi-Fi is temporarily offline, plus live room climate & occupancy in both Homer and Home Assistant.

## Risks / Trade-offs

- **I2C bus contention with `esp-box-3` BSP** → `esp-box-3` BSP v3 already initializes the codec/touch I2C bus (`GPIO 8/18`) and may configure `GPIO 41/40` on boot (observed in serial logs: `GPIO[41]` and `GPIO[40]` open-drain init). Mitigation: inspect BSP's `bsp_i2c_get_handle()` / `BSP_I2C_NUM` during implementation so `homer_dock.c` attaches cleanly without `i2c_new_master_bus` port collision.
- **ESP32-S3 internal SRAM pressure** → Adding RMT TX/RX and I2C sensor code must not regress `esp_wifi_init` internal SRAM headroom. Mitigation: initialize RMT RX channel lazily ONLY during active 10s learn sessions and delete it immediately after; keep RMT TX symbol buffer small (PSRAM or short static buffer) and retain the `v0.2.2` PSRAM/Wi-Fi tuning (`CONFIG_SPIRAM_TRY_ALLOCATE_WIFI_LWIP=y`, `CONFIG_ESP_WIFI_RX_BA_WIN=6`).
- **GitHub API rate limits when browsing Harmony models** → Unauthenticated GitHub REST API is limited to 60 req/hr, while `raw.githubusercontent.com` is effectively unlimited. Mitigation: use `raw.githubusercontent.com` for `index.json`, `devices/*.json`, and `codesets/*.json`, and cache fetched lists in `/data/harmony-cache/` (optionally using a GitHub token header only if configured).
- **Line-of-sight & RC5 toggle bits** → IR requires optical path (direct or bounced) and Harmony's fixed toggle-bit=0 can affect double-presses on some Philips RC5 devices. Mitigation: surface a live "Test" button during setup and provide IR Learn (`GPIO 38`) as an immediate escape hatch.
- **MQTT broker credentials security** → Stored in `config.json` with `0600` permissions and redacted via `maskSecret()` in `getPublicConfig()`, matching existing API key handling.

## Migration Plan

- Purely additive to existing Homer configs (`ir`, `mqtt`, and `capabilities` default cleanly when absent in existing `/data/config.json`).
- Satellites running older firmware (`<0.3.0`) connect normally with `dock: "unknown"` and `irTx: false`; no breaking protocol changes.
- Rollback: disabling MQTT or removing `/data/ir-devices.json` cleanly reverts to standard voice + Home Assistant behavior.
