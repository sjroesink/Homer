import { Mic, MicOff } from "lucide-react";
import { SatelliteInfo } from "@homer/shared";

interface SatellitesViewProps {
  satellites: SatelliteInfo[];
}

export function SatellitesView({ satellites }: SatellitesViewProps) {
  return (
    <div className="card">
      <h2>Connected ESP32-S3-BOX-3 Satellites</h2>
      <p className="muted">
        Devices connected over <code className="mono">/ws/satellite</code> appear here live.
      </p>

      {satellites.length === 0 ? (
        <div className="alert warn">
          No ESP32-S3-BOX-3 satellites connected yet. Flash and provision your device in the USB
          Flasher tab.
        </div>
      ) : (
        <div className="grid-2">
          {satellites.map((sat) => (
            <div key={sat.deviceId} className="card" style={{ background: "var(--surface-2)" }}>
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
                <strong>{sat.name}</strong>
                <span className={`badge ${sat.muted ? "warn" : "ok"}`}>
                  {sat.muted ? (
                    <>
                      <MicOff size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                      muted
                    </>
                  ) : (
                    <>
                      <Mic size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                      {sat.uiState}
                    </>
                  )}
                </span>
              </div>
              <div className="muted mono">ID: {sat.deviceId}</div>
              <div className="muted mono">
                Board: {sat.board} · FW v{sat.firmwareVersion}
              </div>
              {typeof sat.lastLatencyMs === "number" && (
                <div className="muted mono">Last action latency: {sat.lastLatencyMs} ms</div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
