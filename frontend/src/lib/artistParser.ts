/**
 * Client-side mirror of `backend/app/services/artist_parser.py` so Track rows and
 * Now Playing Track Details can render each individual artist as a clickable link
 * while keeping the original full display credit intact.
 */

const PROTECTED_ARTISTS = [
  "Crosby, Stills, Nash & Young",
  "Tom Petty and the Heartbreakers",
  "Tom Petty & The Heartbreakers",
  "Daryl Hall & John Oates",
  "Bob Marley and the Wailers",
  "Bob Marley & The Wailers",
  "KC and the Sunshine Band",
  "KC & The Sunshine Band",
  "Florence and the Machine",
  "Florence + The Machine",
  "Gladys Knight & The Pips",
  "Crosby, Stills & Nash",
  "Sly & The Family Stone",
  "Emerson, Lake & Palmer",
  "Huey Lewis & The News",
  "Hootie & the Blowfish",
  "Echo & the Bunnymen",
  "Mike + The Mechanics",
  "Of Monsters and Men",
  "Earth, Wind & Fire",
  "Peter, Paul and Mary",
  "Peter, Paul & Mary",
  "Blood, Sweat & Tears",
  "Belle and Sebastian",
  "Belle & Sebastian",
  "Angus & Julia Stone",
  "Coheed and Cambria",
  "Tyler, The Creator",
  "for KING + COUNTRY",
  "for KING & COUNTRY",
  "For King & Country",
  "Simon & Garfunkel",
  "Kool & The Gang",
  "Above & Beyond",
  "Mumford & Sons",
  "Brooks & Dunn",
  "Chase & Status",
  "Tegan and Sara",
  "Tegan & Sara",
  "Hall & Oates",
  "Iron & Wine",
  "Dan + Shay",
  "She & Him",
  "Salt-N-Pepa",
  "Tears for Fears",
  "Maverick City Music",
  "Elevation Worship",
  "Symphony Worship",
  "True Worshippers",
  "Hillsong United",
  "JPCC Worship",
  "Bethel Music",
  "Daft Punk",
  "Maroon 5",
  "GMS Live",
].sort((a, b) => b.length - a.length);

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PROTECTED_PATTERNS = PROTECTED_ARTISTS.map((name) => ({
  name,
  re: new RegExp(`(?<!\\w)${escapeRegex(name)}(?!\\w)`, "gi"),
}));

const PAREN_FEAT_RE = /[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^\)\]]+)[\)\]]/gi;
const SPLIT_DELIM_RE =
  /(?:\s*(?:,|;|\/)\s*)|(?:\s+(?:&|×|[xX])\s+)|(?:\s+(?:feat\.?|ft\.?|featuring|with)\s+)/i;

function normalizePiece(raw: string): string {
  let s = raw.replace(/\s+/g, " ").trim().replace(/^[,;\/\-\s]+|[,;\/\-\s]+$/g, "");
  while (s.endsWith(")") && (s.match(/\)/g)?.length ?? 0) > (s.match(/\(/g)?.length ?? 0)) {
    s = s.slice(0, -1).trim();
  }
  while (s.startsWith("(") && (s.match(/\(/g)?.length ?? 0) > (s.match(/\)/g)?.length ?? 0)) {
    s = s.slice(1).trim();
  }
  return s.replace(/^[,;\/\-\s]+|[,;\/\-\s]+$/g, "");
}

export function splitArtistNames(rawArtist: string | null | undefined): string[] {
  const text = (rawArtist ?? "").replace(/\s+/g, " ").trim();
  if (!text) return ["Unknown Artist"];

  const placeholders = new Map<string, string>();
  let working = text;

  PROTECTED_PATTERNS.forEach(({ re }, idx) => {
    re.lastIndex = 0;
    if (re.test(working)) {
      re.lastIndex = 0;
      const token = `__SF_PROTECTED_${idx}__`;
      working = working.replace(re, (match) => {
        placeholders.set(token, match);
        return ` ${token} `;
      });
    }
  });

  working = working.replace(PAREN_FEAT_RE, (_m, inner: string) => `, ${inner} `);

  const parts = working.split(SPLIT_DELIM_RE);
  const result: string[] = [];
  const seen = new Set<string>();

  for (const part of parts) {
    let restored = part;
    placeholders.forEach((orig, token) => {
      if (restored.includes(token)) {
        restored = restored.split(token).join(orig);
      }
    });
    const clean = normalizePiece(restored);
    if (!clean || clean.toLowerCase() === "unknown artist") continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(clean);
    }
  }

  return result.length > 0 ? result : ["Unknown Artist"];
}
