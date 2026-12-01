import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Cpu, Usb, Wifi } from "lucide-react";
import { FirmwareManifest } from "@homer/shared";
import { defaultSatelliteWsUrl, homerApi } from "../api/client";
import {
  WebSerialPortLike,
  checkWebSerialSupport,
  flashEsp32Box3,
  provisionOverSerial,
  readSerialLogs,
  requestSerialPort
} from "../flasher/web-serial";

export function FlasherView() {
  const capability = checkWebSerialSupport();
  const [manifest, setManifest] = useState<FirmwareManifest | null>(null);
  const [port, setPort] = useState<WebSerialPortLike | null>(null);
  const [flashing, setFlashing] = useState(false);
  const [provisioning, setProvisioning] = useState(false);
  const [eraseAll, setEraseAll] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressLabel, setProgressLabel] = useState("");
  const [logs, setLogs] = useState<string[]>([]);
  const [statusMessage, setStatusMessage] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);

  const [wifiSsid, setWifiSsid] = useState("");
  const [wifiPass, setWifiPass] = useState("");
  const [deviceName, setDeviceName] = useState("Woonkamer BOX-3");
  const [bridgeUrl, setBridgeUrl] = useState(() => defaultSatelliteWsUrl());
  const [deviceToken, setDeviceToken] = useState("");

  useEffect(() => {
    void homerApi.getFirmwareManifest().then(setManifest).catch(() => undefined);
  }, []);

  const appendLog = (line: string) => {
    setLogs((prev) => [...prev.slice(-150), line]);
  };

  const ensurePort = async (): Promise<WebSerialPortLike> => {
    if (port) return port;
    const selected = await requestSerialPort();
    setPort(selected);
    appendLog("USB serial port selected.");
    return selected;
  };

  const handleFlash = async () => {
    if (!manifest) return;
    setFlashing(true);
    setStatusMessage(null);
    setProgress(0);
    try {
      const selectedPort = await ensurePort();
      await flashEsp32Box3({
        port: selectedPort,
        manifest,
        eraseAll,
        onProgress: (pct, label) => {
          setProgress(pct);
          setProgressLabel(label);
        },
        onLog: appendLog
      });
      setStatusMessage({
        kind: "ok",
        text: "ESP32-S3-BOX-3 flashed! Wait ~2 seconds for boot, then send Wi-Fi & Bridge provisioning below."
      });
    } catch (err) {
      setStatusMessage({
        kind: "err",
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setFlashing(false);
    }
  };

  const handleProvision = async () => {
    setProvisioning(true);
    setStatusMessage(null);
    try {
      const selectedPort = await ensurePort();
      const res = await provisionOverSerial({
        port: selectedPort,
        payload: {
          cmd: "provision",
          wifi_ssid: wifiSsid.trim(),
          wifi_pass: wifiPass,
          bridge_url: bridgeUrl.trim(),
          device_name: deviceName.trim() || "BOX-3",
          device_token: deviceToken.trim()
        },
        onLog: appendLog
      });
      setStatusMessage({
        kind: "ok",
        text: `Provisioned (${res.status})${res.ip ? ` — IP ${res.ip}` : ""}. Your BOX-3 is connecting to Homer Bridge!`
      });
    } catch (err) {
      setStatusMessage({
        kind: "err",
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setProvisioning(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {!capability.supported && (
        <div className="alert warn" role="alert">
          <div className="row">
            <AlertTriangle size={18} />
            <strong>Web Serial Flashing Unavailable</strong>
          </div>
          <p style={{ margin: "6px 0 0 0" }}>{capability.guidance}</p>
        </div>
      )}

      {statusMessage && (
        <div className={`alert ${statusMessage.kind}`} role="status">
          <div className="row">
            {statusMessage.kind === "ok" ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            <span>{statusMessage.text}</span>
          </div>
        </div>
      )}

      <div className="grid-2">
        <div className="card">
          <h2>
            <Cpu size={16} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            1. Flash ESP32-S3-BOX-3 Firmware
          </h2>
          <p className="muted">
            Connect your ESP32-S3-BOX-3 via a data-capable USB-C cable. Flashing writes the
            precompiled Homer ESP-IDF satellite binary directly from your browser.
          </p>

          <div className="row" style={{ marginBottom: 12 }}>
            <span className={`badge ${manifest?.available ? "ok" : "warn"}`}>
              {manifest?.available
                ? `Firmware v${manifest.version} (${manifest.parts.length} image${manifest.parts.length === 1 ? "" : "s"})`
                : "Precompiled .bin not built yet"}
            </span>
            <span className="badge mono">{manifest?.chipFamily ?? "ESP32-S3"}</span>
          </div>

          {!manifest?.available && (
            <div className="alert warn" style={{ marginBottom: 12 }}>
              Run <code className="mono">firmware/build.ps1</code> (or{" "}
              <code className="mono">firmware/build.sh</code>) via Docker to compile{" "}
              <code className="mono">firmware/dist/manifest.json</code> and binaries.
            </div>
          )}

          <label className="row" style={{ marginBottom: 14, fontSize: "0.85rem", color: "var(--muted)" }}>
            <input
              type="checkbox"
              checked={eraseAll}
              onChange={(e) => setEraseAll(e.target.checked)}
            />
            Full flash erase before writing (clears saved Wi-Fi / NVS settings)
          </label>

          <div className="row" style={{ marginBottom: 12 }}>
            <button
              className="btn primary"
              disabled={!capability.supported || !manifest?.available || flashing || provisioning}
              onClick={handleFlash}
            >
              <Usb size={15} />
              {flashing ? "Flashing..." : "Connect & Flash BOX-3"}
            </button>
            <button
              className="btn"
              disabled={!capability.supported || flashing || provisioning}
              onClick={() => void requestSerialPort().then(setPort).catch(() => undefined)}
            >
              Select USB Port
            </button>
            <button
              className="btn"
              disabled={!capability.supported || flashing || provisioning}
              onClick={async () => {
                setProvisioning(true);
                try {
                  const p = await ensurePort();
                  await readSerialLogs({ port: p, onLog: appendLog, durationMs: 5000 });
                } catch (err) {
                  appendLog(`Serial read error: ${err instanceof Error ? err.message : String(err)}`);
                } finally {
                  setProvisioning(false);
                }
              }}
            >
              Read Serial Logs
            </button>
          </div>

          {(flashing || progress > 0) && (
            <div style={{ marginTop: 10 }}>
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                <span className="muted">{progressLabel}</span>
                <span className="mono">{progress}%</span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${progress}%` }} />
              </div>
            </div>
          )}
        </div>

        <div className="card">
          <h2>
            <Wifi size={16} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            2. Provision Wi-Fi & Bridge URL
          </h2>
          <p className="muted">
            Configure your BOX-3 over USB serial without recompiling firmware. You can swap
            Decision APIs live later from the Providers tab.
          </p>

          <div className="field">
            <label htmlFor="wifi-ssid">2.4 GHz Wi-Fi SSID</label>
            <input
              id="wifi-ssid"
              type="text"
              value={wifiSsid}
              onChange={(e) => setWifiSsid(e.target.value)}
              placeholder="MyHomeWiFi"
            />
          </div>

          <div className="field">
            <label htmlFor="wifi-pass">Wi-Fi Password</label>
            <input
              id="wifi-pass"
              type="password"
              value={wifiPass}
              onChange={(e) => setWifiPass(e.target.value)}
              placeholder="••••••••"
            />
          </div>

          <div className="field">
            <label htmlFor="bridge-url">Homer Bridge WebSocket URL</label>
            <input
              id="bridge-url"
              type="text"
              value={bridgeUrl}
              onChange={(e) => setBridgeUrl(e.target.value)}
              placeholder="ws://192.168.1.50:3000/ws/satellite"
            />
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="device-name">Device Name</label>
              <input
                id="device-name"
                type="text"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="device-token">Bridge Token (optional)</label>
              <input
                id="device-token"
                type="password"
                value={deviceToken}
                onChange={(e) => setDeviceToken(e.target.value)}
              />
            </div>
          </div>

          <button
            className="btn primary"
            disabled={!capability.supported || !wifiSsid.trim() || !bridgeUrl.trim() || provisioning || flashing}
            onClick={handleProvision}
          >
            <Wifi size={15} />
            {provisioning ? "Provisioning..." : "Send Provisioning over USB"}
          </button>
        </div>
      </div>

      <div className="card">
        <h3>USB Serial & Flasher Console</h3>
        <div className="log-box">
          {logs.length > 0 ? logs.join("\n") : "Ready. Connect your ESP32-S3-BOX-3 via USB-C."}
        </div>
      </div>
    </div>
  );
}
