# Tasks

## 1. Shared Schemas & Config (`@homer/shared`)

- [x] 1.1 Add `"ha-assist"` to `SttProviderIdSchema` and `TtsProviderIdSchema`, add `HaAssistExecutionModeSchema` (`"hybrid" | "full-assist"`) and `haAssist` config (`pipelineId`, `executionMode`) plus `HaAssistPipelineInfo` / `HaIntegrationStatus` types in `packages/shared/src/config.ts`, update `packages/shared/src/schemas.test.ts`, and verify `pnpm --filter @homer/shared build && pnpm --filter @homer/shared test` passes.

## 2. Home Assistant Assist WebSocket, Audio Decode & Voice Providers (`@homer/bridge`)

- [x] 2.1 Extend `HomeAssistantClient` in `packages/bridge/src/ha/client.ts` with subscription command handling (`runSubscription` with per-command event listeners), `sendBinary(buf)`, `listAssistPipelines()`, and `fetchCoreUrl(url)` using the active Supervisor/HA HTTP credentials; add unit tests in `packages/bridge/src/ha/client.test.ts` verifying `assist_pipeline/pipeline/list` and `assist_pipeline/run` event streaming.
- [x] 2.2 Implement `decodeAudioToPcm16kMono()` in `packages/bridge/src/voice/audio-decode.ts` (direct PCM WAV parser + `ffmpeg` pipe fallback for MP3/OGG/FLAC) and `HaAssistSttProvider` / `HaAssistTtsProvider` + `runFullHaAssistTurn()` in `packages/bridge/src/voice/ha-assist.ts`; verify with unit tests in `packages/bridge/src/voice/ha-assist.test.ts` covering WAV/MP3 decoding, `stt -> stt`, `tts -> tts`, and `stt -> tts` error/success flows.
- [x] 2.3 Wire `HaAssistSttProvider`, `HaAssistTtsProvider`, `ha-addon` default provider resolution in `ConfigStore` (`packages/bridge/src/config/store.ts`), and `full-assist` turn execution (with live `stt-end` screen preview, pre-TTS `intent-end` feedback, and trace recording) in `packages/bridge/src/satellite-hub.ts` and `packages/bridge/src/server.ts`; verify with `pnpm --filter @homer/bridge typecheck && pnpm --filter @homer/bridge test`.

## 3. One-Click Homer Conversation Agent Installer & Add-on Packaging (`@homer/bridge`, Docker, Add-on)

- [x] 3.1 Implement `packages/bridge/src/ha/integration-installer.ts` (detecting `/homeassistant` or `/config` writability, comparing bundled vs. installed `custom_components/homer/manifest.json` versions, and safely copying files) and expose `GET /api/ha/assist/pipelines`, `GET /api/ha/integration/status`, and `POST /api/ha/integration/install` in `packages/bridge/src/server.ts`; verify with unit tests in `packages/bridge/src/ha/integration-installer.test.ts` and `packages/bridge/src/server.test.ts`.
- [x] 3.2 Update `Dockerfile` (install `ffmpeg` in runtime stage and copy `custom_components/homer` to `/app/custom_components/homer`), `addon/config.yaml` (add `map: [homeassistant_config:rw]` and remove mandatory `wyoming_stt_*` / `wyoming_tts_*` options), `addon/run.sh`, and `addon/DOCS.md`; verify `addon/config.yaml` syntax and `ConfigStore` compatibility in `packages/bridge/src/config/store.test.ts`.

## 4. Home Assistant Assist Web UI (`@homer/web`)

- [x] 4.1 Update `packages/web/src/api/client.ts` and `packages/web/src/components/ProvidersView.tsx` so `ha-addon` mode hides the standalone STT & TTS cards and renders a single **Home Assistant Assist** card with live HA pipeline dropdown + metadata summary, Hybrid vs. Full HA Assist toggle, and 1-click **Install / Update Homer Conversation Agent** action (keeping standalone STT/TTS cards intact in `standalone` mode); update `packages/web/src/App.test.tsx` and verify `pnpm --filter @homer/web typecheck && pnpm --filter @homer/web test && pnpm --filter @homer/web build` succeeds.

## 5. End-to-End Verification & Release

- [ ] 5.1 Run full monorepo verification (`pnpm --filter @homer/shared build && pnpm -r typecheck && pnpm -r test && pnpm -r build`), bump version in `packages/shared/src/index.ts`, `addon/config.yaml`, `addon/CHANGELOG.md`, and `custom_components/homer/manifest.json`, push to `main`, and verify the GitHub Actions Docker build & GHCR publish succeeds cleanly.
