import { useEffect, useState } from "react";
import { CheckCircle2, LayoutGrid, Mic, MicOff, Save } from "lucide-react";
import { IrDevice, PublicHomerConfig, QuickTileConfig, SatelliteInfo } from "@homer/shared";
import { HaEntityInventoryItem, homerApi } from "../api/client";

interface SatellitesViewProps {
  satellites: SatelliteInfo[];
  config: PublicHomerConfig | null;
  onConfigUpdated: (next: PublicHomerConfig) => void;
}

const CONTROLLABLE_DOMAINS = new Set([
  "light",
  "switch",
  "scene",
  "script",
  "fan",
  "cover",
  "lock",
  "media_player",
  "input_boolean"
]);

export function SatellitesView({ satellites, config, onConfigUpdated }: SatellitesViewProps) {
  const [inventory, setInventory] = useState<HaEntityInventoryItem[]>([]);
  const [irDevices, setIrDevices] = useState<IrDevice[]>([]);
  const [tempEntity, setTempEntity] = useState(config?.dashboard.temperatureEntityId ?? "");
  const [screenOffEnabled, setScreenOffEnabled] = useState(
    config?.dashboard.screenOffEnabled ?? true
  );
  const [dimAfterSec, setDimAfterSec] = useState(config?.dashboard.dimAfterSec ?? 20);
  const [offAfterSec, setOffAfterSec] = useState(config?.dashboard.offAfterSec ?? 60);
  const [tiles, setTiles] = useState<QuickTileConfig[]>([
    { label: "", entityId: "" },
    { label: "", entityId: "" },
    { label: "", entityId: "" },
    { label: "", entityId: "" }
  ]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    void homerApi
      .getEntities()
      .then((res) => setInventory(res.inventory))
      .catch(() => undefined);
    void homerApi
      .getIrDevices()
      .then(setIrDevices)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!config) return;
    setTempEntity(config.dashboard.temperatureEntityId ?? "");
    setScreenOffEnabled(config.dashboard.screenOffEnabled ?? true);
    setDimAfterSec(config.dashboard.dimAfterSec ?? 20);
    setOffAfterSec(config.dashboard.offAfterSec ?? 60);
    const next: QuickTileConfig[] = [0, 1, 2, 3].map((i) => ({
      label: config.dashboard.tiles[i]?.label ?? "",
      entityId: config.dashboard.tiles[i]?.entityId ?? ""
    }));
    setTiles(next);
  }, [config]);

  const controllableEntities = inventory.filter(
    (e) => e.kind === "entity" && CONTROLLABLE_DOMAINS.has(e.domain)
  );
  const tempSensors = inventory.filter((e) => e.kind === "entity" && e.domain === "sensor");

  const irCommandOptions = irDevices.flatMap((dev) =>
    dev.commands.map((cmd) => ({
      value: `ir:${dev.id}:${cmd.name}`,
      label: `${dev.name}: ${cmd.label || cmd.name}`
    }))
  );

  const updateTile = (idx: number, patch: Partial<QuickTileConfig>) => {
    setTiles((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        const merged = { ...item, ...patch };
        if (patch.entityId && !merged.label) {
          const foundHa = controllableEntities.find((e) => e.id === patch.entityId);
          const foundIr = irCommandOptions.find((o) => o.value === patch.entityId);
          if (foundHa) merged.label = foundHa.name.slice(0, 20);
          else if (foundIr) merged.label = foundIr.label.slice(0, 20);
        }
        return merged;
      })
    );
  };

  const handleToggleForceIr = async (sat: SatelliteInfo) => {
    if (!config) return;
    setSaving(true);
    try {
      const nextOverrides = {
        ...config.satelliteOverrides,
        [sat.deviceId]: { forceIrTx: !sat.forceIrTx }
      };
      const updated = await homerApi.updateConfig({ satelliteOverrides: nextOverrides });
      onConfigUpdated(updated);
      setNotice({
        kind: "ok",
        text: `Updated Force IR Blaster override for ${sat.name}.`
      });
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const cleanedTiles = tiles
        .filter((t) => t.entityId.trim().length > 0)
        .map((t) => {
          const foundHa = controllableEntities.find((e) => e.id === t.entityId);
          const foundIr = irCommandOptions.find((o) => o.value === t.entityId);
          return {
            entityId: t.entityId.trim(),
            label: (t.label.trim() || foundHa?.name || foundIr?.label || t.entityId).slice(0, 24)
          };
        });
      const updated = await homerApi.updateConfig({
        dashboard: {
          temperatureEntityId: tempEntity.trim(),
          tiles: cleanedTiles,
          screenOffEnabled,
          dimAfterSec: Math.max(0, Math.min(3600, Math.round(Number(dimAfterSec) || 0))),
          offAfterSec: Math.max(5, Math.min(3600, Math.round(Number(offAfterSec) || 60)))
        }
      });
      onConfigUpdated(updated);
      setNotice({
        kind: "ok",
        text: "BOX-3 screen settings saved and pushed live to connected satellites!"
      });
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="card">
        <h2>Connected ESP32-S3-BOX-3 Satellites</h2>
        <p className="muted">
          Devices connected over <code className="mono">/ws/satellite</code> appear here live with
          auto-detected Sensor Dock capabilities.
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
                  {sat.wakeWordId ? ` · Wake: ${sat.wakeWordId}` : ""}
                </div>
                <div className="row" style={{ flexWrap: "wrap", gap: 6, marginTop: 8 }}>
                  <span className={`badge ${sat.dock === "sensor" ? "ok" : ""}`}>
                    Dock: {sat.dock}
                  </span>
                  {(sat.capabilities.irTx || sat.forceIrTx) && (
                    <span className="badge ok">IR TX{sat.forceIrTx ? " (forced)" : ""}</span>
                  )}
                  {sat.capabilities.irRx && <span className="badge ok">IR Learn</span>}
                  {sat.capabilities.radar && (
                    <span className={`badge ${sat.presence ? "ok" : ""}`}>
                      Radar: {sat.presence ? "Present" : "Clear"}
                    </span>
                  )}
                  {typeof sat.temperatureC === "number" && (
                    <span className="badge">
                      {sat.temperatureC.toFixed(1)}°C
                      {typeof sat.humidityPct === "number" ? ` / ${Math.round(sat.humidityPct)}%` : ""}
                    </span>
                  )}
                </div>
                {!sat.capabilities.irTx && (
                  <div style={{ marginTop: 8 }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.8rem" }}>
                      <input
                        type="checkbox"
                        checked={sat.forceIrTx}
                        disabled={saving}
                        onChange={() => void handleToggleForceIr(sat)}
                      />
                      Force IR Blaster enabled (external Pmod LED on GPIO 39)
                    </label>
                  </div>
                )}
                {typeof sat.lastLatencyMs === "number" && (
                  <div className="muted mono" style={{ marginTop: 6 }}>
                    Last action latency: {sat.lastLatencyMs} ms
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <h2>
          <LayoutGrid size={16} style={{ verticalAlign: "-2px", marginRight: 6 }} />
          BOX-3 Touchscreen &amp; Quick Controls (Swipe Page 2)
        </h2>
        <p className="muted">
          Page 1 shows the live clock, temperature, and animated Homer eyes (tap anywhere to speak).
          Swipe left on your BOX-3 for up to 4 instant Home Assistant or IR Remote buttons.
        </p>

        {notice && (
          <div className={`alert ${notice.kind}`} style={{ marginBottom: 14 }}>
            <CheckCircle2 size={15} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            {notice.text}
          </div>
        )}

        <div className="field" style={{ maxWidth: 460 }}>
          <label htmlFor="box3-temp-sensor">Temperature Sensor (Home Screen)</label>
          <select
            id="box3-temp-sensor"
            value={tempEntity}
            onChange={(e) => setTempEntity(e.target.value)}
          >
            <option value="">Auto-detect HA °C sensor (falls back to Sensor Dock AHT30)</option>
            {tempSensors.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.id}) — {s.state ?? ""}
              </option>
            ))}
          </select>
        </div>

        <div
          className="card"
          style={{ background: "var(--surface-2)", padding: 12, marginTop: 12 }}
        >
          <strong style={{ display: "block", marginBottom: 6 }}>
            Radar Display Auto-Sleep (Sensor Dock AT581X)
          </strong>
          <p className="muted" style={{ marginTop: 0, marginBottom: 10, fontSize: 13 }}>
            Automatically turns the BOX-3 backlight completely off (0%) when no motion is detected.
            Wakes immediately on radar presence, wake word, or first screen tap.
          </p>
          <div className="field" style={{ marginBottom: 10 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={screenOffEnabled}
                onChange={(e) => setScreenOffEnabled(e.target.checked)}
              />
              Turn screen completely off (0%) when idle without motion
            </label>
          </div>
          <div className="grid-2">
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="box3-dim-sec">Dim screen (18%) after (seconds, 0 = skip dim)</label>
              <input
                id="box3-dim-sec"
                type="number"
                min={0}
                max={3600}
                value={dimAfterSec}
                onChange={(e) => setDimAfterSec(Number(e.target.value))}
              />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="box3-off-sec">Turn screen OFF (0%) after (seconds)</label>
              <input
                id="box3-off-sec"
                type="number"
                min={5}
                max={3600}
                disabled={!screenOffEnabled}
                value={offAfterSec}
                onChange={(e) => setOffAfterSec(Number(e.target.value))}
              />
            </div>
          </div>
        </div>

        <div className="grid-2" style={{ marginTop: 12 }}>
          {tiles.map((tile, idx) => (
            <div key={idx} className="card" style={{ background: "var(--surface-2)", padding: 12 }}>
              <strong style={{ display: "block", marginBottom: 8 }}>Quick Tile #{idx + 1}</strong>
              <div className="field">
                <label>Home Assistant Entity or IR Command</label>
                <select
                  value={tile.entityId}
                  onChange={(e) => updateTile(idx, { entityId: e.target.value })}
                >
                  <option value="">(Unused / Auto)</option>
                  {irCommandOptions.length > 0 && (
                    <optgroup label="IR Blaster Commands">
                      {irCommandOptions.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label="Home Assistant Entities">
                    {controllableEntities.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name} ({e.id})
                      </option>
                    ))}
                  </optgroup>
                </select>
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Short Button Label (max 20 chars)</label>
                <input
                  type="text"
                  maxLength={20}
                  placeholder="e.g. TV Power / Woonkamer"
                  value={tile.label}
                  onChange={(e) => updateTile(idx, { label: e.target.value })}
                />
              </div>
            </div>
          ))}
        </div>

        <div style={{ marginTop: 14 }}>
          <button className="btn primary" disabled={saving} onClick={() => void handleSave()}>
            <Save size={15} /> {saving ? "Saving..." : "Save & Push to BOX-3"}
          </button>
        </div>
      </div>
    </div>
  );
}
