export type EnharmonicPreference = "sharps" | "flats";

const SHARP_NOTES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
] as const;

const FLAT_NOTES = [
  "C",
  "Db",
  "D",
  "Eb",
  "E",
  "F",
  "Gb",
  "G",
  "Ab",
  "A",
  "Bb",
  "B",
] as const;

const NOTE_TO_INDEX: Record<string, number> = {
  C: 0,
  "B#": 0,
  "C#": 1,
  Db: 1,
  D: 2,
  "D#": 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  F: 5,
  "E#": 5,
  "F#": 6,
  Gb: 6,
  G: 7,
  "G#": 8,
  Ab: 8,
  A: 9,
  "A#": 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

/**
 * Transpose a single musical pitch class (e.g., "C#", "Eb", "F") by `semitones` (-12..+12).
 */
export function transposeNote(
  note: string,
  semitones: number,
  preference: EnharmonicPreference = "sharps"
): string {
  const normalized = note.trim();
  const baseIdx = NOTE_TO_INDEX[normalized];
  if (baseIdx === undefined) return note;

  const shifted = (((baseIdx + Math.round(semitones)) % 12) + 12) % 12;
  return preference === "flats" ? FLAT_NOTES[shifted] : SHARP_NOTES[shifted];
}

/**
 * Normalize raw BTC/MIREX chord notation (e.g., "C#:min7", "F#:hdim7", "A:maj7")
 * into musician-friendly display notation (e.g., "C#m7", "F#m7b5", "Amaj7").
 */
export function formatChordSymbol(rawChord: string): string {
  const trimmed = rawChord.trim();
  if (!trimmed || trimmed === "N" || trimmed === "X" || trimmed === "-") {
    return trimmed || "N";
  }

  // Handle MIREX colon notation like "F#:hdim7" or "D:min/F#"
  const slashParts = trimmed.split("/");
  const main = slashParts[0];
  const bass = slashParts.length > 1 ? slashParts[1] : null;

  let formattedMain = main;
  if (main.includes(":")) {
    const [root, rawQual] = main.split(":", 2);
    const q = (rawQual || "").trim().toLowerCase();
    const qualMap: Record<string, string> = {
      maj: "",
      min: "m",
      dim: "dim",
      aug: "aug",
      min6: "m6",
      maj6: "6",
      "6": "6",
      min7: "m7",
      minmaj7: "mMaj7",
      maj7: "maj7",
      "7": "7",
      dim7: "dim7",
      hdim7: "m7b5",
      sus2: "sus2",
      sus4: "sus4",
    };
    const mapped = q in qualMap ? qualMap[q] : rawQual;
    formattedMain = `${root}${mapped}`;
  }

  return bass ? `${formattedMain}/${bass}` : formattedMain;
}

const FLAT_KEYS = new Set<string>([
  "F Major",
  "Bb Major",
  "Eb Major",
  "Ab Major",
  "Db Major",
  "Gb Major",
  "D Minor",
  "G Minor",
  "C Minor",
  "F Minor",
  "Bb Minor",
  "Eb Minor",
]);

const MAJOR_THIRD_SPELLINGS: Record<string, string> = {
  C: "E",
  "C#": "F",
  Db: "F",
  D: "F#",
  "D#": "G",
  Eb: "G",
  E: "G#",
  F: "A",
  "F#": "A#",
  Gb: "Bb",
  G: "B",
  "G#": "C",
  Ab: "C",
  A: "C#",
  "A#": "D",
  Bb: "D",
  B: "D#",
};

const MINOR_THIRD_SPELLINGS: Record<string, string> = {
  C: "Eb",
  "C#": "E",
  Db: "E",
  D: "F",
  "D#": "F#",
  Eb: "Gb",
  E: "G",
  F: "Ab",
  "F#": "A",
  Gb: "A",
  G: "Bb",
  "G#": "B",
  Ab: "B",
  A: "C",
  "A#": "C#",
  Bb: "Db",
  B: "D",
};

const PERFECT_FIFTH_SPELLINGS: Record<string, string> = {
  C: "G",
  "C#": "G#",
  Db: "Ab",
  D: "A",
  "D#": "A#",
  Eb: "Bb",
  E: "B",
  F: "C",
  "F#": "C#",
  Gb: "Db",
  G: "D",
  "G#": "D#",
  Ab: "Eb",
  A: "E",
  "A#": "F",
  Bb: "F",
  B: "F#",
};

export function getPreferredEnharmonicForKey(
  keyStr?: string | null
): EnharmonicPreference {
  if (!keyStr) return "sharps";
  return FLAT_KEYS.has(keyStr.trim()) ? "flats" : "sharps";
}

/**
 * Transpose a chord symbol (preserving all complex qualities AND chord-tone-aware slash bass notes).
 * Examples:
 *  - transposeChord("Cmaj7", 2, "sharps") -> "Dmaj7"
 *  - transposeChord("F#m7b5", 1, "flats") -> "Gm7b5"
 *  - transposeChord("D/F#", 0, "flats")   -> "D/F#" (major 3rd of D never renders as awkward D/Gb)
 *  - transposeChord("C/E", 2, "sharps")   -> "D/F#"
 *  - transposeChord("N", 5, "sharps")     -> "N"
 */
export function transposeChord(
  chord: string,
  semitones: number,
  preference: EnharmonicPreference = "sharps"
): string {
  const clean = formatChordSymbol(chord);
  if (!clean || clean === "N" || clean === "X" || clean === "-") {
    return clean;
  }

  const slashIdx = clean.indexOf("/");
  const mainPart = slashIdx >= 0 ? clean.slice(0, slashIdx) : clean;
  const bassPart = slashIdx >= 0 ? clean.slice(slashIdx + 1) : null;

  const mainMatch = mainPart.match(/^([A-G][#b]?)(.*)$/);
  if (!mainMatch) return clean;

  const [, root, quality] = mainMatch;
  const transposedRoot = transposeNote(root, semitones, preference);

  if (bassPart) {
    const bassMatch = bassPart.match(/^([A-G][#b]?)(.*)$/);
    if (bassMatch) {
      const [, bassNote, bassRest] = bassMatch;
      const rootIdx = NOTE_TO_INDEX[root];
      const bassIdx = NOTE_TO_INDEX[bassNote];
      let transposedBass = transposeNote(bassNote, semitones, preference);
      if (rootIdx !== undefined && bassIdx !== undefined) {
        const interval = (((bassIdx - rootIdx) % 12) + 12) % 12;
        const qLow = quality.toLowerCase();
        const isMinor = qLow.startsWith("m") && !qLow.startsWith("maj");
        if (interval === 4 && !isMinor && MAJOR_THIRD_SPELLINGS[transposedRoot]) {
          transposedBass = MAJOR_THIRD_SPELLINGS[transposedRoot];
        } else if (
          interval === 3 &&
          (isMinor || qLow.startsWith("dim")) &&
          MINOR_THIRD_SPELLINGS[transposedRoot]
        ) {
          transposedBass = MINOR_THIRD_SPELLINGS[transposedRoot];
        } else if (
          interval === 7 &&
          !qLow.startsWith("dim") &&
          !qLow.startsWith("aug") &&
          PERFECT_FIFTH_SPELLINGS[transposedRoot]
        ) {
          transposedBass = PERFECT_FIFTH_SPELLINGS[transposedRoot];
        }
      }
      return `${transposedRoot}${quality}/${transposedBass}${bassRest}`;
    }
    return `${transposedRoot}${quality}/${bassPart}`;
  }

  return `${transposedRoot}${quality}`;
}

/**
 * Transpose a musical key string (e.g., "Eb Major", "A Minor", "F# Minor").
 */
export function transposeKey(
  keyStr: string | null | undefined,
  semitones: number,
  preference: EnharmonicPreference = "sharps"
): string {
  if (!keyStr || !keyStr.trim()) return "Unknown Key";
  const trimmed = keyStr.trim();
  const match = trimmed.match(/^([A-G][#b]?)(.*)$/);
  if (!match) return trimmed;
  const [, root, rest] = match;
  return `${transposeNote(root, semitones, preference)}${rest}`;
}

export interface KeySegmentLike {
  start_time: number;
  end_time: number;
  start_bar: number;
  end_bar: number;
  key: string;
  confidence: number;
}

/**
 * Find the currently active key segment at `currentTime` (falling back to the opening segment).
 */
export function getActiveKeySegment<T extends KeySegmentLike>(
  segments: T[] | null | undefined,
  currentTime: number
): T | null {
  if (!segments || segments.length === 0) return null;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (currentTime + 0.05 >= seg.start_time && currentTime < seg.end_time) {
      return seg;
    }
  }
  if (currentTime >= segments[segments.length - 1].start_time) {
    return segments[segments.length - 1];
  }
  return segments[0];
}

/**
 * Build a readable transposed key journey string (e.g., "G Major → C Major").
 */
export function formatKeyJourney(
  segments: KeySegmentLike[] | null | undefined,
  semitones: number,
  preference: EnharmonicPreference = "sharps"
): string {
  if (!segments || segments.length === 0) return "";
  return segments
    .map((seg) => transposeKey(seg.key, semitones, preference))
    .join(" → ");
}

/**
 * Extract numerator beat count per measure from a time signature string (e.g. "4/4" -> 4, "6/8" -> 6).
 */
export function parseBeatsPerBar(timeSignature: string | null | undefined): number {
  if (!timeSignature) return 4;
  const num = Number.parseInt(timeSignature.split("/")[0] || "4", 10);
  if (!Number.isFinite(num) || num < 2 || num > 12) return 4;
  return num;
}
