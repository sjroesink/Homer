import { useEffect, useState } from "react";
import { CheckCircle2, Plus, Radio, Search, Send, Trash2, Tv, Waves } from "lucide-react";
import {
  HarmonyDeviceProfile,
  IrCommand,
  IrDevice,
  IrDeviceCategory,
  SatelliteInfo
} from "@homer/shared";
import { HarmonyManufacturer, HarmonyModel, homerApi } from "../api/client";

interface IrDevicesViewProps {
  satellites: SatelliteInfo[];
}

const DEFAULT_SELECTED_COMMANDS = new Set([
  "PowerOn",
  "PowerOff",
  "PowerToggle",
  "VolumeUp",
  "VolumeDown",
  "Mute",
  "InputHdmi1",
  "InputHdmi2",
  "InputHdmi3",
  "InputHdmi4"
]);

export function IrDevicesView({ satellites }: IrDevicesViewProps) {
  const [devices, setDevices] = useState<IrDevice[]>([]);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Harmony search state
  const [mfrQuery, setMfrQuery] = useState("");
  const [manufacturers, setManufacturers] = useState<HarmonyManufacturer[]>([]);
  const [selectedMfr, setSelectedMfr] = useState<HarmonyManufacturer | null>(null);
  const [modelQuery, setModelQuery] = useState("");
  const [models, setModels] = useState<HarmonyModel[]>([]);
  const [profile, setProfile] = useState<HarmonyDeviceProfile | null>(null);
  const [selectedCmdNames, setSelectedCmdNames] = useState<Set<string>>(new Set());

  // Import form
  const [importName, setImportName] = useState("");
  const [importArea, setImportArea] = useState("Woonkamer");
  const [importCategory, setImportCategory] = useState<IrDeviceCategory>("tv");
  const [importSatelliteId, setImportSatelliteId] = useState("");
  const [importVolRepeats, setImportVolRepeats] = useState(3);

  // Learn mode
  const [learnDeviceId, setLearnDeviceId] = useState<string | null>(null);
  const [learnCmdName, setLearnCmdName] = useState("");

  const irSatellites = satellites.filter((s) => s.capabilities.irTx || s.forceIrTx);

  const loadDevices = async () => {
    const list = await homerApi.getIrDevices();
    setDevices(list);
  };

  useEffect(() => {
    void loadDevices().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!importSatelliteId && irSatellites.length > 0) {
      setImportSatelliteId(irSatellites[0]!.deviceId);
    } else if (!importSatelliteId && satellites.length > 0) {
      setImportSatelliteId(satellites[0]!.deviceId);
    }
  }, [satellites, irSatellites, importSatelliteId]);

  const handleSearchManufacturers = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const list = await homerApi.searchHarmonyManufacturers(mfrQuery);
      setManufacturers(list);
      setSelectedMfr(null);
      setModels([]);
      setProfile(null);
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleSelectManufacturer = async (m: HarmonyManufacturer) => {
    setSelectedMfr(m);
    setModelQuery("");
    setProfile(null);
    setBusy(true);
    try {
      const list = await homerApi.searchHarmonyModels(m.slug, "");
      setModels(list);
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleSearchModels = async () => {
    if (!selectedMfr) return;
    setBusy(true);
    try {
      const list = await homerApi.searchHarmonyModels(selectedMfr.slug, modelQuery);
      setModels(list);
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleLoadProfile = async (m: HarmonyModel) => {
    if (!selectedMfr) return;
    setBusy(true);
    setNotice(null);
    try {
      const p = await homerApi.getHarmonyDevice(selectedMfr.slug, m.file);
      setProfile(p);
      setImportName(`${p.manufacturer} ${p.model}`.slice(0, 32));
      const initial = new Set<string>();
      for (const cmd of p.commands) {
        if (cmd.hasPronto && DEFAULT_SELECTED_COMMANDS.has(cmd.name)) {
          initial.add(cmd.name);
        }
      }
      if (initial.size === 0) {
        for (const cmd of p.commands.filter((c) => c.hasPronto).slice(0, 12)) {
          initial.add(cmd.name);
        }
      }
      setSelectedCmdNames(initial);
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const toggleCmdSelection = (name: string) => {
    setSelectedCmdNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const handleTestRaw = async (pronto: string, label: string) => {
    if (!importSatelliteId) {
      setNotice({ kind: "err", text: "Select a BOX-3 satellite first to test IR." });
      return;
    }
    setNotice(null);
    try {
      const res = await homerApi.sendRawIr(importSatelliteId, pronto, 1);
      setNotice({
        kind: "ok",
        text: `Sent "${label}" (${res.carrierHz} Hz, ${res.pulses} pulses, ${res.latencyMs} ms)`
      });
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleImportDevice = async () => {
    if (!profile || !importSatelliteId || !importName.trim()) return;
    const commands: IrCommand[] = profile.commands
      .filter((c) => c.hasPronto && c.pronto && selectedCmdNames.has(c.name))
      .map((c) => ({
        name: c.name,
        pronto: c.pronto!,
        protocol: c.protocol,
        source: "harmony",
        exposeToVoice: /^Input/i.test(c.name),
        exposeToMqtt: true
      }));

    if (commands.length === 0) {
      setNotice({ kind: "err", text: "Select at least one IR command with Pronto Hex." });
      return;
    }

    setBusy(true);
    setNotice(null);
    try {
      const created = await homerApi.createIrDevice({
        name: importName.trim(),
        area: importArea.trim(),
        category: importCategory,
        manufacturer: profile.manufacturer,
        model: profile.model,
        satelliteId: importSatelliteId,
        exposeToVoice: true,
        volumeStepRepeats: importVolRepeats,
        commands
      });
      await loadDevices();
      setProfile(null);
      setNotice({
        kind: "ok",
        text: `Imported "${created.name}" with ${created.commands.length} IR commands (voice + Quick Tiles + REST/MQTT ready!)`
      });
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleSendSaved = async (deviceId: string, cmdName: string) => {
    setNotice(null);
    try {
      const res = await homerApi.sendIrCommand(deviceId, cmdName);
      setNotice({ kind: "ok", text: `Sent ${deviceId}.${cmdName} (${res.latencyMs} ms)` });
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleToggleVoiceShortcut = async (dev: IrDevice, cmdName: string) => {
    const nextCommands = dev.commands.map((c) =>
      c.name === cmdName ? { ...c, exposeToVoice: !c.exposeToVoice } : c
    );
    await homerApi.updateIrDevice(dev.id, { commands: nextCommands });
    await loadDevices();
  };

  const handleLearnIntoDevice = async (dev: IrDevice) => {
    const trimmed = learnCmdName.trim();
    if (!trimmed) {
      setNotice({ kind: "err", text: "Enter a command name before starting IR Learn." });
      return;
    }
    setBusy(true);
    setNotice({
      kind: "ok",
      text: `Point your remote at ${dev.satelliteId} and press "${trimmed}" within 10s...`
    });
    try {
      const learned = await homerApi.learnIrCommand(dev.satelliteId, 10_000);
      if (!learned.ok || !learned.pronto) {
        setNotice({ kind: "err", text: `IR Learn failed: ${learned.reason ?? "no signal"}` });
        return;
      }
      const nextCommands: IrCommand[] = [
        ...dev.commands.filter((c) => c.name.toLowerCase() !== trimmed.toLowerCase()),
        {
          name: trimmed,
          pronto: learned.pronto,
          source: "learned",
          exposeToVoice: true,
          exposeToMqtt: true
        }
      ];
      await homerApi.updateIrDevice(dev.id, { commands: nextCommands });
      await loadDevices();
      setLearnCmdName("");
      setLearnDeviceId(null);
      setNotice({
        kind: "ok",
        text: `Learned "${trimmed}" (${learned.pulses} pulses @ ${learned.carrierHz} Hz) and saved to ${dev.name}!`
      });
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteDevice = async (id: string) => {
    setBusy(true);
    try {
      await homerApi.deleteIrDevice(id);
      await loadDevices();
      setNotice({ kind: "ok", text: `Deleted IR device "${id}".` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {notice && (
        <div className={`alert ${notice.kind}`}>
          <CheckCircle2 size={15} style={{ verticalAlign: "-2px", marginRight: 6 }} />
          {notice.text}
        </div>
      )}

      <div className="grid-2">
        {/* Left: Logitech Harmony Archive Browser */}
        <div className="card">
          <h2>
            <Search size={16} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            Import from Logitech Harmony IR Archive (278k+ devices)
          </h2>
          <p className="muted">
            On-demand lookup from <code className="mono">pickysysadmin/logitech-harmony-ir-archive</code>.
            Once imported, commands are saved locally and work 100% offline.
          </p>

          <div className="row" style={{ gap: 8, marginBottom: 10 }}>
            <input
              type="text"
              placeholder="Manufacturer (e.g. Samsung, LG, Sony, Sonos)"
              value={mfrQuery}
              onChange={(e) => setMfrQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void handleSearchManufacturers()}
              style={{ flex: 1 }}
            />
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void handleSearchManufacturers()}
            >
              Search
            </button>
          </div>

          {manufacturers.length > 0 && !selectedMfr && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
              {manufacturers.slice(0, 24).map((m) => (
                <button
                  key={m.slug}
                  className="btn"
                  style={{ padding: "5px 10px", fontSize: "0.8rem" }}
                  onClick={() => void handleSelectManufacturer(m)}
                >
                  {m.name} <span className="muted">({m.count})</span>
                </button>
              ))}
            </div>
          )}

          {selectedMfr && (
            <div style={{ marginTop: 8 }}>
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
                <strong>Manufacturer: {selectedMfr.name}</strong>
                <button className="btn" onClick={() => setSelectedMfr(null)}>
                  Change
                </button>
              </div>
              <div className="row" style={{ gap: 8, marginBottom: 10 }}>
                <input
                  type="text"
                  placeholder="Filter model (e.g. QE55, OLED, Bravia)"
                  value={modelQuery}
                  onChange={(e) => setModelQuery(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void handleSearchModels()}
                  style={{ flex: 1 }}
                />
                <button className="btn" disabled={busy} onClick={() => void handleSearchModels()}>
                  Filter
                </button>
              </div>

              <div
                style={{
                  maxHeight: 160,
                  overflowY: "auto",
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 6,
                  marginBottom: 12
                }}
              >
                {models.map((m) => (
                  <button
                    key={m.file}
                    className="btn"
                    style={{ padding: "4px 8px", fontSize: "0.78rem" }}
                    onClick={() => void handleLoadProfile(m)}
                  >
                    {m.model}
                  </button>
                ))}
              </div>
            </div>
          )}

          {profile && (
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12, marginTop: 8 }}>
              <h3>
                Configure &amp; Import: {profile.manufacturer} {profile.model}
              </h3>
              <div className="grid-2">
                <div className="field">
                  <label>Display Name (spoken target)</label>
                  <input
                    type="text"
                    value={importName}
                    onChange={(e) => setImportName(e.target.value)}
                    placeholder="Woonkamer TV"
                  />
                </div>
                <div className="field">
                  <label>Area / Room</label>
                  <input
                    type="text"
                    value={importArea}
                    onChange={(e) => setImportArea(e.target.value)}
                    placeholder="Woonkamer"
                  />
                </div>
                <div className="field">
                  <label>Category</label>
                  <select
                    value={importCategory}
                    onChange={(e) => setImportCategory(e.target.value as IrDeviceCategory)}
                  >
                    <option value="tv">TV</option>
                    <option value="soundbar">Soundbar</option>
                    <option value="receiver">AV Receiver</option>
                    <option value="ac">Air Conditioner</option>
                    <option value="fan">Fan</option>
                    <option value="projector">Projector</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div className="field">
                  <label>Target BOX-3 IR Blaster</label>
                  <select
                    value={importSatelliteId}
                    onChange={(e) => setImportSatelliteId(e.target.value)}
                  >
                    {satellites.length === 0 && <option value="box3-default">No BOX-3 online</option>}
                    {satellites.map((s) => (
                      <option key={s.deviceId} value={s.deviceId}>
                        {s.name} ({s.capabilities.irTx || s.forceIrTx ? "IR ready" : "no IR dock"})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="field" style={{ maxWidth: 200 }}>
                <label>Volume Step Repeats (voice)</label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={importVolRepeats}
                  onChange={(e) => setImportVolRepeats(Number(e.target.value))}
                />
              </div>

              <div className="muted" style={{ marginBottom: 6 }}>
                Select commands to import ({selectedCmdNames.size} selected):
              </div>
              <div
                style={{
                  maxHeight: 200,
                  overflowY: "auto",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  padding: 8,
                  marginBottom: 12
                }}
              >
                {profile.commands.map((c) => (
                  <div
                    key={c.name}
                    className="row"
                    style={{ justifyContent: "space-between", padding: "3px 0" }}
                  >
                    <label style={{ display: "flex", alignItems: "center", gap: 6, margin: 0 }}>
                      <input
                        type="checkbox"
                        disabled={!c.hasPronto}
                        checked={selectedCmdNames.has(c.name)}
                        onChange={() => toggleCmdSelection(c.name)}
                      />
                      <span className="mono">{c.name}</span>
                      {!c.hasPronto && <span className="badge">non-IR</span>}
                    </label>
                    {c.hasPronto && c.pronto && (
                      <button
                        className="btn"
                        style={{ padding: "2px 8px", fontSize: "0.75rem" }}
                        onClick={() => void handleTestRaw(c.pronto!, c.name)}
                      >
                        <Send size={11} /> Test
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <button
                className="btn primary"
                disabled={busy || !importSatelliteId || selectedCmdNames.size === 0}
                onClick={() => void handleImportDevice()}
              >
                <Plus size={15} /> Import IR Device
              </button>
            </div>
          )}
        </div>

        {/* Right: Configured IR Devices */}
        <div className="card">
          <h2>
            <Tv size={16} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            Saved IR Devices ({devices.length})
          </h2>
          <p className="muted">
            Controlled via Homer voice (<code className="mono">ir.&lt;id&gt;</code>), BOX-3 Quick
            Tiles, REST (<code className="mono">POST /api/ir/send</code>), and Home Assistant MQTT
            Discovery.
          </p>

          {devices.length === 0 ? (
            <div className="alert warn">
              No IR devices configured yet. Search your TV or soundbar on the left to import it from
              the Logitech Harmony archive!
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {devices.map((dev) => (
                <div key={dev.id} className="card" style={{ background: "var(--surface-2)" }}>
                  <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                    <div>
                      <strong>{dev.name}</strong>{" "}
                      <span className="badge">{dev.category}</span>
                      <div className="muted mono">
                        ir.{dev.id} · {dev.manufacturer} {dev.model} · Blaster: {dev.satelliteId}
                      </div>
                    </div>
                    <button
                      className="btn"
                      title="Delete IR device"
                      disabled={busy}
                      onClick={() => void handleDeleteDevice(dev.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
                    {dev.commands.map((cmd) => (
                      <div
                        key={cmd.name}
                        className="row"
                        style={{
                          gap: 4,
                          border: "1px solid var(--border)",
                          borderRadius: 6,
                          padding: "3px 6px"
                        }}
                      >
                        <button
                          className="btn"
                          style={{ padding: "2px 6px", fontSize: "0.75rem" }}
                          onClick={() => void handleSendSaved(dev.id, cmd.name)}
                        >
                          <Send size={10} /> {cmd.label || cmd.name}
                        </button>
                        <button
                          className="btn"
                          title="Toggle individual voice shortcut (ir_cmd)"
                          style={{
                            padding: "2px 5px",
                            fontSize: "0.7rem",
                            opacity: cmd.exposeToVoice ? 1 : 0.45
                          }}
                          onClick={() => void handleToggleVoiceShortcut(dev, cmd.name)}
                        >
                          <Radio size={10} />
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* Learn custom button via Sensor Dock GPIO 38 */}
                  <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid var(--border)" }}>
                    {learnDeviceId === dev.id ? (
                      <div className="row" style={{ gap: 6 }}>
                        <input
                          type="text"
                          placeholder="Button name (e.g. Ambilight)"
                          value={learnCmdName}
                          onChange={(e) => setLearnCmdName(e.target.value)}
                          style={{ flex: 1 }}
                        />
                        <button
                          className="btn primary"
                          disabled={busy}
                          onClick={() => void handleLearnIntoDevice(dev)}
                        >
                          <Waves size={13} /> Capture (10s)
                        </button>
                        <button className="btn" onClick={() => setLearnDeviceId(null)}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        className="btn"
                        style={{ fontSize: "0.78rem" }}
                        onClick={() => setLearnDeviceId(dev.id)}
                      >
                        <Waves size={12} /> Learn IR Button (GPIO 38)
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
