# Homer — Fast Decision API Voice Assistant for ESP32-S3-BOX-3

Homer turns an **ESP32-S3-BOX-3** into an ultra-low-latency voice assistant for **Home Assistant** powered by pluggable **"System One" Decision APIs** (including **Jev**, **OpenAI Decisions API**, **Microsoft-Decision-1**, and **OpenAI-compatible / Ollama**).

## Architecture

- **`firmware/`** — Precompiled ESP-IDF (`esp-box-3` BSP + `esp-sr` AFE/WakeNet/VAD) thin satellite firmware streaming live 16 kHz PCM audio over WebSocket and displaying instant touchscreen feedback + chime + short TTS playback.
- **`packages/bridge/`** — Node.js + Fastify + TypeScript bridge with dual-mode Home Assistant WebSocket integration (standalone & HA Add-on), warm entity/area/state cache (`<= 255` curated targets), pluggable STT (local Wyoming/Whisper + Deepgram streaming + Groq/OpenAI Whisper), pluggable Decision APIs, deterministic NL/EN response templates, and pluggable TTS (local Wyoming/Piper + OpenAI TTS + chime-only).
- **`packages/web/`** — React + Vite + TypeScript Web UI for 1-click USB flashing (`esptool-js` over Web Serial), USB Wi-Fi/Bridge provisioning, live provider switching, Home Assistant entity curation (`X / 255`), interactive test console, and per-stage latency telemetry.

## Quick Start (Standalone Docker)

1. Build the precompiled ESP32-S3-BOX-3 firmware (requires Docker):
   ```powershell
   .\firmware\build.ps1
   # or on Linux/macOS:
   ./firmware/build.sh
   ```
2. Start Homer:
   ```bash
   docker compose up --build
   ```
3. Open `http://localhost:3000` in Chrome or Edge:
   - Configure your Home Assistant URL + Long-Lived Access Token and Decision API key (e.g., **Jev**) in **Providers & Settings**.
   - Test commands in **Test & Latency**.
   - Plug in your **ESP32-S3-BOX-3** over USB-C and use **USB Flasher** to flash and provision Wi-Fi + Bridge URL.

## Home Assistant Add-on Deployment

1. Add this repository as a custom Home Assistant Add-on repository (`repository.yaml` + `addon/`).
2. Install and start **Homer Voice Bridge** (auto-connects to Home Assistant via `SUPERVISOR_TOKEN` and integrates cleanly with local Wyoming Whisper/Piper add-ons on your NUC).

### Note on Web Serial Flashing & HTTPS

Chromium browsers only allow **Web Serial** (`navigator.serial`) on `https://...` or `http://localhost`.
If you access Home Assistant over plain HTTP (e.g., `http://homeassistant.local:8123`), either:
- Access Homer over **HTTPS** (reverse proxy / Nabu Casa), **or**
- Run Homer temporarily on your laptop (`docker compose up` -> `http://localhost:3000`) to flash via USB-C and set the **Homer Bridge WebSocket URL** in Step 2 of the flasher to your Home Assistant NUC's address (e.g., `ws://<nuc-ip>:3000/ws/satellite`).

## Development

```bash
pnpm install
pnpm -r typecheck
pnpm -r test
pnpm -r build
```
