export interface ParsedProntoIr {
  carrierHz: number;
  timingsUs: number[];
}

// Pronto clock constant: 1 / (0.241246e-6) = 4,145,146 Hz
const PRONTO_CLOCK_HZ = 4_145_146;

/**
 * Parse a standard raw Pronto Hex string (`0000 <freq> <oncePairs> <repeatPairs> <pairs...>`)
 * into carrier frequency (Hz) and alternating [mark, space, mark, space, ...] durations in microseconds.
 */
export function parseProntoHex(pronto: string): ParsedProntoIr {
  const tokens = pronto
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length < 6) {
    throw new Error("Pronto Hex string is too short");
  }

  const words = tokens.map((tok) => {
    if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) {
      throw new Error(`Invalid hex word '${tok}' in Pronto string`);
    }
    return Number.parseInt(tok, 16);
  });

  const format = words[0]!;
  if (format !== 0x0000) {
    throw new Error(`Unsupported Pronto format 0x${format.toString(16).padStart(4, "0")} (expected 0000)`);
  }

  const freqWord = words[1]!;
  if (freqWord <= 0) {
    throw new Error("Pronto frequency word must be positive");
  }

  const carrierHz = Math.round(PRONTO_CLOCK_HZ / freqWord);
  if (carrierHz < 20_000 || carrierHz > 80_000) {
    throw new Error(`Pronto carrier frequency ${carrierHz} Hz out of IR range (20-80 kHz)`);
  }

  const oncePairs = words[2]!;
  const repeatPairs = words[3]!;
  const totalPairs = oncePairs + repeatPairs;
  if (totalPairs <= 0) {
    throw new Error("Pronto sequence contains zero pulse pairs");
  }

  const expectedWords = 4 + totalPairs * 2;
  if (words.length < expectedWords) {
    throw new Error(
      `Pronto sequence truncated: expected ${expectedWords} words, got ${words.length}`
    );
  }

  const tickUs = 1_000_000 / carrierHz;
  const timingsUs: number[] = [];
  for (let i = 4; i < expectedWords; i++) {
    const cycles = words[i]!;
    const us = Math.max(20, Math.min(65_000, Math.round(cycles * tickUs)));
    timingsUs.push(us);
  }

  return { carrierHz, timingsUs };
}

/**
 * Encode raw microsecond mark/space timings back into standard `0000` Pronto Hex.
 */
export function encodeProntoHex(timingsUs: number[], carrierHz = 38_000): string {
  if (timingsUs.length < 2) {
    throw new Error("Need at least one mark/space pair to encode Pronto Hex");
  }
  const safeHz = Math.max(20_000, Math.min(80_000, Math.round(carrierHz)));
  const freqWord = Math.max(1, Math.round(PRONTO_CLOCK_HZ / safeHz));
  const actualHz = PRONTO_CLOCK_HZ / freqWord;
  const tickUs = 1_000_000 / actualHz;

  const padded = timingsUs.length % 2 === 0 ? [...timingsUs] : [...timingsUs, 20_000];
  const pairCount = padded.length / 2;

  const words: number[] = [0x0000, freqWord, pairCount, 0x0000];
  for (const us of padded) {
    const cycles = Math.max(1, Math.min(0xffff, Math.round(us / tickUs)));
    words.push(cycles);
  }

  return words.map((w) => w.toString(16).toUpperCase().padStart(4, "0")).join(" ");
}
