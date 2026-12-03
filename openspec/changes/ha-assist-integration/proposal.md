# Proposal

## Why

When Homer runs as a Home Assistant App (Add-on), users already configure their preferred Speech-to-Text (STT) and Text-to-Speech (TTS) engines—such as Home Assistant Cloud STT and Dutch neural voices like *Colette*—centrally in Home Assistant's Voice Assistants (Assist) settings. Requiring users to separately configure Wyoming/Whisper/Piper inside Homer duplicates configuration, prevents ESP32-S3-BOX-3 satellites from using Home Assistant's chosen STT/TTS engines, and leaves `custom_components/homer` unconfigured unless installed manually.

## What Changes

- **Home Assistant Assist Voice Pipeline (`ha-assist` STT/TTS & Full Delegation)**:
  - Add Home Assistant WebSocket support for `assist_pipeline/pipeline/list` and `assist_pipeline/run` (both binary audio streaming and stage events `run-start`, `stt-end`, `intent-end`, `tts-end`, `error`, `run-end`).
  - Support two BOX-3 execution modes in Home Assistant Assist mode:
    1. **Hybrid (default)**: uses the selected Home Assistant Assist pipeline for STT (`stt -> stt`) and TTS (`tts -> tts`) while Homer executes its low-latency Decision API, IR blaster, and pre-TTS immediate display/chime feedback directly.
    2. **Full HA Assist (`stt -> tts`)**: delegates the entire voice turn through Home Assistant's selected Assist pipeline (including whichever Conversation Agent—Homer, Home Assistant, or third-party—is configured in HA), while still surfacing live STT transcripts and pre-TTS feedback on the BOX-3 screen.
  - Decode any audio format returned by Home Assistant TTS (WAV directly in Node.js; MP3/OGG/FLAC/etc. via `ffmpeg` bundled in the runtime Docker image) into 16 kHz 16-bit mono PCM for BOX-3 playback with zero firmware changes.
- **Mode-Aware Providers UI & Simplified Add-on Config**:
  - In `ha-addon` runtime mode (`SUPERVISOR_TOKEN` present), hide the standalone Speech-to-Text and Text-to-Speech provider cards in Homer's Web UI and replace them with a single **Home Assistant Assist** card showing live HA Assist pipelines, selected pipeline summary (STT / Conversation Agent / TTS voice), and Hybrid vs. Full HA Assist mode selection.
  - In `standalone` runtime mode, keep the existing manual STT/TTS provider configuration intact (while optionally also allowing `ha-assist` when connected to Home Assistant).
  - Clean up `addon/config.yaml` to remove mandatory manual `wyoming_stt_*` / `wyoming_tts_*` options and add `map: [homeassistant_config:rw]` so the Add-on can manage the companion integration.
- **One-Click Homer Conversation Agent Installation**:
  - Bundle `custom_components/homer` into the Homer Docker image and expose bridge API endpoints (`GET /api/ha/integration/status`, `POST /api/ha/integration/install`) that check `/config/custom_components/homer` (installed/outdated/missing) and install or update it in one click from the **Home Assistant Assist** UI card, while keeping HACS installation fully supported.

## Capabilities

### New Capabilities

- `ha-assist-voice-pipeline`: Running ESP32-S3-BOX-3 voice turns against Home Assistant's Assist Pipeline WebSocket API (`assist_pipeline/pipeline/list` and `assist_pipeline/run`) in Hybrid (HA STT + Homer Decision API + HA TTS) or Full HA Assist (`stt -> tts`) mode, with universal audio decoding to 16 kHz mono PCM and automatic UI hiding of standalone STT/TTS settings in `ha-addon` mode.
- `ha-conversation-agent-setup`: Inspecting and installing/updating the bundled `custom_components/homer` Home Assistant Conversation Agent integration into `/config/custom_components/homer` from the Homer App UI so users can select **Homer** in Home Assistant's Voice Assistants dropdown with minimal friction.

### Modified Capabilities

<!-- None: no existing durable specs exist under openspec/specs/. -->

## Impact

- **`@homer/shared`** (`packages/shared/src/config.ts`, `packages/shared/src/schemas.test.ts`): add `"ha-assist"` to `SttProviderIdSchema` and `TtsProviderIdSchema`, add `haAssist` configuration (`pipelineId`, `executionMode: "hybrid" | "full-assist"`), and update `PublicHomerConfig`.
- **`@homer/bridge`** (`packages/bridge/src/ha/client.ts`, `packages/bridge/src/voice/ha-assist.ts`, `packages/bridge/src/voice/audio-decode.ts`, `packages/bridge/src/satellite-hub.ts`, `packages/bridge/src/config/store.ts`, `packages/bridge/src/server.ts`, `packages/bridge/src/ha/integration-installer.ts`): HA Assist pipeline listing/execution, binary WS audio streaming, universal TTS audio decoding, `ha-addon` default switching, and `/api/ha/assist/pipelines` + `/api/ha/integration/{status,install}` endpoints.
- **`@homer/web`** (`packages/web/src/api/client.ts`, `packages/web/src/components/ProvidersView.tsx`): hide standalone STT/TTS cards in `ha-addon` mode and render the **Home Assistant Assist** card with pipeline selector, mode toggle, and 1-click integration installer.
- **Docker & Add-on Packaging** (`Dockerfile`, `addon/config.yaml`, `addon/DOCS.md`, `addon/CHANGELOG.md`, `custom_components/homer/`): install `ffmpeg` in runtime image, bundle `custom_components/homer`, add `homeassistant_config:rw` mapping, and bump version on release.
- **Firmware**: No ESP32-S3-BOX-3 firmware changes required (`v0.3.4` continues working unchanged).
