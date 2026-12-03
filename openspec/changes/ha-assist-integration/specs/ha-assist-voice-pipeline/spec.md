# Spec Delta

## Purpose

Allows Homer satellites to execute Speech-to-Text, Text-to-Speech, and optional full voice turns through Home Assistant's Assist Pipeline API so Home Assistant manages STT and TTS engines centrally when running as a Home Assistant App.

## ADDED Requirements

### Requirement: Discover Home Assistant Assist pipelines
The bridge SHALL query Home Assistant's Assist pipeline list over the active Home Assistant WebSocket connection and expose the available pipelines, their metadata (id, name, language, STT engine, conversation engine, TTS engine, TTS voice), and the preferred pipeline ID to the Web UI.

#### Scenario: Listing pipelines from connected Home Assistant
- **WHEN** the Web UI requests available Assist pipelines while Home Assistant is connected
- **THEN** the bridge SHALL return all configured Home Assistant Assist pipelines along with the `preferredPipelineId`

#### Scenario: Home Assistant disconnected or Assist unsupported
- **WHEN** Home Assistant is disconnected or rejects the pipeline list command
- **THEN** the bridge SHALL return an empty pipeline list without crashing the bridge or blocking startup

### Requirement: Hybrid Assist mode for STT and TTS
When configured in `hybrid` Assist execution mode, the bridge SHALL run Speech-to-Text through the selected Home Assistant Assist pipeline (`stt` stage only), execute the spoken command through Homer's own Decision API and Home Assistant/IR executors, emit immediate visual feedback to the satellite before TTS completes, and synthesize the spoken reply through the selected Home Assistant Assist pipeline (`tts` stage only).

#### Scenario: Satellite voice turn using Home Assistant Cloud STT and Colette TTS
- **WHEN** an ESP32-S3-BOX-3 satellite streams 16 kHz mono PCM audio in `hybrid` mode
- **THEN** the bridge SHALL stream binary audio frames prefixed with Home Assistant's `stt_binary_handler_id`, display the resulting transcript on the satellite screen, execute Homer's Decision API, show immediate confirmation on screen, and synthesize the reply via Home Assistant's `tts` stage

#### Scenario: Default preferred Home Assistant pipeline
- **WHEN** no specific `pipelineId` is configured in Homer
- **THEN** the bridge SHALL omit the `pipeline` parameter so Home Assistant automatically uses its configured preferred Assist pipeline

### Requirement: Full Home Assistant Assist pipeline delegation
When configured in `full-assist` execution mode, the bridge SHALL run a single Home Assistant Assist pipeline turn from `stt` through `tts`, forwarding `stt-end` transcripts and `intent-end` responses to the satellite display before streaming the `tts-end` audio reply.

#### Scenario: Full delegation to Home Assistant selected conversation agent
- **WHEN** a satellite completes an utterance in `full-assist` mode
- **THEN** the bridge SHALL invoke Home Assistant Assist from `stt` to `tts`, display the heard transcript on `stt-end`, emit pre-TTS success/error UI feedback on `intent-end`, record a trace, and stream the decoded TTS audio to the satellite

#### Scenario: Home Assistant Assist pipeline error
- **WHEN** Home Assistant emits an `error` event during an Assist pipeline run
- **THEN** the bridge SHALL transition the satellite to an error UI state with a concise message and end the active turn cleanly

### Requirement: Universal TTS audio decoding for satellite playback
The bridge SHALL fetch audio referenced by Home Assistant's `tts-end` output URL using the active Home Assistant credentials and convert WAV, MP3, OGG, or other common audio formats into 16 kHz 16-bit mono PCM suitable for ESP32-S3-BOX-3 playback without requiring firmware changes.

#### Scenario: MP3 audio returned by Home Assistant Cloud TTS
- **WHEN** Home Assistant TTS returns an `audio/mpeg` (MP3) stream
- **THEN** the bridge SHALL decode and resample the audio to 16 kHz 16-bit little-endian mono PCM and stream it to the satellite

#### Scenario: WAV audio returned by local Piper TTS
- **WHEN** Home Assistant TTS returns an `audio/wav` stream
- **THEN** the bridge SHALL decode and resample the audio to 16 kHz 16-bit little-endian mono PCM and stream it to the satellite

### Requirement: Hide manual STT and TTS selection in Home Assistant App mode
When Homer runs in `ha-addon` runtime mode, the bridge SHALL default STT and TTS to Home Assistant Assist (`hybrid` mode) and the Web UI SHALL hide the standalone Speech-to-Text and Text-to-Speech provider cards, replacing them with a single Home Assistant Assist configuration card.

#### Scenario: Viewing Providers & Settings in Home Assistant App mode
- **WHEN** the user opens Providers & Settings while `runtimeMode` is `ha-addon`
- **THEN** the Web UI SHALL NOT display standalone Wyoming/Deepgram/Groq/OpenAI STT or Piper/OpenAI TTS selectors and SHALL display the Home Assistant Assist card with the pipeline dropdown and Hybrid / Full Assist mode selector

#### Scenario: Viewing Providers & Settings in standalone mode
- **WHEN** the user opens Providers & Settings while `runtimeMode` is `standalone`
- **THEN** the Web UI SHALL continue displaying the standalone Speech-to-Text and Text-to-Speech provider selectors
