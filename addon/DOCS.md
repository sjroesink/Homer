# Homer Voice Bridge — Home Assistant App (Add-on)

Homer is an ultra-fast voice assistant bridge & universal IR blaster for **ESP32-S3-BOX-3** satellites (including Sensor Dock support) and **Home Assistant Assist**.

## Features
- **Zero-config Home Assistant API** via Supervisor (`SUPERVISOR_TOKEN`).
- **Home Assistant Ingress**: opens right inside the Home Assistant sidebar.
- **Direct access to HA Add-ons**: talks straight to `core-whisper:10300`, `core-piper:10200`, and `core-mosquitto:1883` without exposing ports on your LAN.
- **ESP32-S3-BOX-3 Satellites**: connect satellites to `ws://<your-ha-ip>:3156/ws/satellite`, flash firmware via Web Serial, push custom microWakeWord `.tflite` models OTA, and control TVs via Logitech Harmony IR Archive + RMT learning.

## Registering "Homer" as a Home Assistant Assist Conversation Agent
1. Add `https://github.com/sjroesink/Homer` as a custom repository (**Integration**) in **HACS** (or copy `custom_components/homer` to `/config/custom_components/homer`).
2. Restart Home Assistant.
3. Go to **Settings → Devices & Services → Add Integration → Homer**.
4. Enter the Homer URL (for example `http://localhost:3156` or `http://<your-ha-ip>:3156`).
5. Go to **Settings → Voice Assistants**, open your pipeline, and select **Homer** as the **Conversation agent**!
