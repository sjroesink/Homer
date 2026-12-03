import { useEffect, useState } from "react";
import {
  Activity,
  Cpu,
  ListFilter,
  Mic,
  Radio,
  Sliders,
  Tv
} from "lucide-react";
import {
  HOMER_VERSION,
  HealthResponse,
  PipelineTrace,
  PublicHomerConfig,
  SatelliteInfo
} from "@homer/shared";
import { homerApi, subscribeHomerEvents } from "./api/client";
import { EntitiesView } from "./components/EntitiesView";
import { FlasherView } from "./components/FlasherView";
import { IrDevicesView } from "./components/IrDevicesView";
import { ProvidersView } from "./components/ProvidersView";
import { SatellitesView } from "./components/SatellitesView";
import { TestConsoleView } from "./components/TestConsoleView";
import { WakeWordsView } from "./components/WakeWordsView";

type TabId = "flasher" | "wakewords" | "ir" | "providers" | "entities" | "test" | "satellites";

export function App() {
  const [tab, setTab] = useState<TabId>("flasher");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [config, setConfig] = useState<PublicHomerConfig | null>(null);
  const [satellites, setSatellites] = useState<SatelliteInfo[]>([]);
  const [traces, setTraces] = useState<PipelineTrace[]>([]);

  useEffect(() => {
    void homerApi.getHealth().then(setHealth).catch(() => undefined);
    void homerApi.getConfig().then(setConfig).catch(() => undefined);
    void homerApi.getSatellites().then(setSatellites).catch(() => undefined);
    void homerApi.getTraces().then(setTraces).catch(() => undefined);

    return subscribeHomerEvents((ev) => {
      if (ev.type === "health") setHealth(ev.health);
      if (ev.type === "satellites") setSatellites(ev.satellites);
      if (ev.type === "trace") {
        setTraces((prev) =>
          prev.some((t) => t.id === ev.trace.id) ? prev : [ev.trace, ...prev].slice(0, 50)
        );
      }
    });
  }, []);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <img
            src="favicon.png"
            alt="Homer"
            width={34}
            height={34}
            style={{ borderRadius: 8, display: "block" }}
          />
          <div>
            <h1>Homer</h1>
            <span>ESP32-S3-BOX-3 · Decision API Assistant · v{HOMER_VERSION}</span>
          </div>
        </div>

        <div className="status-pills">
          <span className="pill">
            <span className={`dot ${health?.haConnected ? "ok" : "warn"}`} />
            HA {health?.haConnected ? "Connected" : "Offline"}
          </span>
          <span className="pill">
            Decision:{" "}
            <strong className="mono">
              {health?.activeDecisionProvider ?? config?.decision.activeProvider ?? "jev"}
            </strong>
          </span>
          <span className="pill">
            Targets:{" "}
            <strong className="mono">
              {health?.exposedTargetsCount ?? 0}/{health?.maxTargets ?? 255}
            </strong>
          </span>
          <span className="pill">
            <span className={`dot ${satellites.length > 0 ? "ok" : "warn"}`} />
            BOX-3: {satellites.length}
          </span>
        </div>
      </header>

      <nav className="nav-bar">
        <button
          className={`nav-btn ${tab === "flasher" ? "active" : ""}`}
          onClick={() => setTab("flasher")}
        >
          <Cpu size={15} /> USB Flasher
        </button>
        <button
          className={`nav-btn ${tab === "wakewords" ? "active" : ""}`}
          onClick={() => setTab("wakewords")}
        >
          <Mic size={15} /> Wake Words
        </button>
        <button
          className={`nav-btn ${tab === "ir" ? "active" : ""}`}
          onClick={() => setTab("ir")}
        >
          <Tv size={15} /> IR Devices
        </button>
        <button
          className={`nav-btn ${tab === "providers" ? "active" : ""}`}
          onClick={() => setTab("providers")}
        >
          <Sliders size={15} /> Providers & Settings
        </button>
        <button
          className={`nav-btn ${tab === "entities" ? "active" : ""}`}
          onClick={() => setTab("entities")}
        >
          <ListFilter size={15} /> Entities ({health?.exposedTargetsCount ?? 0}/255)
        </button>
        <button
          className={`nav-btn ${tab === "test" ? "active" : ""}`}
          onClick={() => setTab("test")}
        >
          <Activity size={15} /> Test & Latency ({traces.length})
        </button>
        <button
          className={`nav-btn ${tab === "satellites" ? "active" : ""}`}
          onClick={() => setTab("satellites")}
        >
          <Radio size={15} /> Satellites ({satellites.length})
        </button>
      </nav>

      <main className="main-content">
        {tab === "flasher" && <FlasherView />}
        {tab === "wakewords" && <WakeWordsView />}
        {tab === "ir" && <IrDevicesView satellites={satellites} />}
        {tab === "providers" && (
          <ProvidersView
            config={config}
            onUpdated={(next) => {
              setConfig(next);
              void homerApi.getHealth().then(setHealth).catch(() => undefined);
            }}
          />
        )}
        {tab === "entities" && (
          <EntitiesView
            config={config}
            onConfigUpdated={(next) => {
              setConfig(next);
              void homerApi.getHealth().then(setHealth).catch(() => undefined);
            }}
          />
        )}
        {tab === "test" && (
          <TestConsoleView
            traces={traces}
            onNewTrace={(t) =>
              setTraces((prev) => (prev.some((x) => x.id === t.id) ? prev : [t, ...prev]))
            }
          />
        )}
        {tab === "satellites" && (
          <SatellitesView
            satellites={satellites}
            config={config}
            onConfigUpdated={(next) => setConfig(next)}
          />
        )}
      </main>
    </div>
  );
}
