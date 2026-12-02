export interface AmbientStops {
  dominant: string;
  accent: string;
  deep: string;
}

export interface AccentTokens {
  rgb: string;
  color: string;
  hover: string;
  deep: string;
  soft: string;
  border: string;
  ring: string;
  text: string;
  textSoft: string;
  foreground: string;
}

export interface ArtworkPalette {
  dominant: string;
  accent: string;
  deep: string;
  dark: AmbientStops;
  light: AmbientStops;
  accentDark: AccentTokens;
  accentLight: AccentTokens;
  isDefault: boolean;
}

export const NEUTRAL_ACCENT_DARK: AccentTokens = {
  rgb: "163, 154, 142",
  color: "#A39A8E",
  hover: "#B5ACA0",
  deep: "#7B7369",
  soft: "rgba(163, 154, 142, 0.16)",
  border: "rgba(163, 154, 142, 0.36)",
  ring: "rgba(163, 154, 142, 0.42)",
  text: "#C2B9AD",
  textSoft: "#A39A8E",
  foreground: "#161618",
};

export const NEUTRAL_ACCENT_LIGHT: AccentTokens = {
  rgb: "94, 88, 79",
  color: "#5E584F",
  hover: "#4C473F",
  deep: "#423E37",
  soft: "rgba(94, 88, 79, 0.12)",
  border: "rgba(94, 88, 79, 0.28)",
  ring: "rgba(94, 88, 79, 0.35)",
  text: "#4B463F",
  textSoft: "#666056",
  foreground: "#F8F8F8",
};

export const DEFAULT_ARTWORK_PALETTE: ArtworkPalette = {
  dominant: "#121212",
  accent: "#1F1F1F",
  deep: "#000000",
  dark: {
    dominant: "#121212",
    accent: "#1F1F1F",
    deep: "#000000",
  },
  light: {
    dominant: "#EFECE6",
    accent: "#E7E3DB",
    deep: "#E6E2DA",
  },
  accentDark: NEUTRAL_ACCENT_DARK,
  accentLight: NEUTRAL_ACCENT_LIGHT,
  isDefault: true,
};

const paletteCache = new Map<string, ArtworkPalette>();

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }

  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 1) + 1) % 1;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));

  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };

  let r: number;
  let g: number;
  let b: number;

  if (sat === 0) {
    r = g = b = lig;
  } else {
    const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
    const p = 2 * lig - q;
    r = hue2rgb(p, q, hue + 1 / 3);
    g = hue2rgb(p, q, hue);
    b = hue2rgb(p, q, hue - 1 / 3);
  }

  return [
    Math.max(0, Math.min(255, Math.round(r * 255))),
    Math.max(0, Math.min(255, Math.round(g * 255))),
    Math.max(0, Math.min(255, Math.round(b * 255))),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function hslToHex(h: number, s: number, l: number): string {
  const [r, g, b] = hslToRgb(h, s, l);
  return rgbToHex(r, g, b);
}

function relativeLuminance(r: number, g: number, b: number): number {
  const toLinear = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(lumA: number, lumB: number): number {
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Pick crisp white (#F8F8F8) or deep charcoal (#161618) foreground text/icon
 * color for any solid accent background using WCAG 2.1 relative luminance.
 */
function pickAccessibleForeground(r: number, g: number, b: number): string {
  const bgLum = relativeLuminance(r, g, b);
  const whiteLum = relativeLuminance(248, 248, 248);
  const darkLum = relativeLuminance(22, 22, 24);
  return contrastRatio(bgLum, whiteLum) >= contrastRatio(bgLum, darkLum)
    ? "#F8F8F8"
    : "#161618";
}

function buildAdaptiveAccents(
  h: number,
  s: number,
  l: number,
  isMonochrome: boolean
): { accentDark: AccentTokens; accentLight: AccentTokens } {
  if (isMonochrome) {
    return {
      accentDark: NEUTRAL_ACCENT_DARK,
      accentLight: NEUTRAL_ACCENT_LIGHT,
    };
  }

  // Dark Mode Accent: luminous & vibrant on #121212 obsidian panels
  const darkS = Math.max(0.42, Math.min(0.78, s * 1.08));
  const darkL = Math.max(0.50, Math.min(0.64, l < 0.45 ? 0.56 : l));
  const [dr, dg, db] = hslToRgb(h, darkS, darkL);
  const darkColor = rgbToHex(dr, dg, db);
  const darkHover = hslToHex(h, Math.min(0.84, darkS + 0.04), Math.min(0.72, darkL + 0.06));
  const darkDeep = hslToHex(h, Math.max(0.36, darkS - 0.06), Math.max(0.32, darkL - 0.16));
  const darkText = hslToHex(h, Math.min(0.82, darkS + 0.06), Math.max(0.66, Math.min(0.78, darkL + 0.12)));
  const darkTextSoft = hslToHex(h, Math.max(0.32, darkS - 0.1), Math.max(0.58, Math.min(0.70, darkL + 0.05)));
  const darkRgb = `${dr}, ${dg}, ${db}`;

  const accentDark: AccentTokens = {
    rgb: darkRgb,
    color: darkColor,
    hover: darkHover,
    deep: darkDeep,
    soft: `rgba(${darkRgb}, 0.16)`,
    border: `rgba(${darkRgb}, 0.36)`,
    ring: `rgba(${darkRgb}, 0.44)`,
    text: darkText,
    textSoft: darkTextSoft,
    foreground: pickAccessibleForeground(dr, dg, db),
  };

  // Light Mode Accent: rich, deep & readable on warm-paper #EFECE6 surfaces
  // Guard yellow/lime/chartreuse hues (0.11..0.24) slightly deeper for crisp legibility
  const isBrightPerceptualHue = h >= 0.11 && h <= 0.24;
  const lightS = Math.max(0.40, Math.min(0.74, s * 0.96));
  const maxLightL = isBrightPerceptualHue ? 0.36 : 0.42;
  const minLightL = isBrightPerceptualHue ? 0.28 : 0.30;
  const lightL = Math.max(minLightL, Math.min(maxLightL, l * 0.72));
  const [lr, lg, lb] = hslToRgb(h, lightS, lightL);
  const lightColor = rgbToHex(lr, lg, lb);
  const lightHover = hslToHex(h, Math.min(0.80, lightS + 0.04), Math.max(0.24, lightL - 0.05));
  const lightDeep = hslToHex(h, Math.max(0.36, lightS - 0.04), Math.max(0.20, lightL - 0.10));
  const lightText = hslToHex(h, Math.min(0.78, lightS + 0.04), Math.max(0.25, lightL - 0.04));
  const lightTextSoft = hslToHex(h, Math.max(0.32, lightS - 0.08), Math.min(0.42, lightL + 0.05));
  const lightRgb = `${lr}, ${lg}, ${lb}`;

  const accentLight: AccentTokens = {
    rgb: lightRgb,
    color: lightColor,
    hover: lightHover,
    deep: lightDeep,
    soft: `rgba(${lightRgb}, 0.13)`,
    border: `rgba(${lightRgb}, 0.30)`,
    ring: `rgba(${lightRgb}, 0.38)`,
    text: lightText,
    textSoft: lightTextSoft,
    foreground: pickAccessibleForeground(lr, lg, lb),
  };

  return { accentDark, accentLight };
}

/**
 * Apply live cover-adaptive CSS custom properties on `:root` for the active theme.
 */
export function applyAdaptiveThemeVars(
  palette: ArtworkPalette,
  resolvedTheme: "dark" | "light"
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const stops = resolvedTheme === "light" ? palette.light : palette.dark;
  const accent = resolvedTheme === "light" ? palette.accentLight : palette.accentDark;

  root.style.setProperty("--ambient-dominant", stops.dominant);
  root.style.setProperty("--ambient-accent", stops.accent);
  root.style.setProperty("--ambient-deep", stops.deep);

  root.style.setProperty("--accent-rgb", accent.rgb);
  root.style.setProperty("--accent-color", accent.color);
  root.style.setProperty("--accent-hover", accent.hover);
  root.style.setProperty("--accent-deep", accent.deep);
  root.style.setProperty("--accent-soft", accent.soft);
  root.style.setProperty("--accent-border", accent.border);
  root.style.setProperty("--accent-ring", accent.ring);
  root.style.setProperty("--accent-text", accent.text);
  root.style.setProperty("--accent-text-soft", accent.textSoft);
  root.style.setProperty("--accent-foreground", accent.foreground);
}

/**
 * Extract harmonious dark & light ambient palettes + WCAG-clamped adaptive UI accents
 * from album cover artwork (cached per image URL).
 */
export async function extractArtworkPalette(
  imageUrl: string | null
): Promise<ArtworkPalette> {
  if (!imageUrl || typeof window === "undefined") {
    return DEFAULT_ARTWORK_PALETTE;
  }

  const cached = paletteCache.get(imageUrl);
  if (cached) return cached;

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";

    img.onload = () => {
      try {
        const size = 36;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          resolve(DEFAULT_ARTWORK_PALETTE);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        const buckets = Array.from({ length: 12 }, () => ({
          weight: 0,
          r: 0,
          g: 0,
          b: 0,
          maxSatScore: 0,
          bestRgb: [31, 31, 31] as [number, number, number],
        }));

        let totalR = 0;
        let totalG = 0;
        let totalB = 0;
        let totalWeight = 0;
        let colorfulWeight = 0;

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const a = data[i + 3];
          if (a < 180) continue;

          const [h, s, l] = rgbToHsl(r, g, b);
          if (l < 0.05 || l > 0.95) continue;

          const w = 0.35 + s * 2.6 + (1 - Math.abs(l - 0.5)) * 0.6;
          totalR += r * w;
          totalG += g * w;
          totalB += b * w;
          totalWeight += w;

          if (s >= 0.14) {
            colorfulWeight += w;
            const idx = Math.min(11, Math.floor(h * 12));
            const bucket = buckets[idx];
            bucket.weight += w;
            bucket.r += r * w;
            bucket.g += g * w;
            bucket.b += b * w;
            const vibrancy = s * (1 - Math.abs(l - 0.5) * 0.85);
            if (vibrancy > bucket.maxSatScore) {
              bucket.maxSatScore = vibrancy;
              bucket.bestRgb = [r, g, b];
            }
          }
        }

        if (totalWeight === 0) {
          paletteCache.set(imageUrl, DEFAULT_ARTWORK_PALETTE);
          resolve(DEFAULT_ARTWORK_PALETTE);
          return;
        }

        const sortedBuckets = [...buckets]
          .filter((b) => b.weight > 0)
          .sort((a, b) => b.weight - a.weight);

        const isMonochrome =
          sortedBuckets.length === 0 || colorfulWeight / totalWeight < 0.08;

        let domH: number;
        let domS: number;
        let domL: number;

        if (!isMonochrome && sortedBuckets.length > 0) {
          const top = sortedBuckets[0];
          [domH, domS, domL] = rgbToHsl(
            top.r / top.weight,
            top.g / top.weight,
            top.b / top.weight
          );
        } else {
          const [avgH, avgS, avgL] = rgbToHsl(
            totalR / totalWeight,
            totalG / totalWeight,
            totalB / totalWeight
          );
          domH = avgH;
          domS = Math.min(0.14, avgS);
          domL = avgL;
        }

        const vibrantBucket = !isMonochrome
          ? [...sortedBuckets].sort(
              (a, b) =>
                b.maxSatScore * Math.sqrt(b.weight) -
                a.maxSatScore * Math.sqrt(a.weight)
            )[0]
          : undefined;

        let accH = domH;
        let accS = domS;
        let accL = domL;
        if (vibrantBucket) {
          [accH, accS, accL] = rgbToHsl(...vibrantBucket.bestRgb);
        }

        // Dark mode moody ambient stops
        const normDomS = !isMonochrome
          ? Math.max(0.28, Math.min(0.62, domS * 1.05))
          : domS;
        const normDomL = Math.max(
          0.17,
          Math.min(0.29, domL < 0.17 ? 0.21 : domL * 0.65)
        );
        const normAccS = !isMonochrome
          ? Math.max(0.36, Math.min(0.72, accS * 1.15))
          : accS;
        const normAccL = Math.max(
          0.24,
          Math.min(0.38, accL < 0.24 ? 0.30 : accL * 0.78)
        );

        const darkStops: AmbientStops = {
          dominant: hslToHex(domH, normDomS, normDomL),
          accent: hslToHex(accH, normAccS, normAccL),
          deep: "#000000",
        };

        // Light mode soft warm-paper ambient stops (zero glaring #FFFFFF, fading cleanly into #EFECE6 / #E6E2DA)
        const lightDomS = !isMonochrome
          ? Math.max(0.16, Math.min(0.32, domS * 0.48))
          : Math.min(0.10, domS);
        const lightAccS = !isMonochrome
          ? Math.max(0.20, Math.min(0.38, accS * 0.56))
          : Math.min(0.12, accS);

        const lightStops: AmbientStops = {
          dominant: hslToHex(domH, lightDomS, 0.87),
          accent: hslToHex(accH, lightAccS, 0.83),
          deep: "#E6E2DA",
        };

        const { accentDark, accentLight } = buildAdaptiveAccents(
          accH,
          accS,
          accL,
          isMonochrome
        );

        const palette: ArtworkPalette = {
          dominant: darkStops.dominant,
          accent: darkStops.accent,
          deep: darkStops.deep,
          dark: darkStops,
          light: lightStops,
          accentDark,
          accentLight,
          isDefault: false,
        };

        paletteCache.set(imageUrl, palette);
        resolve(palette);
      } catch {
        resolve(DEFAULT_ARTWORK_PALETTE);
      }
    };

    img.onerror = () => {
      resolve(DEFAULT_ARTWORK_PALETTE);
    };

    img.src = imageUrl;
  });
}
