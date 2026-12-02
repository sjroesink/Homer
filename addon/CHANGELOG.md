# Changelog

## 0.3.4
- **ESP32-S3-BOX-3 Microphone Fix (`v0.3.4`)**: call `esp_codec_dev_set_in_gain(36 dB)` *after* `esp_codec_dev_open()` (fixes 0 dB silent mic bug that caused Whisper to hear `"MUZIEK"` and prevented wake words from firing), disable AFE BSS distortion (`se_init = false`), and tune VAD to `VAD_MODE_1`.
- **Show STT Transcript on BOX-3 Screen**: immediately displays what Whisper heard (`"..."`) while routing and keeps it visible alongside Homer's answer for 6 seconds.

## 0.3.3
- Published prebuilt `ghcr.io/sjroesink/homer` image with automatic version tagging for instant Home Assistant App installation.
- Added `POST /api/assist` endpoint for the `custom_components/homer` Home Assistant Assist Conversation Agent.
- Added built-in MQTT options (`mqtt://core-mosquitto:1883`) in the Home Assistant App configuration.
- Includes ESP32-S3-BOX-3 `v0.3.2` firmware (Sensor Dock auto-detect, AHT30 climate, AT581X radar wake, universal IR blaster + Logitech Harmony archive, stereo I2S codec fix).
