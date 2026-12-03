# Design

## Context

See `proposal.md` for motivation. Currently, Homer's `HomeAssistantClient` maintains an authenticated WebSocket connection (`ws://supervisor/core/websocket` in `ha-addon` mode, or `ws://<ha>/api/websocket` standalone) that only sends request/response commands and `subscribe_events` subscriptions. Satellite turns in `SatelliteHub` always open a configured `SttProvider` (`wyoming`, `deepgram`, `groq`, `openai-whisper`), run `VoicePipeline.processTextCommand()`, and synthesize via a `TtsProvider` (`wyoming-piper`, `openai-tts`, `none`). Meanwhile, `custom_components/homer` already exists in the repository and calls `POST /api/assist`, but is not bundled into the Docker image or installable from the Add-on UI.

## Goals / Non-Goals

**Goals:**
- Use Home Assistant's native `assist_pipeline/pipeline/list` and `assist_pipeline/run` WebSocket API over the existing `HomeAssistantClient` connection.
- Support both **Hybrid** (`stt -> stt` + Homer Decision API + `tts -> tts`, default in `ha-addon` mode) and **Full HA Assist** (`stt -> tts`) execution modes without changing ESP32-S3-BOX-3 firmware.
- Decode any HA TTS audio response (WAV, MP3, OGG, FLAC) into 16 kHz 16-bit mono PCM reliably and fast.
- Hide standalone STT/TTS provider selectors in `ha-addon` mode and replace them with a single **Home Assistant Assist** card.
- Provide safe 1-click install/update of `custom_components/homer` into `/config/custom_components/homer` when `/config` is mapped (`homeassistant_config:rw`).

**Non-Goals:**
- Modifying ESP32-S3-BOX-3 C firmware or replacing Homer's custom WebSocket satellite protocol (custom microWakeWord OTA, Sensor Dock telemetry, IR blaster, and dashboard tiles remain intact).
- Auto-restarting Home Assistant Core automatically without user consent (we show a clear notice prompting the user to restart HA after installing/updating `custom_components/homer`).
- Removing standalone Wyoming/Deepgram/Groq/OpenAI STT/TTS support for non-HA deployments.

## Decisions

### 1. Extend `HomeAssistantClient` with Subscription Command Support + Binary Frames
Home Assistant's `assist_pipeline/run` is a subscription-style WebSocket command: HA replies with `{ id, type: "result", success: true, result: null }` followed by a stream of `{ id, type: "event", event: { type: "run-start" | "stt-start" | "stt-end" | "intent-start" | "intent-end" | "tts-start" | "tts-end" | "error" | "run-end", data: {...} } }` messages keyed by the command `id`.
- **Choice**: Add `runSubscription(payload, onEvent)` and `sendBinary(buffer)` on `HomeAssistantClient` (plus `listAssistPipelines()` and `fetchCoreUrl(relativeOrAbsoluteUrl)`).
- **Why**: Reuses the existing authenticated Supervisor/HA WebSocket with zero reconnect overhead and clean lifecycle cleanup on `run-end`, `error`, or WS close.
- **Alternative considered**: Opening a separate WebSocket per voice turn — rejected because it adds auth/TLS handshake latency on every utterance.

### 2. Implement `HaAssistSttProvider` & `HaAssistTtsProvider` + Full-Pipeline Turn Handler
- **Hybrid mode (default in `ha-addon`)**:
  - `HaAssistSttProvider` (`id: "ha-assist"`) starts `assist_pipeline/run` with `start_stage: "stt", end_stage: "stt", input: { sample_rate: 16000 }`, buffers any PCM chunks arriving before `run-start` delivers `stt_binary_handler_id`, streams `[handlerId, ...pcmChunk]` binary frames, sends `[handlerId]` on `finish()`, and resolves with `stt-end.data.stt_output.text`.
  - `VoicePipeline.processTextCommand()` runs Homer's Decision API, executes HA/IR actions, and emits immediate visual feedback to the BOX-3 before calling `HaAssistTtsProvider`.
  - `HaAssistTtsProvider` (`id: "ha-assist"`) starts `assist_pipeline/run` with `start_stage: "tts", end_stage: "tts", input: { text }`, waits for `tts-end.data.tts_output.url`, fetches the audio bytes via `HomeAssistantClient.fetchCoreUrl()`, and decodes to 16 kHz mono PCM.
- **Full HA Assist mode (`haAssist.executionMode === "full-assist"`)**:
  - `SatelliteHub` detects `haAssist.executionMode === "full-assist"` (when HA is connected and `ha-addon` or `ha-assist` is active) and runs a single `assist_pipeline/run` from `start_stage: "stt"` to `end_stage: "tts"`.
  - On `stt-end`: immediately shows the heard transcript on the BOX-3 screen.
  - On `intent-end`: extracts `intent_output.response.speech.plain.speech` and response type (`error` vs success), immediately sends pre-TTS visual confirmation/chime to the BOX-3 screen, and records a `PipelineTrace` so the **Test & Latency** tab shows live traces in Full Assist mode too.
  - On `tts-end`: fetches, decodes, and streams the audio to the BOX-3 speaker.
- **Alternative considered**: Only supporting Full Assist mode — rejected because Hybrid works immediately out-of-the-box before `custom_components/homer` is installed, keeps IR blaster control and single-hop latency, and lets users opt into Full Assist whenever they want HA to pick the conversation agent.

### 3. Universal Audio Decoding (Pure-JS WAV Fast-Path + `ffmpeg` Fallback)
- **Choice**: Create `packages/bridge/src/voice/audio-decode.ts`:
  - Inspect header bytes (`RIFF....WAVE`) or `mimeType`: if PCM WAV, parse WAV header directly in JS and resample via existing `resamplePcm16To16kMono()` (0 ms process overhead).
  - For MP3 (`audio/mpeg` from HA Cloud *Colette*), OGG, FLAC, or non-PCM WAV, spawn `ffmpeg -hide_banner -loglevel error -i pipe:0 -f s16le -acodec pcm_s16le -ac 1 -ar 16000 pipe:1` streaming stdin/stdout in memory.
  - Install `ffmpeg` in `Dockerfile`'s runtime stage (`apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*`).
- **Alternative considered**: Pure-JS MP3 decoder package — rejected because HA TTS engines can return MP3, OGG, Opus, AAC, or ADPCM WAV, whereas `ffmpeg` handles every audio codec reliably in ~20 ms.

### 4. Automatic Defaults & UI Simplification in `ha-addon` Mode
- **Choice**: In `ConfigStore`:
  - Add `haAssist: { pipelineId: string, executionMode: "hybrid" | "full-assist" }` to `HomerConfigSchema` (defaults: `""` = HA preferred pipeline, `"hybrid"`).
  - Add `"ha-assist"` to `SttProviderIdSchema` and `TtsProviderIdSchema`.
  - When `runtimeMode === "ha-addon"`, `ConfigStore` automatically uses `"ha-assist"` for `stt.activeProvider` and `tts.activeProvider` (even if an existing `/data/config.json` previously saved `"wyoming"` / `"wyoming-piper"` from `v0.3.x`), so upgrading users get HA Assist immediately without stale config conflicts.
  - In `ProvidersView.tsx`: when `config.runtimeMode === "ha-addon"`, render the **Home Assistant Assist** card instead of the standalone STT & TTS cards. In `standalone` mode, keep the standalone STT & TTS cards (with `"ha-assist"` also available as an option).

### 5. Scoped 1-Click `custom_components/homer` Installer
- **Choice**:
  - Copy `custom_components/homer` into `/app/custom_components/homer` inside the Docker image.
  - Add `map: [homeassistant_config:rw]` in `addon/config.yaml` (which mounts HA's `/config` directory at `/homeassistant` or `/config` — check `/homeassistant` first per HA Supervisor `homeassistant_config` convention, with fallback to `/config`!).
  - `packages/bridge/src/ha/integration-installer.ts` strictly targets `<haConfigDir>/custom_components/homer`, reads `manifest.json` versions from both source and target, and copies only files from the bundled directory.
  - Also update `custom_components/homer/const.py` default URL to `http://localhost:3156` (already set!) so after restarting HA and clicking *Add Integration → Homer*, the default URL connects straight to the local Homer App.

## Risks / Trade-offs

- **HA Supervisor mount path (`homeassistant_config:rw`)** → Modern HA Supervisor maps `homeassistant_config` to `/homeassistant` (while legacy `config:rw` maps to `/config`). Mitigation: check `/homeassistant` first, then `/config` (configurable via `HOMER_HA_CONFIG_DIR` env override for testing), and verify writability before enabling the install button.
- **`ffmpeg` adds ~80–120 MB to the Docker runtime image** → Acceptable for an Intel NUC / Home Assistant OS add-on and guarantees compatibility with HA Cloud MP3, Piper WAV, ElevenLabs, Google, and Azure TTS without codec failures.
- **No preferred Assist pipeline configured in HA** → If HA returns an error from `assist_pipeline/run`, surface the exact HA error message clearly on the BOX-3 display and in the Latency Traces table so the user sees what to fix in HA Voice Assistants.
- **Loop prevention in Full Assist mode when HA's agent is Homer** → `BOX-3 -> Homer -> HA WS -> custom_components/homer -> POST /api/assist -> Homer`: `POST /api/assist` runs `VoicePipeline.processTextCommand()` with `tts: none` (text-only response back to HA) and never re-enters `SatelliteHub`, so there is zero recursion or deadlock.
