# Spec Delta

## Purpose

Defines the end-to-end streaming voice pipeline connecting ESP32-S3-BOX-3 satellites through pluggable STT, Decision API routing, immediate Home Assistant action execution or state lookup, deterministic response templates, and short TTS feedback.

## ADDED Requirements

### Requirement: Live streaming Speech-to-Text abstraction
The voice pipeline SHALL accept live 16 kHz PCM audio chunks streamed from a connected satellite and forward them immediately to the configured STT provider, supporting both streaming cloud STT and local Wyoming-compatible STT (such as Whisper on a local NUC).

#### Scenario: Streaming cloud STT transcription
- **WHEN** a streaming cloud STT provider is active and the satellite streams audio frames until end-of-speech
- **THEN** the pipeline streams audio chunks as they arrive and produces the final transcript immediately after endpointing without waiting to upload a buffered file

#### Scenario: Local Wyoming STT transcription
- **WHEN** a local Wyoming STT endpoint is configured and the satellite streams audio frames until end-of-speech
- **THEN** the pipeline streams PCM audio chunks over the Wyoming protocol to the local STT service and returns the resulting transcript

### Requirement: Non-blocking action execution with parallel feedback
Upon receiving a valid device-control decision, the voice pipeline SHALL execute the Home Assistant service call and send visual status feedback to the satellite immediately without waiting for TTS synthesis to finish.

#### Scenario: Executing a light command with parallel TTS
- **WHEN** the Decision API returns a high-confidence `control` decision to turn off `light.woonkamer`
- **THEN** the pipeline dispatches the Home Assistant service call immediately, sends the confirmation UI payload to the satellite upon service acknowledgement, and synthesizes/streams the short confirmation TTS phrase in parallel

### Requirement: Deterministic status query responses from cached state
Upon receiving a valid `status_query` decision, the voice pipeline SHALL resolve the target entity's current state directly from the bridge's live Home Assistant state cache and format a concise response in the configured language (Dutch or English) using deterministic templates.

#### Scenario: Answering a binary sensor status question
- **WHEN** the user asks "Staat de achterdeur open?" and the cached state of `binary_sensor.achterdeur` is `off`
- **THEN** the pipeline formats a concise Dutch reply indicating the back door is closed, sends it to the satellite display, and streams the synthesized TTS audio without invoking a generative LLM

### Requirement: Pluggable short TTS feedback
The voice pipeline SHALL synthesize short confirmation, status, and error phrases via a pluggable TTS provider (defaulting to local Wyoming/Piper) and stream 16 kHz PCM audio back to the originating satellite, caching repeated static phrases where safe.

#### Scenario: TTS provider unavailable during device control
- **WHEN** the Home Assistant action succeeds but the configured TTS provider is unreachable
- **THEN** the Home Assistant action remains executed, the satellite still displays the confirmation UI and plays its local chime, and the pipeline logs a non-fatal TTS warning

### Requirement: End-to-end per-stage latency telemetry
The voice pipeline SHALL record millisecond durations for STT, Decision API evaluation, Home Assistant execution, TTS synthesis, and overall turn latency for every voice or test interaction and expose recent traces to the Web UI.

#### Scenario: Inspecting pipeline timing after a voice command
- **WHEN** a voice turn completes on a connected satellite
- **THEN** a structured trace containing transcript, active providers, decision outcome, and per-stage millisecond timings is stored in recent history and broadcast to subscribed Web UI clients
