# Spec Delta

## Purpose

Defines the observable behavior of the ESP32-S3-BOX-3 voice satellite firmware, including local wake-word detection, real-time audio streaming, instant on-device feedback, TTS playback, and USB serial provisioning.

## ADDED Requirements

### Requirement: On-device wake-word activation and audio capture
The satellite firmware SHALL listen continuously using the ESP32-S3-BOX-3 microphone array for a configured local wake word and begin capturing 16 kHz mono 16-bit PCM audio immediately upon detection without waiting for a network round trip.

#### Scenario: Wake word triggers listening state
- **WHEN** a user speaks the configured wake word near an idle ESP32-S3-BOX-3
- **THEN** the device immediately transitions to the listening state, updates its touchscreen display to indicate listening, plays a short listening chime, and begins streaming live PCM audio frames to the configured bridge endpoint

#### Scenario: Ambient speech without wake word
- **WHEN** ambient conversation occurs without the configured wake word
- **THEN** the device remains idle and does not stream microphone audio over the network

### Requirement: Live audio streaming and end-of-speech signaling
The satellite firmware SHALL stream captured audio frames in real time over a persistent WebSocket connection to the bridge and signal end-of-speech automatically via local voice activity detection or when a maximum capture duration is reached.

#### Scenario: Automatic end-of-speech detection
- **WHEN** the user finishes speaking a command and silence is detected by local voice activity detection
- **THEN** the device sends an end-of-speech control event to the bridge and updates its touchscreen to a processing state

#### Scenario: Bridge disconnected during wake-word trigger
- **WHEN** the wake word is detected while the WebSocket connection to the bridge is unavailable
- **THEN** the device plays an error tone, displays a disconnected status on the touchscreen, and attempts automatic reconnection with exponential backoff

### Requirement: Instant visual feedback and spoken audio playback
The satellite firmware SHALL display structured command feedback received from the bridge on the ESP32-S3-BOX-3 touchscreen and play back streamed confirmation chimes and short TTS audio frames over the onboard speaker.

#### Scenario: Successful device command feedback
- **WHEN** the bridge sends an action-result event containing a target label, action summary, and latency metric followed by TTS audio frames
- **THEN** the device immediately renders the action summary and latency on the touchscreen and plays the incoming audio stream without blocking display updates

#### Scenario: Unrecognized or low-confidence command feedback
- **WHEN** the bridge sends an error or low-confidence event
- **THEN** the device displays the failure reason on the touchscreen, plays an error tone or spoken prompt, and returns to the idle screen after a short display timeout

### Requirement: USB serial provisioning without recompilation
The satellite firmware SHALL be distributed as a precompiled flashable binary image and accept Wi-Fi credentials, the bridge WebSocket URL, and an optional device token over USB serial provisioning after flashing, persisting them in non-volatile storage across reboots.

#### Scenario: Provisioning over USB serial after initial flash
- **WHEN** Wi-Fi credentials and a bridge URL are sent over USB serial to a newly flashed device
- **THEN** the device stores the configuration in non-volatile memory, connects to the configured Wi-Fi network, connects to the bridge, and reports readiness over serial

#### Scenario: Reboot preserves provisioned configuration
- **WHEN** a provisioned device loses power and restarts
- **THEN** it loads the saved Wi-Fi and bridge settings from non-volatile storage and automatically reconnects to the bridge

### Requirement: Manual touch trigger and mute control
The satellite firmware SHALL allow the user to start a listening session via the touchscreen and toggle microphone mute locally.

#### Scenario: Touch-to-talk trigger
- **WHEN** the user taps the listen button on the idle touchscreen
- **THEN** the device starts a listening session and streams audio to the bridge identically to a wake-word activation

#### Scenario: Hardware or touchscreen mute enabled
- **WHEN** the user activates mute on the device
- **THEN** wake-word detection and microphone streaming are suspended and the touchscreen clearly indicates the muted state
