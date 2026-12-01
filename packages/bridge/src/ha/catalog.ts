import {
  ControllableDomainsDefault,
  ExposedTarget,
  HomerConfig
} from "@homer/shared";

export interface HaEntityState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed?: string;
  last_updated?: string;
}

export interface HaEntityRegistryEntry {
  entity_id: string;
  name?: string | null;
  original_name?: string | null;
  area_id?: string | null;
  aliases?: string[];
  disabled_by?: string | null;
  hidden_by?: string | null;
}

export interface HaAreaRegistryEntry {
  area_id: string;
  name: string;
  aliases?: string[];
}

export interface EntityInventoryItem {
  id: string;
  kind: "entity" | "area";
  domain: string;
  name: string;
  areaName?: string;
  state?: string;
  haExposed: boolean;
  exposed: boolean;
}

const CONTROLLABLE_SET = new Set<string>(ControllableDomainsDefault);

export function getEntityDomain(entityId: string): string {
  const dot = entityId.indexOf(".");
  return dot > 0 ? entityId.slice(0, dot) : "homeassistant";
}

export function buildExposedCatalog(params: {
  states: Map<string, HaEntityState>;
  entityRegistry: Map<string, HaEntityRegistryEntry>;
  areaRegistry: Map<string, HaAreaRegistryEntry>;
  haExposedIds: Set<string>;
  config: HomerConfig["entities"];
}): { exposed: ExposedTarget[]; inventory: EntityInventoryItem[] } {
  const { states, entityRegistry, areaRegistry, haExposedIds, config } = params;
  const maxTargets = Math.min(255, Math.max(1, config.maxTargets));
  const allowedDomains = new Set(config.allowedDomains);
  const includedSet = new Set(config.includedEntityIds);
  const excludedSet = new Set(config.excludedEntityIds);

  const areaTargets: ExposedTarget[] = [];
  const inventory: EntityInventoryItem[] = [];

  if (config.includeAreas) {
    const sortedAreas = [...areaRegistry.values()].sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const area of sortedAreas) {
      const targetId = `area:${area.area_id}`;
      const isExcluded = excludedSet.has(targetId);
      const target: ExposedTarget = {
        id: targetId,
        kind: "area",
        domain: "area",
        name: area.name,
        areaName: area.name,
        aliases: area.aliases ?? [],
        description: `Area ${area.name}${area.aliases?.length ? ` (${area.aliases.join(", ")})` : ""}`
      };
      if (!isExcluded) {
        areaTargets.push(target);
      }
      inventory.push({
        id: targetId,
        kind: "area",
        domain: "area",
        name: area.name,
        areaName: area.name,
        haExposed: true,
        exposed: !isExcluded
      });
    }
  }

  interface Candidate {
    priority: number;
    target: ExposedTarget;
    haExposed: boolean;
  }

  const candidates: Candidate[] = [];
  const sortedStates = [...states.values()].sort((a, b) =>
    a.entity_id.localeCompare(b.entity_id)
  );

  for (const st of sortedStates) {
    const reg = entityRegistry.get(st.entity_id);
    if (reg?.disabled_by || reg?.hidden_by) {
      continue;
    }

    const domain = getEntityDomain(st.entity_id);
    const areaName = reg?.area_id ? areaRegistry.get(reg.area_id)?.name : undefined;
    const friendlyName =
      reg?.name ||
      (typeof st.attributes.friendly_name === "string" ? st.attributes.friendly_name : "") ||
      reg?.original_name ||
      st.entity_id;
    const aliases = reg?.aliases ?? [];
    const unit =
      typeof st.attributes.unit_of_measurement === "string"
        ? st.attributes.unit_of_measurement
        : undefined;
    const haExposed = haExposedIds.has(st.entity_id);
    const explicitlyIncluded = includedSet.has(st.entity_id);
    const explicitlyExcluded = excludedSet.has(st.entity_id);
    const isControllable = CONTROLLABLE_SET.has(domain);
    const isAllowedDomain = allowedDomains.has(domain);

    const eligible =
      !explicitlyExcluded &&
      (explicitlyIncluded ||
        (isAllowedDomain &&
          (isControllable || !config.preferHaExposed || haExposedIds.size === 0 || haExposed)));

    const descParts = [friendlyName];
    if (areaName) descParts.push(`in ${areaName}`);
    descParts.push(`[${domain}]`);
    if (aliases.length > 0) descParts.push(`(${aliases.join(", ")})`);

    const target: ExposedTarget = {
      id: st.entity_id,
      kind: "entity",
      domain,
      name: friendlyName,
      areaName,
      aliases,
      description: descParts.join(" "),
      currentState: st.state,
      unitOfMeasurement: unit
    };

    if (eligible) {
      let priority = 3;
      if (explicitlyIncluded) priority = 0;
      else if (haExposed && isControllable) priority = 1;
      else if (isControllable) priority = 2;
      else if (haExposed) priority = 2;
      candidates.push({ priority, target, haExposed });
    }

    inventory.push({
      id: st.entity_id,
      kind: "entity",
      domain,
      name: friendlyName,
      areaName,
      state: st.state,
      haExposed,
      exposed: false
    });
  }

  candidates.sort((a, b) =>
    a.priority !== b.priority
      ? a.priority - b.priority
      : a.target.name.localeCompare(b.target.name)
  );

  const exposed: ExposedTarget[] = [];
  for (const area of areaTargets) {
    if (exposed.length >= maxTargets) break;
    exposed.push(area);
  }
  for (const c of candidates) {
    if (exposed.length >= maxTargets) break;
    exposed.push(c.target);
  }

  const exposedIdSet = new Set(exposed.map((t) => t.id));
  for (const item of inventory) {
    item.exposed = exposedIdSet.has(item.id);
  }

  return { exposed, inventory };
}
