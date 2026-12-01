import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { PublicHomerConfig } from "@homer/shared";
import { HaEntitiesResponse, homerApi } from "../api/client";

interface EntitiesViewProps {
  config: PublicHomerConfig | null;
  onConfigUpdated: (next: PublicHomerConfig) => void;
}

export function EntitiesView({ config, onConfigUpdated }: EntitiesViewProps) {
  const [data, setData] = useState<HaEntitiesResponse | null>(null);
  const [search, setSearch] = useState("");
  const [domainFilter, setDomainFilter] = useState("all");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const res = await homerApi.getEntities();
    setData(res);
  };

  useEffect(() => {
    void load().catch(() => undefined);
  }, []);

  const domains = useMemo(() => {
    const set = new Set<string>();
    for (const item of data?.inventory ?? []) {
      set.add(item.domain);
    }
    return [...set].sort();
  }, [data]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.inventory ?? []).filter((item) => {
      if (domainFilter !== "all" && item.domain !== domainFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.areaName?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [data, search, domainFilter]);

  const toggleEntity = async (entityId: string, currentlyExposed: boolean) => {
    if (!config) return;
    setBusy(true);
    try {
      const included = new Set(config.entities.includedEntityIds);
      const excluded = new Set(config.entities.excludedEntityIds);
      if (currentlyExposed) {
        included.delete(entityId);
        excluded.add(entityId);
      } else {
        excluded.delete(entityId);
        included.add(entityId);
      }
      const nextCfg = await homerApi.updateConfig({
        entities: {
          includedEntityIds: [...included],
          excludedEntityIds: [...excluded]
        }
      });
      onConfigUpdated(nextCfg);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const count = data?.exposedCount ?? 0;
  const max = data?.maxTargets ?? 255;
  const pct = Math.min(100, Math.round((count / max) * 100));

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 10 }}>
        <div>
          <h2>Home Assistant Target Curation</h2>
          <p className="muted" style={{ margin: 0 }}>
            Exposed targets sent to the Decision API (capped at {max} for single-call speed).
          </p>
        </div>
        <button className="btn" onClick={() => void load()}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      <div style={{ marginBottom: 14 }}>
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 5 }}>
          <span className="muted">Decision API Choice Capacity</span>
          <strong className="mono">
            {count} / {max} targets
          </strong>
        </div>
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div className="grid-2" style={{ marginBottom: 12 }}>
        <input
          type="text"
          placeholder="Search entity name, area, or id..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select value={domainFilter} onChange={(e) => setDomainFilter(e.target.value)}>
          <option value="all">All domains</option>
          {domains.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </div>

      <table>
        <thead>
          <tr>
            <th>Exposed</th>
            <th>Name</th>
            <th>Target ID</th>
            <th>Area</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          {filtered.length === 0 ? (
            <tr>
              <td colSpan={5} className="muted">
                {data?.connected
                  ? "No entities match the current filter."
                  : "Connect Home Assistant in Providers & Settings to populate entities."}
              </td>
            </tr>
          ) : (
            filtered.slice(0, 150).map((item) => (
              <tr key={item.id}>
                <td>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={item.exposed}
                    onChange={() => void toggleEntity(item.id, item.exposed)}
                  />
                </td>
                <td>{item.name}</td>
                <td className="mono">{item.id}</td>
                <td className="muted">{item.areaName ?? "—"}</td>
                <td>
                  <span className="badge mono">{item.state ?? "area"}</span>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
