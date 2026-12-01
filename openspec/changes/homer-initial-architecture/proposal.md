# Proposal

## Why

Turning an ESP32-S3-BOX-3 into a Home Assistant voice assistant today either requires manual firmware compilation or relies on chat-oriented LLM conversation agents that introduce seconds of latency just to switch a light or query a sensor. Homer introduces a browser-flashable, ultra-low-latency voice assistant architecture powered by pluggable "System One" Decision APIs (including Jev) so users can flash a BOX-3 over USB, switch decision providers live, and control Home Assistant devices with sub-second responsiveness.

## What Changes

- Introduce a TypeScript monorepo (`bridge/`, `web/`) alongside an ESP-IDF C/C++ firmware project (`firmware/`) and unified container packaging (`docker/`, `addon/`).
- Build a custom thin ESP-IDF satellite firmware for the ESP32-S3-BOX-3 (`esp-box` BSP + ESP-SR) that handles on-device wake word, acoustic front-end / VAD, live WebSocket PCM audio streaming, instant touchscreen + chime feedback, TTS audio playback, and Web Serial provisioning — distributed as a precompiled binary.
- Build a React/Vite Web UI enabling one-click USB flashing over Web Serial (`esptool-js`), Wi-Fi and bridge URL provisioning, live configuration and switching of Decision API, STT, and TTS providers, Home Assistant entity exposure filtering, and real-time per-stage latency telemetry.
- Build a Node.js/Fastify Homer Bridge supporting pluggable streaming STT (both streaming cloud providers and local Wyoming/Whisper for NUC/local deployments), single-round-trip Decision API routing (targeting Jev, OpenAI Decisions API, Microsoft-Decision-1, and an optional OpenAI-compatible/Ollama adapter), deterministic confirmation/status response templates, and short TTS feedback (e.g., local Wyoming/Piper).
- Support both standalone Docker deployment (HA URL + Long-Lived Access Token) and Home Assistant Add-on deployment (Supervisor API) from a single Docker image, maintaining a warm Home Assistant WebSocket entity, area, and state cache.

## Capabilities

### New Capabilities
- `box3-satellite-firmware`: Precompiled ESP-IDF satellite firmware for ESP32-S3-BOX-3 providing on-device wake word/VAD, live WebSocket audio streaming, instant screen/chime + TTS playback, and Web Serial configuration provisioning.
- `web-flasher-ui`: Browser-based Web UI for Web Serial USB flashing, device provisioning, live Decision API / STT / TTS configuration, HA entity curation, interactive command testing, and latency diagnostics.
- `decision-api-routing`: Pluggable Decision API abstraction mapping transcribed speech and cached Home Assistant context to typed device-control actions or status queries in a single low-latency call across providers including Jev, OpenAI Decisions API, and Microsoft-Decision-1.
- `voice-pipeline`: Real-time streaming voice pipeline orchestrating BOX-3 audio streams, pluggable STT (cloud streaming and local Wyoming/Whisper), Decision API invocation, parallel Home Assistant execution, deterministic response templates, and short TTS playback.
- `ha-bridge-integration`: Dual-mode Home Assistant integration (standalone and HA Add-on from one Docker image) with a warm WebSocket entity/area/state cache filtered to stay fast and within Decision API choice limits.

### Modified Capabilities
<!-- None: greenfield project with no existing specs. -->

## Impact

- **Repository & Build**: Introduces a greenfield TypeScript monorepo (`bridge/`, `web/`, shared types), an ESP-IDF firmware build producing precompiled `.bin` artifacts for the ESP32-S3-BOX-3, and a unified multi-mode Dockerfile + Home Assistant Add-on manifest.
- **External APIs & Protocols**: Integrates Home Assistant WebSocket / REST / Supervisor APIs, Web Serial (`esptool-js` / Improv-style provisioning), Wyoming TCP protocol (local Whisper/Piper), streaming cloud STT APIs, and Decision API endpoints (Jev `/v1/systemone`, OpenAI Decisions `/v1/decisions`, Microsoft-Decision-1).
- **Open Design Items to Finalize in `design.md` & `specs/`**:
  - Confirm initial v1 Decision API provider shortlist, default TTS provider (Wyoming/Piper), and supported UI/template languages (Dutch + English).
  - Finalize wake-word approach on BOX-3 (ESP-SR built-in WakeNet vs. custom Dutch wake word).
  - Define Web Serial HTTPS / `localhost` fallback workflow when running as a Home Assistant Add-on over local HTTP.
