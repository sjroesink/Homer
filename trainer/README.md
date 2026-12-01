# Homer Local Wake Word Trainer (RTX 5090 / Blackwell)

Train custom **microWakeWord v2** (`.tflite` + `.json`) wake words locally on your **NVIDIA RTX 5090** in minutes instead of waiting on Google Colab.

Uses the Blackwell (`sm_120`, CUDA 12.8 + custom TensorFlow) container image [`ghcr.io/tatertotterson/microwakeword:blackwell`](https://github.com/TaterTotterson/microWakeWord-Trainer-Nvidia-Docker) with a full browser UI for:
- Synthetic sample generation (Piper TTS — including Dutch voices + phonetic variants)
- Recording real microphone samples of your own voice (huge accuracy boost for Dutch words like `"Hey Huis"`)
- Full GPU-accelerated training + quantization to ESP32-S3-BOX-3 microWakeWord v2 `.tflite` + `.json`

## 1. Start the RTX 5090 Trainer

```powershell
.\trainer\start.ps1
```

Then open **http://localhost:8789** in your browser.

All datasets, recordings, checkpoints, and exported models are persisted in `trainer/data/` (gitignored).

## 2. Upload the Trained Model to Homer (Live Over Wi-Fi)

Either drag & drop the `.tflite` and `.json` files in Homer's **Wake Words** tab (`https://homer.roes.ink`), OR run:

```powershell
.\trainer\upload-to-homer.ps1 `
  -TflitePath ".\trainer\data\...\hey_huis.tflite" `
  -Name "Hey Huis" `
  -HomerUrl "https://homer.roes.ink"
```

Homer immediately pushes the model over WebSocket to all connected ESP32-S3-BOX-3 satellites (no USB reflash needed).

## 3. Stop the Trainer

```powershell
docker compose -f .\trainer\docker-compose.yml down
```
