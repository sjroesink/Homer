# Homer Voice Bridge — Home Assistant App (Add-on)

Homer is an ultra-fast voice assistant bridge & universal IR blaster for **ESP32-S3-BOX-3** satellites (including Sensor Dock support) and **Home Assistant Assist**.

## Features
- **Zero-config Home Assistant API & Assist**: connects automatically via Supervisor (`SUPERVISOR_TOKEN`) and uses the Speech-to-Text (STT) and Text-to-Speech (TTS) engines configured in Home Assistant's **Voice Assistants** (including Home Assistant Cloud / *Colette*, Piper, Whisper, etc.) — no separate STT/TTS configuration needed inside Homer.
- **Hybrid or Full HA Assist Mode**:
  - **Hybrid (default)**: uses Home Assistant Assist for STT & TTS while Homer executes its ultra-fast Decision API & IR blaster directly.
  - **Full HA Assist**: routes the entire voice turn (`stt -> conversation -> tts`) through Home Assistant's selected Voice Assistant & Conversation Agent.
- **Home Assistant Ingress**: opens right inside the Home Assistant sidebar.
- **ESP32-S3-BOX-3 Satellites**: connect satellites to `ws://<your-ha-ip>:3156/ws/satellite`, flash firmware via Web Serial, push custom microWakeWord `.tflite` models OTA, and control TVs via Logitech Harmony IR Archive + RMT learning.

## Registering "Homer" as a Home Assistant Assist Conversation Agent
1. Open **Homer → Providers & Settings → Home Assistant Assist** and click **Install Homer Conversation Agent in HA** (copies `custom_components/homer` to `/config/custom_components/homer`).
   *(Alternatively, add `https://github.com/sjroesink/Homer` as a custom Integration repository in HACS.)*
2. Restart Home Assistant.
3. Go to **Settings → Devices & Services → Add Integration → Homer** (default URL `http://localhost:3156`).
4. Go to **Settings → Voice Assistants**, open your assistant, and select **Homer** as the **Conversation agent**!
