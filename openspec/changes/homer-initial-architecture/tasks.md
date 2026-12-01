# Tasks

## 1. Monorepo & Shared Contracts

- [x] 1.1 Initialize the `pnpm` TypeScript monorepo (`pnpm-workspace.yaml`, root `package.json`, `tsconfig.base.json`, Vitest workspace setup) with `packages/shared`, `packages/bridge`, and `packages/web`, and verify `pnpm install` and `pnpm -r typecheck` succeed
- [x] 1.2 Define canonical Zod schemas and TypeScript contracts in `packages/shared` (satellite WebSocket protocol messages, Decision API request/result types, STT/TTS/HA config schemas, exposed entity models, latency traces, firmware manifest) and verify unit tests pass via `pnpm --filter @homer/shared test`

## 2. Home Assistant Bridge Integration

- [x] 2.1 Implement persistent configuration storage (`/data/config.json`) with secret redaction for API reads and automatic standalone vs. Home Assistant Add-on (`SUPERVISOR_TOKEN` / `/data/options.json`) runtime detection in `packages/bridge`, verified by unit tests
- [x] 2.2 Implement the persistent Home Assistant WebSocket client (auth, exponential reconnect, initial entity/area/state load, `state_changed` cache updates), the curated `<= 255` exposed-target catalog builder, and `call_service` execution (entity, area, brightness, temperature), verified by unit tests against a mock Home Assistant WebSocket server

## 3. Decision API Routing

- [x] 3.1 Implement the pluggable `DecisionProvider` interface, provider registry, single-round-trip decision question builder, confidence thresholding (`isCommandProbability` and `targetConfidence`), and timeout/error handling in `packages/bridge`, verified by unit tests
- [x] 3.2 Implement provider adapters for Jev (`POST /v1/systemone`), OpenAI Decisions API (`POST /v1/decisions`), Microsoft-Decision-1 (Microsoft Foundry endpoint), and OpenAI-compatible/Ollama structured-output fallback, verified by fixture-based unit tests covering request mapping and response normalization for every provider

## 4. Voice Pipeline & Bridge Server

- [x] 4.1 Implement a pure-TypeScript Wyoming TCP client (JSONL + PCM frames) supporting local `wyoming-whisper` STT and `wyoming-piper` TTS (with PCM resampling to 16 kHz mono and an in-memory LRU cache for common confirmation phrases), verified by unit tests against a mock Wyoming TCP server
- [x] 4.2 Implement streaming cloud STT (`deepgram` WebSocket streaming and `groq`/`openai-whisper` buffered fallback) and optional cloud TTS / `none` providers behind the pluggable `SttProvider` and `TtsProvider` interfaces, verified by mocked unit tests
- [x] 4.3 Implement the deterministic Dutch/English response template engine (device control confirmations and cached-state status replies) and the `VoicePipeline` orchestrator (non-blocking HA execution, parallel TTS streaming, and per-stage latency telemetry ring buffer), verified by unit tests
- [x] 4.4 Implement the Fastify HTTP and WebSocket server exposing `/ws/satellite` (BOX-3 JSON + binary PCM framing), `/ws/events` (live Web UI telemetry), `/api/health`, `/api/config`, `/api/ha/entities`, `/api/satellites`, `/api/test-command` (dry-run and live), `/api/firmware/*`, and static Web UI hosting with HA Ingress base-path support, verified by Fastify integration tests

## 5. Web Flasher & Management UI

- [x] 5.1 Scaffold the React + Vite + TypeScript Web UI in `packages/web` with relative HA Ingress-safe API/WebSocket paths, navigation shell, and live status indicators, verified by `pnpm --filter @homer/web build`
- [x] 5.2 Implement the USB Flasher & Serial Provisioning screen using `esptool-js` over Web Serial with secure-context/browser capability checks, HTTPS/`localhost` remediation guidance, firmware manifest download and progress reporting, and post-flash USB serial Wi-Fi + Bridge URL provisioning, verified by unit tests for capability checks and provisioning framing
- [x] 5.3 Implement the Providers & Settings screen (live Decision API / STT / TTS / language / threshold configuration with masked secrets), Home Assistant Entity Curation screen (`X / 255` counter and domain/entity filters), Connected Satellites view, and Interactive Test Console + Latency Diagnostics view, verified by component tests and `pnpm --filter @homer/web build`

## 6. ESP32-S3-BOX-3 Satellite Firmware

- [x] 6.1 Create the ESP-IDF C/C++ firmware project in `firmware/` targeting `esp32s3` with Espressif `espressif/esp-box-3` BSP, `espressif/esp-sr` (AFE + WakeNet wake word + VAD), NVS config persistence, and JSON-line USB serial provisioning handler, verified by valid `CMakeLists.txt` and `idf_component.yml` configuration
- [x] 6.2 Implement Wi-Fi station management, persistent WebSocket client (`/ws/satellite`), live 16 kHz PCM audio streaming, LVGL touchscreen UI (idle, listening, processing, action summary + latency, error, touch-to-talk, mute toggle), local chime + streamed TTS speaker playback, and reproducible Docker build scripts (`firmware/build.sh`, `firmware/build.ps1`) producing `firmware/dist/manifest.json` and `.bin` images, verified by compiling cleanly via the `espressif/idf` Docker image

## 7. Unified Packaging & End-to-End Verification

- [x] 7.1 Create the unified multi-stage `Dockerfile`, `docker-compose.yml`, Home Assistant Add-on manifests (`addon/config.yaml`, `addon/build.yaml`, `addon/run.sh`, `repository.yaml`), and `README.md` covering standalone Docker, HA Add-on, and Web Serial HTTPS/`localhost` flashing workflows, verified by running `docker build` and confirming the container serves `/api/health` and the Web UI
- [x] 7.2 Run full workspace verification (`pnpm -r typecheck`, `pnpm -r test`, `pnpm -r build`) including an end-to-end simulated BOX-3 satellite integration test covering streamed PCM -> mock STT -> Decision API -> mock HA service call -> deterministic reply + mock TTS -> latency trace broadcast
