import { useEffect, useState } from "react";
import { CheckCircle2, LayoutGrid, Mic, MicOff, Save } from "lucide-react";
import { PublicHomerConfig, QuickTileConfig, SatelliteInfo } from "@homer/shared";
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
  const [tempEntity, setTempEntity] = useState(config?.dashboard.temperatureEntityId ?? "");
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
  }, []);

  useEffect(() => {
    if (!config) return;
    setTempEntity(config.dashboard.temperatureEntityId ?? "");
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

  const updateTile = (idx: number, patch: Partial<QuickTileConfig>) => {
    setTiles((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        const merged = { ...item, ...patch };
        if (patch.entityId && !merged.label) {
          const found = controllableEntities.find((e) => e.id === patch.entityId);
          if (found) merged.label = found.name.slice(0, 20);
        }
        return merged;
      })
    );
  };

  const handleSave = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const cleanedTiles = tiles
        .filter((t) => t.entityId.trim().length > 0)
        .map((t) => {
          const found = controllableEntities.find((e) => e.id === t.entityId);
          return {
            entityId: t.entityId.trim(),
            label: (t.label.trim() || found?.name || t.entityId).slice(0, 24)
          };
        });
      const updated = await homerApi.updateConfig({
        dashboard: {
          temperatureEntityId: tempEntity.trim(),
          tiles: cleanedTiles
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
                  {sat.wakeWordId ? ` · Wake: ${sat.wakeWordId}` : ""}
                </div>
                {typeof sat.lastLatencyMs === "number" && (
                  <div className="muted mono">Last action latency: {sat.lastLatencyMs} ms</div>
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
          Swipe left on your BOX-3 for up to 4 instant Home Assistant toggle tiles. Leave empty to
          auto-fill from your first 4 exposed devices.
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
            <option value="">Auto-detect first °C sensor (prefers woonkamer/living)</option>
            {tempSensors.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.id}) — {s.state ?? ""}
              </option>
            ))}
          </select>
        </div>

        <div className="grid-2" style={{ marginTop: 12 }}>
          {tiles.map((tile, idx) => (
            <div key={idx} className="card" style={{ background: "var(--surface-2)", padding: 12 }}>
              <strong style={{ display: "block", marginBottom: 8 }}>Quick Tile #{idx + 1}</strong>
              <div className="field">
                <label>Home Assistant Entity</label>
                <select
                  value={tile.entityId}
                  onChange={(e) => updateTile(idx, { entityId: e.target.value })}
                >
                  <option value="">(Unused / Auto)</option>
                  {controllableEntities.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name} ({e.id})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Short Button Label (max 20 chars)</label>
                <input
                  type="text"
                  maxLength={20}
                  placeholder="e.g. Woonkamer"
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
