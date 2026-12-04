# Changelog

## 0.3.10
- **Radar Auto-Sleep Display (`v0.3.10` firmware)**: automatically dims the ESP32-S3-BOX-3 screen to 18% after 20s and turns the backlight completely **OFF (0%)** after 60s when no motion is detected by the Sensor Dock's AT581X 5.8 GHz radar sensor.
- **Instant Wake + Smart First-Tap**: wakes immediately on radar presence, wake word, or screen tap; the first tap on a turned-off screen only wakes the display without accidentally triggering a voice command or quick tile.
- **Configurable from Homer Web UI**: adjust the screen-off toggle and dim/off timeouts live under **Satellites → Radar Display Auto-Sleep** without reflashing.

## 0.3.9
- **Fix HA Integration Translation Error (`UNCLOSED_TAG`)**: removed `<your-ha-ip>` / `<je-ha-ip>` angle brackets from `custom_components/homer` translation strings so Home Assistant's ICU MessageFormat parser renders the config dialog cleanly.

## 0.3.8
- **Homer Brand Icon & Logo**: added custom Home Assistant local brand icons (`custom_components/homer/brand/icon.png`, `icon@2x.png`, `logo.png`, `logo@2x.png`), Home Assistant App icons (`addon/icon.png`, `addon/logo.png`), and Web UI favicon.

## 0.3.7
- **Fix 1-Click Integration Install Button**: omit `Content-Type: application/json` header on bodyless requests in the Web UI (`fetchJson`) and send `{}` on `POST /api/ha/integration/install`, fixing Fastify's `FST_ERR_CTP_EMPTY_JSON_BODY` HTTP 400 error.

## 0.3.6
- **Home Assistant Assist STT & TTS Integration**: in Home Assistant App mode, Homer now uses the Speech-to-Text and Text-to-Speech engines configured in Home Assistant's **Voice Assistants** (including Home Assistant Cloud STT & neural voices like *Colette*, Piper, Whisper, etc.) automatically over the Supervisor WebSocket — standalone STT/TTS settings are hidden in HA App mode and replaced by a single **Home Assistant Assist** card.
- **Hybrid & Full HA Assist Modes**: choose between **Hybrid** (default: HA Assist STT + TTS with Homer's ultra-fast Decision API & IR blaster) or **Full HA Assist** (`stt -> conversation -> tts` routed through whichever Conversation Agent is selected in Home Assistant).
- **Universal TTS Audio Decoding (`ffmpeg`)**: automatically decodes MP3, WAV, OGG, and FLAC audio from any Home Assistant TTS engine to 16 kHz mono PCM for ESP32-S3-BOX-3 playback with zero firmware changes.
- **1-Click Homer Conversation Agent Installer**: bundles `custom_components/homer` in the App image (`map: homeassistant_config:rw`) with a one-click **Install / Update Homer Conversation Agent in HA** button right inside Homer's Web UI so **Homer** appears directly in Home Assistant's *Voice Assistants → Conversation agent* dropdown.

## 0.3.5
- **Global Domain, Floor, Area & Label Voice Groups**: say *"Zet alle verlichting aan"*, *"Zet alle verlichting beneden uit"*, *"Dim de lampen in de woonkamer"*, or *"Staan er nog lampen aan?"* — Homer now synthesizes virtual targets for global domains (`all:light`, `all:cover`, `all:climate`, `all:media_player`, `all:fan`, `all:switch`), Home Assistant Floors (`floor:*`, `floor_light:*`), Areas (`area:*`, `area_light:*`), and Labels (`label:*`).
- **Device-Inherited Area & Label Resolution**: syncs Home Assistant's Device, Floor, and Label registries so the **Entities** table properly displays rooms & floors even when entities inherit their area from a parent device.
- **Exposed-Only Safe Group Execution**: group commands only target checked/exposed and available entities (never accidentally toggling unchecked screen lights or `unavailable` devices), plus aggregate status replies in Dutch & English.
- **Entities UI Enhancements**: filter/toggle virtual group targets with device counts and configure Global Groups, Floors, Areas, and Labels toggles directly in the Web UI.

## 0.3.4
- **ESP32-S3-BOX-3 Microphone Fix (`v0.3.4`)**: call `esp_codec_dev_set_in_gain(36 dB)` *after* `esp_codec_dev_open()` (fixes 0 dB silent mic bug that caused Whisper to hear `"MUZIEK"` and prevented wake words from firing), disable AFE BSS distortion (`se_init = false`), and tune VAD to `VAD_MODE_1`.
- **Show STT Transcript on BOX-3 Screen**: immediately displays what Whisper heard (`"..."`) while routing and keeps it visible alongside Homer's answer for 6 seconds.

## 0.3.3
- Published prebuilt `ghcr.io/sjroesink/homer` image with automatic version tagging for instant Home Assistant App installation.
- Added `POST /api/assist` endpoint for the `custom_components/homer` Home Assistant Assist Conversation Agent.
- Added built-in MQTT options (`mqtt://core-mosquitto:1883`) in the Home Assistant App configuration.
- Includes ESP32-S3-BOX-3 `v0.3.2` firmware (Sensor Dock auto-detect, AHT30 climate, AT581X radar wake, universal IR blaster + Logitech Harmony archive, stereo I2S codec fix).
