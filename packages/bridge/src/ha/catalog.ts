import {
  ControllableDomainsDefault,
  ExposedTarget,
  ExposedTargetKind,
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
  device_id?: string | null;
  aliases?: string[];
  labels?: string[];
  disabled_by?: string | null;
  hidden_by?: string | null;
}

export interface HaDeviceRegistryEntry {
  id: string;
  name?: string | null;
  name_by_user?: string | null;
  area_id?: string | null;
  labels?: string[];
}

export interface HaAreaRegistryEntry {
  area_id: string;
  name: string;
  floor_id?: string | null;
  aliases?: string[];
}

export interface HaFloorRegistryEntry {
  floor_id: string;
  name: string;
  aliases?: string[];
  level?: number | null;
}

export interface HaLabelRegistryEntry {
  label_id: string;
  name: string;
  description?: string | null;
}

export interface EntityInventoryItem {
  id: string;
  kind: ExposedTargetKind;
  domain: string;
  name: string;
  areaName?: string;
  floorName?: string;
  labels?: string[];
  memberCount?: number;
  state?: string;
  haExposed: boolean;
  exposed: boolean;
}

export interface CatalogBuildResult {
  exposed: ExposedTarget[];
  inventory: EntityInventoryItem[];
  groupMembers: Map<string, string[]>;
}

const CONTROLLABLE_SET = new Set<string>(ControllableDomainsDefault);

const GLOBAL_DOMAIN_META: Record<
  string,
  { name: string; aliases: string[]; description: string }
> = {
  light: {
    name: "Alle verlichting",
    aliases: ["Alle lampen", "Verlichting", "All lights"],
    description: "Alle verlichting / alle lampen / all lights [group]"
  },
  cover: {
    name: "Alle rolluiken",
    aliases: ["Alle gordijnen", "Alle zonwering", "All covers", "All blinds"],
    description: "Alle rolluiken / gordijnen / zonwering / all covers [group]"
  },
  climate: {
    name: "Alle verwarming",
    aliases: ["Alle thermostaten", "All climate", "All heating"],
    description: "Alle verwarming / thermostaten / all climate [group]"
  },
  media_player: {
    name: "Alle media",
    aliases: ["Alle speakers", "Alle muziek", "All media players"],
    description: "Alle media / speakers / muziek / all media players [group]"
  },
  fan: {
    name: "Alle ventilatoren",
    aliases: ["All fans"],
    description: "Alle ventilatoren / all fans [group]"
  },
  switch: {
    name: "Alle schakelaars",
    aliases: ["Alle stopcontacten", "All switches"],
    description: "Alle schakelaars / stopcontacten / all switches [group]"
  }
};

export function getEntityDomain(entityId: string): string {
  const dot = entityId.indexOf(".");
  return dot > 0 ? entityId.slice(0, dot) : "homeassistant";
}

export function isGroupTargetId(targetId: string): boolean {
  return (
    targetId.startsWith("all:") ||
    targetId.startsWith("floor:") ||
    targetId.startsWith("floor_light:") ||
    targetId.startsWith("area:") ||
    targetId.startsWith("area_light:") ||
    targetId.startsWith("label:")
  );
}

export function buildExposedCatalog(params: {
  states: Map<string, HaEntityState>;
  entityRegistry: Map<string, HaEntityRegistryEntry>;
  deviceRegistry?: Map<string, HaDeviceRegistryEntry>;
  areaRegistry: Map<string, HaAreaRegistryEntry>;
  floorRegistry?: Map<string, HaFloorRegistryEntry>;
  labelRegistry?: Map<string, HaLabelRegistryEntry>;
  haExposedIds: Set<string>;
  config: HomerConfig["entities"];
}): CatalogBuildResult {
  const {
    states,
    entityRegistry,
    deviceRegistry = new Map<string, HaDeviceRegistryEntry>(),
    areaRegistry,
    floorRegistry = new Map<string, HaFloorRegistryEntry>(),
    labelRegistry = new Map<string, HaLabelRegistryEntry>(),
    haExposedIds,
    config
  } = params;

  const maxTargets = Math.min(255, Math.max(1, config.maxTargets));
  const allowedDomains = new Set(config.allowedDomains);
  const includedSet = new Set(config.includedEntityIds);
  const excludedSet = new Set(config.excludedEntityIds);

  interface Candidate {
    priority: number;
    target: ExposedTarget;
    haExposed: boolean;
    isControllable: boolean;
    areaId?: string;
    floorId?: string;
    labels: string[];
  }

  const candidates: Candidate[] = [];
  const entityInventory: EntityInventoryItem[] = [];
  const sortedStates = [...states.values()].sort((a, b) =>
    a.entity_id.localeCompare(b.entity_id)
  );

  for (const st of sortedStates) {
    const reg = entityRegistry.get(st.entity_id);
    if (reg?.disabled_by || reg?.hidden_by) {
      continue;
    }

    const device = reg?.device_id ? deviceRegistry.get(reg.device_id) : undefined;
    const domain = getEntityDomain(st.entity_id);
    const areaId = (reg?.area_id || device?.area_id || undefined) ?? undefined;
    const areaEntry = areaId ? areaRegistry.get(areaId) : undefined;
    const areaName = areaEntry?.name;
    const floorId = areaEntry?.floor_id || undefined;
    const floorEntry = floorId ? floorRegistry.get(floorId) : undefined;
    const floorName = floorEntry?.name;

    const labelSet = new Set<string>();
    for (const l of reg?.labels ?? []) {
      if (l) labelSet.add(l);
    }
    for (const l of device?.labels ?? []) {
      if (l) labelSet.add(l);
    }
    const labels = [...labelSet];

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
    if (floorName) descParts.push(`(${floorName})`);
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
      candidates.push({
        priority,
        target,
        haExposed,
        isControllable,
        areaId,
        floorId,
        labels
      });
    }

    entityInventory.push({
      id: st.entity_id,
      kind: "entity",
      domain,
      name: friendlyName,
      areaName,
      floorName,
      labels: labels.length > 0 ? labels : undefined,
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

  // Build group memberships from controllable eligible candidates
  const controllableCandidates = candidates.filter((c) => c.isControllable);
  const byDomain = new Map<string, Candidate[]>();
  const byFloor = new Map<string, Candidate[]>();
  const byFloorLight = new Map<string, Candidate[]>();
  const byArea = new Map<string, Candidate[]>();
  const byAreaLight = new Map<string, Candidate[]>();
  const byLabel = new Map<string, Candidate[]>();

  for (const c of controllableCandidates) {
    const domList = byDomain.get(c.target.domain) ?? [];
    domList.push(c);
    byDomain.set(c.target.domain, domList);

    if (c.floorId) {
      const flList = byFloor.get(c.floorId) ?? [];
      flList.push(c);
      byFloor.set(c.floorId, flList);
      if (c.target.domain === "light") {
        const flLight = byFloorLight.get(c.floorId) ?? [];
        flLight.push(c);
        byFloorLight.set(c.floorId, flLight);
      }
    }

    if (c.areaId) {
      const arList = byArea.get(c.areaId) ?? [];
      arList.push(c);
      byArea.set(c.areaId, arList);
      if (c.target.domain === "light") {
        const arLight = byAreaLight.get(c.areaId) ?? [];
        arLight.push(c);
        byAreaLight.set(c.areaId, arLight);
      }
    }

    for (const labelId of c.labels) {
      const lbList = byLabel.get(labelId) ?? [];
      lbList.push(c);
      byLabel.set(labelId, lbList);
    }
  }

  const groupTargets: ExposedTarget[] = [];
  const groupInventory: EntityInventoryItem[] = [];
  const groupMembers = new Map<string, string[]>();

  const registerGroup = (
    target: ExposedTarget,
    members: Candidate[],
    extra?: { floorName?: string }
  ) => {
    const isExcluded = excludedSet.has(target.id);
    groupMembers.set(
      target.id,
      members.map((m) => m.target.id).sort((a, b) => a.localeCompare(b))
    );
    if (!isExcluded) {
      groupTargets.push(target);
    }
    groupInventory.push({
      id: target.id,
      kind: target.kind,
      domain: target.domain,
      name: target.name,
      areaName: target.areaName,
      floorName: extra?.floorName,
      memberCount: members.length,
      haExposed: true,
      exposed: false
    });
  };

  // 1. Global domain groups (all:light, all:cover, etc.)
  if (config.includeGlobalGroups) {
    for (const [domain, meta] of Object.entries(GLOBAL_DOMAIN_META)) {
      const members = byDomain.get(domain);
      if (!members || members.length === 0) continue;
      registerGroup(
        {
          id: `all:${domain}`,
          kind: "group",
          domain,
          name: meta.name,
          aliases: meta.aliases,
          description: `${meta.description} (${members.length})`
        },
        members
      );
    }
  }

  // 2. Floor groups (floor_light:<id>, floor:<id>)
  if (config.includeFloors) {
    const sortedFloors = [...floorRegistry.values()].sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const floor of sortedFloors) {
      const aliasText = floor.aliases?.length ? ` (${floor.aliases.join(", ")})` : "";
      const lightMembers = byFloorLight.get(floor.floor_id) ?? [];
      if (lightMembers.length > 0) {
        registerGroup(
          {
            id: `floor_light:${floor.floor_id}`,
            kind: "group",
            domain: "light",
            name: `Verlichting ${floor.name}`,
            aliases: [
              `Alle verlichting ${floor.name}`,
              `Alle lampen ${floor.name}`,
              `Lights ${floor.name}`,
              ...(floor.aliases ?? []).map((a) => `Verlichting ${a}`)
            ],
            description: `Alle verlichting op ${floor.name} / lampen ${floor.name} / lights on ${floor.name}${aliasText} [group]`
          },
          lightMembers,
          { floorName: floor.name }
        );
      }

      const floorMembers = byFloor.get(floor.floor_id) ?? [];
      if (floorMembers.length > 0) {
        registerGroup(
          {
            id: `floor:${floor.floor_id}`,
            kind: "group",
            domain: "floor",
            name: floor.name,
            aliases: [`Verdieping ${floor.name}`, `Alles ${floor.name}`, ...(floor.aliases ?? [])],
            description: `Verdieping ${floor.name} / alles op ${floor.name} / floor ${floor.name}${aliasText} [group]`
          },
          floorMembers,
          { floorName: floor.name }
        );
      }
    }
  }

  // 3. Label groups (label:<id>)
  if (config.includeLabels) {
    const labelIds = [...byLabel.keys()].sort((a, b) => {
      const nameA = labelRegistry.get(a)?.name ?? a;
      const nameB = labelRegistry.get(b)?.name ?? b;
      return nameA.localeCompare(nameB);
    });
    for (const labelId of labelIds) {
      const members = byLabel.get(labelId) ?? [];
      if (members.length === 0) continue;
      const labelEntry = labelRegistry.get(labelId);
      const labelName = labelEntry?.name || labelId;
      registerGroup(
        {
          id: `label:${labelId}`,
          kind: "group",
          domain: "label",
          name: labelName,
          aliases: [`Alle ${labelName}`, `All ${labelName}`],
          description: `${labelName} / alle ${labelName} [label group]`
        },
        members
      );
    }
  }

  // 4. Area & Area-Light groups (area_light:<id>, area:<id>)
  if (config.includeAreas) {
    const sortedAreas = [...areaRegistry.values()].sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const area of sortedAreas) {
      const floorName = area.floor_id ? floorRegistry.get(area.floor_id)?.name : undefined;
      const areaMembers = byArea.get(area.area_id) ?? [];
      const areaLights = byAreaLight.get(area.area_id) ?? [];
      const hasNonLights = areaMembers.length > areaLights.length;

      // Emit dedicated area_light target when the area has multiple lights or mixed devices
      if (areaLights.length > 0 && (areaLights.length >= 2 || hasNonLights)) {
        registerGroup(
          {
            id: `area_light:${area.area_id}`,
            kind: "group",
            domain: "light",
            name: `Verlichting ${area.name}`,
            areaName: area.name,
            aliases: [`Lampen ${area.name}`, `Alle lampen ${area.name}`, `Lights ${area.name}`],
            description: `Verlichting in ${area.name} / lampen ${area.name} / lights in ${area.name} [group]`
          },
          areaLights,
          { floorName }
        );
      }

      registerGroup(
        {
          id: `area:${area.area_id}`,
          kind: "area",
          domain: "area",
          name: area.name,
          areaName: area.name,
          aliases: area.aliases ?? [],
          description: `Area ${area.name}${area.aliases?.length ? ` (${area.aliases.join(", ")})` : ""}${floorName ? ` on ${floorName}` : ""}`
        },
        areaMembers,
        { floorName }
      );
    }
  }

  // Enforce 255-choice cap: groups first, then prioritized individual entities
  const exposed: ExposedTarget[] = [];
  for (const g of groupTargets) {
    if (exposed.length >= maxTargets) break;
    exposed.push(g);
  }
  for (const c of candidates) {
    if (exposed.length >= maxTargets) break;
    exposed.push(c.target);
  }

  const exposedIdSet = new Set(exposed.map((t) => t.id));
  // Ensure groupMembers strictly contains only entities that made it into the exposed set
  for (const [groupId, memberIds] of groupMembers.entries()) {
    groupMembers.set(
      groupId,
      memberIds.filter((id) => exposedIdSet.has(id))
    );
  }

  const inventory = [...groupInventory, ...entityInventory];
  for (const item of inventory) {
    item.exposed = exposedIdSet.has(item.id);
    if (groupMembers.has(item.id)) {
      item.memberCount = groupMembers.get(item.id)?.length ?? 0;
    }
  }

  return { exposed, inventory, groupMembers };
}
