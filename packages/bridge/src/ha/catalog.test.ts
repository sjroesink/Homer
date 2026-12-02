import { describe, expect, it } from "vitest";
import { HomerConfigSchema } from "@homer/shared";
import {
  HaAreaRegistryEntry,
  HaDeviceRegistryEntry,
  HaEntityRegistryEntry,
  HaEntityState,
  HaFloorRegistryEntry,
  HaLabelRegistryEntry,
  buildExposedCatalog
} from "./catalog.js";

function makeStates(items: Array<[string, string, string]>): Map<string, HaEntityState> {
  return new Map(
    items.map(([entity_id, state, friendly_name]) => [
      entity_id,
      { entity_id, state, attributes: { friendly_name } }
    ])
  );
}

describe("buildExposedCatalog with device/floor/label/global groups", () => {
  it("inherits areas and labels from device_registry and synthesizes all/floor/area_light/label targets", () => {
    const states = makeStates([
      ["light.woonkamer", "off", "Woonkamer"],
      ["light.eettafel", "on", "Eettafel"],
      ["light.slaapkamer", "off", "Slaapkamer"],
      ["light.esp32_box_screen", "on", "BOX-3 Screen"],
      ["switch.tv_plug", "on", "TV Plug"],
      ["cover.woonkamer", "closed", "Rolluik Woonkamer"]
    ]);

    const entityRegistry = new Map<string, HaEntityRegistryEntry>([
      ["light.woonkamer", { entity_id: "light.woonkamer", device_id: "dev_wk", labels: [] }],
      ["light.eettafel", { entity_id: "light.eettafel", device_id: "dev_et", labels: ["sfeer"] }],
      ["light.slaapkamer", { entity_id: "light.slaapkamer", area_id: "slaapkamer" }],
      ["light.esp32_box_screen", { entity_id: "light.esp32_box_screen", area_id: "woonkamer" }],
      ["switch.tv_plug", { entity_id: "switch.tv_plug", device_id: "dev_tv" }],
      ["cover.woonkamer", { entity_id: "cover.woonkamer", area_id: "woonkamer" }]
    ]);

    const deviceRegistry = new Map<string, HaDeviceRegistryEntry>([
      ["dev_wk", { id: "dev_wk", area_id: "woonkamer", labels: ["sfeer"] }],
      ["dev_et", { id: "dev_et", area_id: "woonkamer" }],
      ["dev_tv", { id: "dev_tv", area_id: "woonkamer" }]
    ]);

    const areaRegistry = new Map<string, HaAreaRegistryEntry>([
      ["woonkamer", { area_id: "woonkamer", name: "Woonkamer", floor_id: "beneden" }],
      ["slaapkamer", { area_id: "slaapkamer", name: "Slaapkamer", floor_id: "boven" }]
    ]);

    const floorRegistry = new Map<string, HaFloorRegistryEntry>([
      ["beneden", { floor_id: "beneden", name: "Beneden", aliases: ["Begane grond"] }],
      ["boven", { floor_id: "boven", name: "Boven" }]
    ]);

    const labelRegistry = new Map<string, HaLabelRegistryEntry>([
      ["sfeer", { label_id: "sfeer", name: "Sfeerverlichting" }]
    ]);

    const cfg = HomerConfigSchema.parse({
      entities: {
        excludedEntityIds: ["light.esp32_box_screen", "all:switch"]
      }
    }).entities;

    const result = buildExposedCatalog({
      states,
      entityRegistry,
      deviceRegistry,
      areaRegistry,
      floorRegistry,
      labelRegistry,
      haExposedIds: new Set(),
      config: cfg
    });

    const ids = result.exposed.map((t) => t.id);

    // Device-inherited area shows up on entity
    const wkEntity = result.inventory.find((i) => i.id === "light.woonkamer");
    expect(wkEntity?.areaName).toBe("Woonkamer");
    expect(wkEntity?.floorName).toBe("Beneden");
    expect(wkEntity?.labels).toEqual(["sfeer"]);

    // Global domain groups
    expect(ids).toContain("all:light");
    expect(ids).toContain("all:cover");
    expect(ids).not.toContain("all:switch"); // excluded by user
    expect(ids).not.toContain("all:fan"); // no fans exist

    // Unchecked screen backlight is NEVER in all:light
    expect(result.groupMembers.get("all:light")).toEqual([
      "light.eettafel",
      "light.slaapkamer",
      "light.woonkamer"
    ]);
    expect(result.groupMembers.get("all:light")).not.toContain("light.esp32_box_screen");

    // Floor & floor_light groups
    expect(ids).toContain("floor_light:beneden");
    expect(ids).toContain("floor:beneden");
    expect(ids).toContain("floor_light:boven");
    expect(result.groupMembers.get("floor_light:beneden")).toEqual([
      "light.eettafel",
      "light.woonkamer"
    ]);
    expect(result.groupMembers.get("floor_light:boven")).toEqual(["light.slaapkamer"]);

    // Area lighting separates lights from switch/cover
    expect(ids).toContain("area_light:woonkamer");
    expect(result.groupMembers.get("area_light:woonkamer")).toEqual([
      "light.eettafel",
      "light.woonkamer"
    ]);
    // Single-light area without non-lights doesn't duplicate area_light
    expect(ids).not.toContain("area_light:slaapkamer");

    // Label group inherits both entity and device labels
    expect(ids).toContain("label:sfeer");
    expect(result.groupMembers.get("label:sfeer")).toEqual([
      "light.eettafel",
      "light.woonkamer"
    ]);
  });
});
