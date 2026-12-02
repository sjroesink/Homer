import { DecisionAction, DecisionStatus, ExposedTarget, Language } from "@homer/shared";
import { HaEntityState } from "../ha/catalog.js";

export function formatControlResponse(
  targetName: string,
  action: DecisionAction,
  level: number | null,
  language: Language
): { title: string; subtitle: string; spoken: string } {
  const pct = level !== null ? Math.min(100, Math.max(1, Math.round(level * 10))) : 50;
  const temp = level !== null ? Number((15 + level).toFixed(1)) : 20;

  if (language === "nl") {
    switch (action) {
      case "turn_on":
        return { title: targetName, subtitle: "Aan", spoken: `${targetName} staat aan` };
      case "turn_off":
        return { title: targetName, subtitle: "Uit", spoken: `${targetName} staat uit` };
      case "toggle":
        return { title: targetName, subtitle: "Geschakeld", spoken: `${targetName} is geschakeld` };
      case "set_level":
        return {
          title: targetName,
          subtitle: `${pct}%`,
          spoken: `${targetName} op ${pct} procent`
        };
      case "set_temperature":
        return {
          title: targetName,
          subtitle: `${temp} °C`,
          spoken: `${targetName} op ${String(temp).replace(".", ",")} graden`
        };
      case "open":
        return { title: targetName, subtitle: "Open", spoken: `${targetName} gaat open` };
      case "close":
        return { title: targetName, subtitle: "Dicht", spoken: `${targetName} gaat dicht` };
      case "activate":
        return { title: targetName, subtitle: "Geactiveerd", spoken: `${targetName} gestart` };
      case "volume_up":
        return { title: targetName, subtitle: "Volume +", spoken: `${targetName} harder` };
      case "volume_down":
        return { title: targetName, subtitle: "Volume -", spoken: `${targetName} zachter` };
      case "mute":
        return { title: targetName, subtitle: "Mute", spoken: `${targetName} op mute` };
      default:
        return { title: targetName, subtitle: "Uitgevoerd", spoken: "Gedaan" };
    }
  }

  switch (action) {
    case "turn_on":
      return { title: targetName, subtitle: "On", spoken: `${targetName} turned on` };
    case "turn_off":
      return { title: targetName, subtitle: "Off", spoken: `${targetName} turned off` };
    case "toggle":
      return { title: targetName, subtitle: "Toggled", spoken: `${targetName} toggled` };
    case "set_level":
      return { title: targetName, subtitle: `${pct}%`, spoken: `${targetName} set to ${pct} percent` };
    case "set_temperature":
      return {
        title: targetName,
        subtitle: `${temp} °C`,
        spoken: `${targetName} set to ${temp} degrees`
      };
    case "open":
      return { title: targetName, subtitle: "Opening", spoken: `Opening ${targetName}` };
    case "close":
      return { title: targetName, subtitle: "Closing", spoken: `Closing ${targetName}` };
    case "activate":
      return { title: targetName, subtitle: "Activated", spoken: `${targetName} activated` };
    case "volume_up":
      return { title: targetName, subtitle: "Volume +", spoken: `${targetName} louder` };
    case "volume_down":
      return { title: targetName, subtitle: "Volume -", spoken: `${targetName} quieter` };
    case "mute":
      return { title: targetName, subtitle: "Muted", spoken: `${targetName} muted` };
    default:
      return { title: targetName, subtitle: "Done", spoken: "Done" };
  }
}

export function formatStatusResponse(
  target: ExposedTarget,
  liveState: HaEntityState | undefined,
  language: Language
): { title: string; subtitle: string; spoken: string } {
  const name = target.name;
  const rawState = liveState?.state ?? target.currentState ?? "unknown";
  const unit =
    (typeof liveState?.attributes?.unit_of_measurement === "string"
      ? liveState.attributes.unit_of_measurement
      : undefined) ?? target.unitOfMeasurement;
  const deviceClass =
    typeof liveState?.attributes?.device_class === "string"
      ? liveState.attributes.device_class
      : "";

  const isDoorLike =
    target.domain === "binary_sensor" &&
    (["door", "window", "garage_door", "opening"].includes(deviceClass) ||
      /deur|raam|door|window/i.test(name));

  if (language === "nl") {
    if (rawState === "unknown" || rawState === "unavailable") {
      return { title: name, subtitle: "Onbekend", spoken: `De status van ${name} is onbekend` };
    }
    if (isDoorLike) {
      const open = rawState === "on" || rawState === "open";
      return {
        title: name,
        subtitle: open ? "Open" : "Dicht",
        spoken: `${name} is ${open ? "open" : "dicht"}`
      };
    }
    if (target.domain === "lock") {
      const locked = rawState === "locked";
      return {
        title: name,
        subtitle: locked ? "Op slot" : "Open",
        spoken: `${name} is ${locked ? "op slot" : "van het slot"}`
      };
    }
    if (target.domain === "light" || target.domain === "switch" || target.domain === "fan") {
      const isOn = rawState === "on";
      return {
        title: name,
        subtitle: isOn ? "Aan" : "Uit",
        spoken: `${name} staat ${isOn ? "aan" : "uit"}`
      };
    }
    if (unit === "°C" || unit === "C") {
      const spokenVal = rawState.replace(".", ",");
      return {
        title: name,
        subtitle: `${rawState} °C`,
        spoken: `${name} is ${spokenVal} graden`
      };
    }
    const suffix = unit ? ` ${unit}` : "";
    return {
      title: name,
      subtitle: `${rawState}${suffix}`,
      spoken: `${name} is ${rawState}${suffix}`
    };
  }

  if (rawState === "unknown" || rawState === "unavailable") {
    return { title: name, subtitle: "Unknown", spoken: `${name} status is unknown` };
  }
  if (isDoorLike) {
    const open = rawState === "on" || rawState === "open";
    return {
      title: name,
      subtitle: open ? "Open" : "Closed",
      spoken: `${name} is ${open ? "open" : "closed"}`
    };
  }
  if (target.domain === "lock") {
    const locked = rawState === "locked";
    return {
      title: name,
      subtitle: locked ? "Locked" : "Unlocked",
      spoken: `${name} is ${locked ? "locked" : "unlocked"}`
    };
  }
  if (target.domain === "light" || target.domain === "switch" || target.domain === "fan") {
    const isOn = rawState === "on";
    return {
      title: name,
      subtitle: isOn ? "On" : "Off",
      spoken: `${name} is ${isOn ? "on" : "off"}`
    };
  }
  if (unit === "°C" || unit === "°F") {
    return {
      title: name,
      subtitle: `${rawState} ${unit}`,
      spoken: `${name} is ${rawState} degrees`
    };
  }
  const suffix = unit ? ` ${unit}` : "";
  return {
    title: name,
    subtitle: `${rawState}${suffix}`,
    spoken: `${name} is ${rawState}${suffix}`
  };
}

export interface GroupMemberState {
  id: string;
  name: string;
  domain: string;
  state: string;
}

const ACTIVE_GROUP_STATES = new Set(["on", "open", "playing", "heat", "cool", "unlocked"]);

function formatNameList(names: string[], language: Language): string {
  if (names.length <= 1) return names[0] ?? "";
  const conj = language === "nl" ? "en" : "and";
  if (names.length === 2) return `${names[0]} ${conj} ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} ${conj} ${names[names.length - 1]}`;
}

export function formatGroupStatusResponse(
  target: ExposedTarget,
  members: GroupMemberState[],
  language: Language
): { title: string; subtitle: string; spoken: string } {
  const name = target.name;
  if (members.length === 0) {
    if (language === "nl") {
      return {
        title: name,
        subtitle: "Geen apparaten",
        spoken: `Geen beschikbare apparaten in ${name}`
      };
    }
    return {
      title: name,
      subtitle: "No devices",
      spoken: `No available devices in ${name}`
    };
  }

  const allLight =
    target.id.startsWith("all:light") ||
    target.id.startsWith("floor_light:") ||
    target.id.startsWith("area_light:") ||
    members.every((m) => m.domain === "light");
  const allCover =
    target.id === "all:cover" || members.every((m) => m.domain === "cover");

  const active = members.filter((m) => ACTIVE_GROUP_STATES.has(m.state));

  if (language === "nl") {
    if (active.length === 0) {
      return allCover
        ? { title: name, subtitle: "Dicht", spoken: `${name} is dicht` }
        : { title: name, subtitle: "Uit", spoken: `${name} staat uit` };
    }
    const singular = allLight ? "lamp" : allCover ? "gordijn" : "apparaat";
    const plural = allLight ? "lampen" : allCover ? "gordijnen" : "apparaten";
    const verbSg = allCover ? "is" : "staat";
    const verbPl = allCover ? "zijn" : "staan";
    const stateWord = allCover ? "open" : "aan";
    const subtitle = `${active.length}/${members.length} ${stateWord}`;
    const names = active.map((m) => m.name);

    if (active.length === 1) {
      return {
        title: name,
        subtitle,
        spoken: `Er ${verbSg} 1 ${singular} ${stateWord}: ${names[0]}`
      };
    }
    if (active.length <= 3) {
      return {
        title: name,
        subtitle,
        spoken: `Er ${verbPl} ${active.length} ${plural} ${stateWord}: ${formatNameList(names, "nl")}`
      };
    }
    return {
      title: name,
      subtitle,
      spoken: `Er ${verbPl} ${active.length} ${plural} ${stateWord}, waaronder ${formatNameList(names.slice(0, 3), "nl")}`
    };
  }

  if (active.length === 0) {
    return allCover
      ? { title: name, subtitle: "Closed", spoken: `${name} is closed` }
      : { title: name, subtitle: "Off", spoken: `${name} is off` };
  }
  const singular = allLight ? "light" : allCover ? "cover" : "device";
  const plural = allLight ? "lights" : allCover ? "covers" : "devices";
  const stateWord = allCover ? "open" : "on";
  const subtitle = `${active.length}/${members.length} ${stateWord}`;
  const names = active.map((m) => m.name);

  if (active.length === 1) {
    return {
      title: name,
      subtitle,
      spoken: `1 ${singular} is ${stateWord}: ${names[0]}`
    };
  }
  if (active.length <= 3) {
    return {
      title: name,
      subtitle,
      spoken: `${active.length} ${plural} are ${stateWord}: ${formatNameList(names, "en")}`
    };
  }
  return {
    title: name,
    subtitle,
    spoken: `${active.length} ${plural} are ${stateWord}, including ${formatNameList(names.slice(0, 3), "en")}`
  };
}

export function formatFailureResponse(
  status: DecisionStatus,
  language: Language,
  errorMessage?: string
): { title: string; subtitle: string; spoken: string } {
  if (language === "nl") {
    if (status === "rejected_non_command") {
      return { title: "Geen commando", subtitle: "Genegeerd", spoken: "" };
    }
    if (status === "low_confidence") {
      return {
        title: "Niet zeker",
        subtitle: "Herhaal je commando",
        spoken: "Ik weet niet zeker welk apparaat je bedoelt"
      };
    }
    return {
      title: "Fout",
      subtitle: errorMessage?.slice(0, 40) ?? "Mislukt",
      spoken: "Dat lukte even niet"
    };
  }

  if (status === "rejected_non_command") {
    return { title: "Ignored", subtitle: "Not a command", spoken: "" };
  }
  if (status === "low_confidence") {
    return {
      title: "Unsure",
      subtitle: "Please repeat",
      spoken: "I am not sure which device you meant"
    };
  }
  return {
    title: "Error",
    subtitle: errorMessage?.slice(0, 40) ?? "Failed",
    spoken: "Sorry, something went wrong"
  };
}
