export interface AmbientStops {
  dominant: string;
  accent: string;
  deep: string;
}

export interface ArtworkPalette {
  dominant: string;
  accent: string;
  deep: string;
  dark: AmbientStops;
  light: AmbientStops;
  isDefault: boolean;
}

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
    dominant: "#F6F8FB",
    accent: "#EAF0F8",
    deep: "#E8EDF4",
  },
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

function hslToHex(h: number, s: number, l: number): string {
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

  const toHex = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, "0");

  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Extract harmonious dark & light ambient palettes from album cover art.
 * - Dark mode fades cleanly into #121212 obsidian panels / #000000 backdrop.
 * - Light mode produces airy pastel tints fading cleanly into #FFFFFF so dark #0F172A typography stays 100% legible.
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
        const size = 32;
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

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const a = data[i + 3];
          if (a < 180) continue;

          const [h, s, l] = rgbToHsl(r, g, b);
          if (l < 0.06 || l > 0.94) continue;

          const w = 0.35 + s * 2.6 + (1 - Math.abs(l - 0.5)) * 0.6;
          totalR += r * w;
          totalG += g * w;
          totalB += b * w;
          totalWeight += w;

          if (s >= 0.12) {
            const idx = Math.min(11, Math.floor(h * 12));
            const bucket = buckets[idx];
            bucket.weight += w;
            bucket.r += r * w;
            bucket.g += g * w;
            bucket.b += b * w;
            const vibrancy = s * (1 - Math.abs(l - 0.5) * 0.9);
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

        let domH: number;
        let domS: number;
        let domL: number;

        if (sortedBuckets.length > 0) {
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
          domS = Math.min(0.18, avgS);
          domL = avgL;
        }

        const vibrantBucket = [...sortedBuckets].sort(
          (a, b) =>
            b.maxSatScore * Math.sqrt(b.weight) -
            a.maxSatScore * Math.sqrt(a.weight)
        )[0];

        let accH = domH;
        let accS = domS;
        let accL = domL;
        if (vibrantBucket) {
          [accH, accS, accL] = rgbToHsl(...vibrantBucket.bestRgb);
        }

        // Dark mode moody stops
        const normDomS =
          sortedBuckets.length > 0
            ? Math.max(0.28, Math.min(0.64, domS * 1.1))
            : domS;
        const normDomL = Math.max(
          0.18,
          Math.min(0.3, domL < 0.18 ? 0.22 : domL * 0.68)
        );
        const normAccS =
          sortedBuckets.length > 0
            ? Math.max(0.38, Math.min(0.74, accS * 1.2))
            : accS;
        const normAccL = Math.max(
          0.26,
          Math.min(0.4, accL < 0.26 ? 0.31 : accL * 0.8)
        );

        const darkStops: AmbientStops = {
          dominant: hslToHex(domH, normDomS, normDomL),
          accent: hslToHex(accH, normAccS, normAccL),
          deep: "#000000",
        };

        // Light mode pastel/airy stops (strict high-contrast readability for #0F172A text)
        const lightDomS =
          sortedBuckets.length > 0
            ? Math.max(0.22, Math.min(0.4, domS * 0.65))
            : Math.min(0.15, domS);
        const lightAccS =
          sortedBuckets.length > 0
            ? Math.max(0.28, Math.min(0.48, accS * 0.72))
            : Math.min(0.18, accS);

        const lightStops: AmbientStops = {
          dominant: hslToHex(domH, lightDomS, 0.91),
          accent: hslToHex(accH, lightAccS, 0.85),
          deep: "#E8EDF4",
        };

        const palette: ArtworkPalette = {
          dominant: darkStops.dominant,
          accent: darkStops.accent,
          deep: darkStops.deep,
          dark: darkStops,
          light: lightStops,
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
