import { describe, expect, it } from "vitest";
import { encodeProntoHex, parseProntoHex } from "./pronto.js";

const SAMSUNG_SAMPLE_PRONTO =
  "0000 006D 0027 0000 00AB 00AA 0013 0038 0013 0012 0013 0012 0013 0012 0013 0038 0013 0012 0013 0012 0013 0012 0013 0038 0013 0012 0013 0012 0013 0038 0013 0012 0013 0012 0013 0012 0013 0012 0013 00AC 0013 0012 0013 0012 0013 0012 0013 0012 0013 0038 0013 0038 0013 0012 0013 0012 0013 0012 0013 0038 0013 0012 0013 0038 0013 0012 0013 0012 0013 0038 0013 0038 0013 0038 0013 0012 0013 0038 0013 0012 0013 08A2";

describe("Pronto Hex parser & encoder", () => {
  it("parses a real 38 kHz Samsung Pronto Hex command from Harmony archive", () => {
    const parsed = parseProntoHex(SAMSUNG_SAMPLE_PRONTO);
    expect(parsed.carrierHz).toBeGreaterThanOrEqual(37_800);
    expect(parsed.carrierHz).toBeLessThanOrEqual(38_300);
    expect(parsed.timingsUs).toHaveLength(0x27 * 2);
    // Header mark/space ~4500us
    expect(parsed.timingsUs[0]).toBeGreaterThan(4300);
    expect(parsed.timingsUs[0]).toBeLessThan(4700);
    expect(parsed.timingsUs[1]).toBeGreaterThan(4300);
    expect(parsed.timingsUs[1]).toBeLessThan(4700);
  });

  it("round-trips raw microsecond timings through encodeProntoHex and parseProntoHex", () => {
    const raw = [9000, 4500, 560, 1690, 560, 560, 560, 20000];
    const pronto = encodeProntoHex(raw, 38_000);
    expect(pronto.startsWith("0000 006D 0004 0000 ")).toBe(true);
    const decoded = parseProntoHex(pronto);
    expect(decoded.timingsUs).toHaveLength(raw.length);
    for (let i = 0; i < raw.length; i++) {
      expect(Math.abs(decoded.timingsUs[i]! - raw[i]!)).toBeLessThan(60);
    }
  });

  it("rejects malformed or non-raw Pronto strings", () => {
    expect(() => parseProntoHex("0000 006D")).toThrow(/too short/i);
    expect(() => parseProntoHex("5000 006D 0001 0000 0010 0010")).toThrow(/unsupported/i);
    expect(() => parseProntoHex("0000 ZZZZ 0001 0000 0010 0010")).toThrow(/invalid hex/i);
    expect(() => parseProntoHex("0000 006D 0010 0000 0010 0010")).toThrow(/truncated/i);
  });
});
