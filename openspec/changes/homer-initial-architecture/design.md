# Design

## Context

See `proposal.md` for motivation and scope. Homer is a greenfield project targeting an **ESP32-S3-BOX-3** hardware satellite (dual-core ESP32-S3, 16 MB Flash, 16 MB Octal PSRAM, ES8311 DAC, ES7210 dual-mic ADC, 2.4" 320x240 IPS touchscreen) paired with a Home Assistant instance running on a local NUC (or similar host).

Key environmental constraints shaping the architecture:
- **Browser flashing constraint**: Web Serial (`navigator.serial`) only operates in Chromium-based browsers on secure contexts (`https://...` or `http://localhost`).
- **Decision API cardinality constraint**: System-One Decision APIs such as Jev accept up to 255 options per `choice` question; large Home Assistant installations must be filtered into a compact curated catalog.
- **Toolchain**: Development host has Node.js 22, pnpm 10, and Docker 29, allowing reproducible ESP-IDF firmware compilation inside `espressif/idf` Docker containers without requiring local ESP-IDF installation on the host.

## Goals / Non-Goals

**Goals:**
- Achieve sub-500 ms perceived actuation latency (end-of-speech to Home Assistant service call + BOX-3 visual/chime feedback) using live audio streaming and single-round-trip Decision API evaluation.
- Deliver a zero-compilation flashing & provisioning experience for ESP32-S3-BOX-3 directly from the Homer Web UI.
- Support live hot-swapping between Decision API providers (Jev, OpenAI Decisions API, Microsoft-Decision-1, and OpenAI-compatible/Ollama fallback), STT providers (streaming cloud + local Wyoming/Whisper), and TTS providers (local Wyoming/Piper + optional cloud) without reflashing the satellite.
- Package Bridge, Web UI, and precompiled BOX-3 firmware into a single Docker image usable both standalone and as a Home Assistant Add-on.

**Non-Goals:**
- Open-ended conversational chat, multi-turn LLM reasoning, or web search (Homer uses deterministic System-One decisions and templates, not chat prose).
- Supporting arbitrary ESPHome YAML compilation in the browser or non-ESP32-S3-BOX-3 boards in v1.
- Full replacement of Home Assistant's native Assist pipeline or exposing Homer as a HACS custom integration in v1.

## Decisions

### 1. Monorepo Layout & Shared Types (`pnpm` Workspaces)
- **Decision**: Organize the repository as a `pnpm` TypeScript monorepo alongside the ESP-IDF firmware and container packaging:
  - `packages/shared/` — canonical Zod schemas & TypeScript types (satellite WebSocket protocol messages, Decision API request/response contracts, provider configs, latency trace objects, firmware manifest).
  - `packages/bridge/` — Node.js 22 + Fastify + `@fastify/websocket` backend serving the satellite WS endpoint, HA WebSocket client, STT/Decision/TTS pipeline, REST + live event API, static Web UI assets, and precompiled firmware binaries.
  - `packages/web/` — React 19 + Vite + TypeScript Web UI using `esptool-js` for Web Serial flashing.
  - `firmware/` — ESP-IDF v5.3+ C/C++ project built on Espressif's `esp-box` BSP and `esp-sr`, compiled via a reproducible Docker build script (`firmware/build.sh` / `Dockerfile` firmware stage) into `firmware/dist/` (`manifest.json` + merged/partition `.bin` files).
  - `addon/` + `Dockerfile` — Home Assistant Add-on `config.yaml` / `run.sh` wrapper sharing the exact same runtime image as standalone Docker.
- **Alternatives considered**: Python FastAPI backend + TS frontend. Rejected to keep Web Serial tooling, WebSocket audio routing, and Decision API adapters in one strongly typed language with a smaller container footprint.

### 2. Custom ESP-IDF Firmware & BOX-3 Satellite WebSocket Protocol
- **Decision**: Build thin custom firmware on Espressif's official `espressif/esp-box-3` BSP + `esp-sr` (AFE with AEC/NS/VAD + WakeNet) rather than ESPHome.
  - **Wake word**: Start with ESP-SR built-in WakeNet (`wn9_hiesp` / "Hi ESP") for reliable out-of-the-box v1 detection, structured cleanly behind a wake-word config macro so a custom wake-word model (e.g., microWakeWord "Hey Homer") can be swapped in later without changing the protocol.
  - **Provisioning**: Expose a lightweight JSON-line USB serial provisioning protocol (and optional Improv Serial framing) on boot/command to persist `wifi_ssid`, `wifi_pass`, `bridge_ws_url`, `device_name`, and `device_token` in ESP32 NVS (`homer_cfg` namespace).
  - **Transport protocol (`ws://<bridge>/ws/satellite`)**:
    - Text frames (JSON): `hello` (deviceId, firmwareVersion, capabilities), `wake` (turnId, sampleRate: 16000), `eos` (turnId), `ui_state` (`idle | listening | processing | success | error`, title, subtitle, latencyMs), `tts_start` / `tts_end`, `ping`/`pong`.
    - Binary frames: raw 16 kHz, 16-bit mono signed PCM (20 ms = 640 bytes per frame) uplink from BOX-3 mic during active turn, and downlink from Bridge during TTS playback.
- **Alternatives considered**: ESPHome `voice_assistant` with Homer acting as an ESPHome Native API client. Rejected because ESPHome's voice component is tightly coupled to HA's Assist pipeline events and harder to customize for instant latency cards and direct streaming tweaks.

### 3. Single-Round-Trip Decision API Abstraction
- **Decision**: Define a uniform `DecisionProvider` interface accepting `{ transcript, language, targets: ExposedTarget[], timeoutMs }` and returning a normalized `DecisionResult`:
  - `isCommandProbability` (`0..1`), `intentType` (`control | status_query | none`), `targetId` (e.g., `light.woonkamer_staande_lamp` or `area:woonkamer`), `action` (`turn_on | turn_off | toggle | set_level | set_temperature | open | close | activate | query_state | none`), `level` (optional `0..10` normalized score mapped to `%` or temperature delta), `confidence` (`0..1`), `rawLatencyMs`, `providerId`.
- **v1 Provider Adapters**:
  1. **Jev (TypeSafe AI)** (`POST https://api.typesafe.ai/v1/systemone` or configurable base URL): maps directly to a single request with 4 questions (`is_command: noul`, `intent: choice`, `target: choice` up to 255 entries, `action: choice`, `level: score` 0–10).
  2. **OpenAI Decisions API** (`POST https://api.openai.com/v1/decisions`, e.g., `gpt-6-luna`): maps the same structured questions into OpenAI's Decisions payload, taking advantage of prompt caching on the stable entity catalog.
  3. **Microsoft-Decision-1** (configurable Microsoft Foundry / Azure endpoint + API key): maps the same question set to Microsoft Foundry's decision inference endpoint.
  4. **OpenAI-compatible / Ollama Fallback** (configurable base URL + model, e.g., local Ollama on NUC or Groq): uses JSON Schema structured outputs (`response_format`) to emulate the exact `DecisionResult` contract for local-only testing or benchmarking.
- **Guardrails**: Configurable thresholds (default `isCommandProbability >= 0.65`, `targetConfidence >= 0.70`, request timeout `3000 ms`).

### 4. Pluggable Streaming STT, Deterministic Templates & Short TTS
- **Decision**: Keep all three stages modular behind clean interfaces:
  - **STT (`SttProvider`)**:
    - `wyoming`: Pure TypeScript TCP client implementing the lightweight Wyoming protocol (JSONL header + raw PCM audio-chunk payload) to talk directly to local `wyoming-whisper` / Faster-Whisper on the NUC with zero Python runtime dependency.
    - `deepgram`: Streaming WebSocket (`wss://api.deepgram.com/v1/listen?encoding=linear16&sample_rate=16000&language=...`) forwarding live PCM frames as they arrive from the BOX-3 for lowest possible end-to-end latency.
    - `openai-whisper` / `groq`: Fast buffered WAV upload adapter as an additional cloud option.
  - **Deterministic Response Engine**: Maps `(intentType, target, action, level, liveHaState, language)` directly to concise NL/EN templates (e.g., `"Woonkamer lamp staat aan"`, `"De achterdeur is dicht"`, `"In de woonkamer is het 20,5 graden"`). Zero generative LLM calls.
  - **TTS (`TtsProvider`)**:
    - `wyoming-piper` (default): Pure TypeScript Wyoming TCP client streaming synthesized PCM from local Piper on the NUC back to the BOX-3 (resampled/normalized to 16 kHz mono 16-bit PCM) with an in-memory LRU cache for common short confirmation phrases.
    - `none` (chime + screen only) and optional cloud TTS adapter (OpenAI TTS) selectable in Web UI.
- **Non-blocking Execution**: For `control` intents, HA `call_service` fires immediately; once acknowledged (~10–30 ms), `ui_state: success` goes to the BOX-3 immediately while TTS synthesis runs in parallel and streams audio as soon as bytes arrive.

### 5. Dual-Mode Home Assistant Integration & Entity Curation
- **Decision**: Auto-detect runtime environment at Bridge startup:
  - If `process.env.SUPERVISOR_TOKEN` is set → **HA Add-on mode**: connect to `ws://supervisor/core/websocket` using `SUPERVISOR_TOKEN`, read options from `/data/options.json` if present, persist Homer config under `/data/homer-config.json`, and support HA Ingress base path (`X-Ingress-Path`).
  - Otherwise → **Standalone mode**: use configured `HA_URL` + `HA_TOKEN` (from env or persisted config in `/data/homer-config.json` / `./data/homer-config.json`).
- **Warm Cache**: On WebSocket auth success, fetch `get_states`, `config/entity_registry/list`, `config/area_registry/list`, and `homeassistant/expose_entity/list` (where available), then `subscribe_events` (`state_changed`, `entity_registry_updated`, `area_registry_updated`).
- **255-Target Curated Catalog**: Prioritize controllable domains (`light`, `switch`, `cover`, `climate`, `fan`, `media_player`, `scene`, `script`, `lock`) + areas + explicitly exposed/selected status sensors (`binary_sensor`, `sensor`), applying user include/exclude overrides from the Web UI and capping at `<= 255` items.

### 6. Configuration Persistence, Security & Web Serial HTTPS Handling
- **Decision**:
  - Store settings (provider selections, encrypted/restricted-permission JSON file for API keys, entity filters, thresholds) in a single persistent data volume (`/data/config.json`). Never return raw API keys in `GET /api/config` responses (return `hasApiKey: true` + masked suffix only).
  - For **Web Serial over HTTP**: The Web UI checks `window.isSecureContext && 'serial' in navigator`. When accessed via non-HTTPS HA Ingress (`http://homeassistant.local:8123`), the Flash tab clearly explains the browser security rule and offers (a) opening Homer directly over HTTPS (optional self-signed TLS listener port or reverse proxy) or (b) running the standalone flasher on `http://localhost` pointing the provisioned Bridge URL at the NUC's HA Add-on WebSocket endpoint.

## Risks / Trade-offs

- **[ESP-IDF firmware compilation complexity / board revision quirks (BOX-3 vs BOX-3B)]** → Use Espressif's official `espressif/esp-box-3` component registry BSP inside a pinned `espressif/idf` Docker image, and include a clear hardware validation checklist + serial log viewer in the Web UI.
- **[Evolving Decision API schemas across Jev, OpenAI Decisions, and Microsoft-Decision-1]** → Isolate every provider behind strict adapter modules with configurable base URLs, model names, custom headers, and unit tests against recorded fixture payloads so endpoint tweaks require localized adapter changes only.
- **[Web Serial blocked under plain-HTTP Home Assistant Ingress]** → Detect insecure context upfront in the UI, support direct TLS/localhost access for flashing, and allow provisioning any target Bridge WebSocket URL from a local laptop browser.
- **[TTS playback latency or Piper voice sample-rate mismatch (e.g., 22050 Hz vs 16000 Hz)]** → Perform lightweight linear resampling to 16 kHz mono PCM in the Bridge before streaming to the BOX-3, execute HA actions before waiting for TTS, and cache frequent confirmation phrases in memory.
- **[Large HA installs exceeding 255 exposed targets]** → Default to controllable domains + areas + Assist-exposed entities with explicit Web UI curation and a live `X / 255` counter.

## Migration Plan

Greenfield deployment — no existing data migration required.
1. **Local / Standalone**: Run `docker compose up` (or `pnpm dev` during development), open `http://localhost:3000`, connect HA URL + token, configure Decision API + STT/TTS, test commands in the Test Console, then plug in the ESP32-S3-BOX-3 via USB-C to flash and provision.
2. **Home Assistant Add-on**: Add the repository to Home Assistant Add-on Store, install and start Homer (auto-connects via Supervisor API), configure Decision API + Wyoming Whisper/Piper endpoints on the NUC, and flash/provision the BOX-3 over HTTPS or localhost.
3. **Rollback**: Stop/uninstall the container or add-on; the ESP32-S3-BOX-3 can always be reflashed with stock ESPHome or Espressif firmware via USB Web Serial.
