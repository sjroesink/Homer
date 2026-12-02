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
        (item.areaName?.toLowerCase().includes(q) ?? false) ||
        (item.floorName?.toLowerCase().includes(q) ?? false) ||
        (item.labels?.some((l) => l.toLowerCase().includes(q)) ?? false)
      );
    });
  }, [data, search, domainFilter]);

  const toggleGroupSetting = async (
    key: "includeGlobalGroups" | "includeFloors" | "includeAreas" | "includeLabels",
    currentValue: boolean
  ) => {
    if (!config) return;
    setBusy(true);
    try {
      const nextCfg = await homerApi.updateConfig({
        entities: {
          [key]: !currentValue
        }
      });
      onConfigUpdated(nextCfg);
      await load();
    } finally {
      setBusy(false);
    }
  };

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

      {config && (
        <div
          className="row"
          style={{ gap: 16, flexWrap: "wrap", marginBottom: 14, fontSize: 13 }}
        >
          <label className="row" style={{ gap: 6, cursor: "pointer" }}>
            <input
              type="checkbox"
              disabled={busy}
              checked={config.entities.includeGlobalGroups}
              onChange={() =>
                void toggleGroupSetting("includeGlobalGroups", config.entities.includeGlobalGroups)
              }
            />
            <span>Global groups (all lights, covers...)</span>
          </label>
          <label className="row" style={{ gap: 6, cursor: "pointer" }}>
            <input
              type="checkbox"
              disabled={busy}
              checked={config.entities.includeFloors}
              onChange={() =>
                void toggleGroupSetting("includeFloors", config.entities.includeFloors)
              }
            />
            <span>Floors (HA Floors)</span>
          </label>
          <label className="row" style={{ gap: 6, cursor: "pointer" }}>
            <input
              type="checkbox"
              disabled={busy}
              checked={config.entities.includeAreas}
              onChange={() =>
                void toggleGroupSetting("includeAreas", config.entities.includeAreas)
              }
            />
            <span>Areas &amp; room lights</span>
          </label>
          <label className="row" style={{ gap: 6, cursor: "pointer" }}>
            <input
              type="checkbox"
              disabled={busy}
              checked={config.entities.includeLabels}
              onChange={() =>
                void toggleGroupSetting("includeLabels", config.entities.includeLabels)
              }
            />
            <span>HA Labels</span>
          </label>
        </div>
      )}

      <div className="grid-2" style={{ marginBottom: 12 }}>
        <input
          type="text"
          placeholder="Search entity, group, area, floor, or label..."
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
            <th>Area / Floor</th>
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
            filtered.slice(0, 300).map((item) => {
              const areaLabel =
                item.areaName && item.floorName && item.areaName !== item.floorName
                  ? `${item.areaName} (${item.floorName})`
                  : item.areaName ?? item.floorName ?? "—";
              const stateBadge =
                item.kind === "entity"
                  ? item.state ?? "unknown"
                  : typeof item.memberCount === "number"
                    ? `${item.memberCount} devices`
                    : item.kind;
              return (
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
                  <td className="muted">{areaLabel}</td>
                  <td>
                    <span className="badge mono">{stateBadge}</span>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
