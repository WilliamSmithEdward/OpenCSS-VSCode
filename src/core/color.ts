/**
 * Zero-dependency CSS Color 4 parser, converter, and WCAG 2.1 contrast calculator.
 * Supports: #rgb, #rgba, #rrggbb, #rrggbbaa, rgb(), rgba(), hsl(), hsla(), hwb(),
 * lab(), lch(), oklab(), oklch(), and all 148 CSS named colors.
 */

export interface RgbaColor {
  r: number; // 0..1
  g: number; // 0..1
  b: number; // 0..1
  a: number; // 0..1
}

export interface ColorMatch {
  start: number;
  end: number;
  raw: string;
  color: RgbaColor;
}

export const NAMED_COLORS: Readonly<Record<string, string>> = {
  aliceblue: '#f0f8ff', antiquewhite: '#faebd7', aqua: '#00ffff', aquamarine: '#7fffd4',
  azure: '#f0ffff', beige: '#f5f5dc', bisque: '#ffe4c4', black: '#000000',
  blanchedalmond: '#ffebcd', blue: '#0000ff', blueviolet: '#8a2be2', brown: '#a52a2a',
  burlywood: '#deb887', cadetblue: '#5f9ea0', chartreuse: '#7fff00', chocolate: '#d2691e',
  coral: '#ff7f50', cornflowerblue: '#6495ed', cornsilk: '#fff8dc', crimson: '#dc143c',
  cyan: '#00ffff', darkblue: '#00008b', darkcyan: '#008b8b', darkgoldenrod: '#b8860b',
  darkgray: '#a9a9a9', darkgreen: '#006400', darkgrey: '#a9a9a9', darkkhaki: '#bdb76b',
  darkmagenta: '#8b008b', darkolivegreen: '#556b2f', darkorange: '#ff8c00', darkorchid: '#9932cc',
  darkred: '#8b0000', darksalmon: '#e9967a', darkseagreen: '#8fbc8f', darkslateblue: '#483d8b',
  darkslategray: '#2f4f4f', darkslategrey: '#2f4f4f', darkturquoise: '#00ced1', darkviolet: '#9400d3',
  deeppink: '#ff1493', deepskyblue: '#00bfff', dimgray: '#696969', dimgrey: '#696969',
  dodgerblue: '#1e90ff', firebrick: '#b22222', floralwhite: '#fffaf0', forestgreen: '#228b22',
  fuchsia: '#ff00ff', gainsboro: '#dcdcdc', ghostwhite: '#f8f8ff', gold: '#ffd700',
  goldenrod: '#daa520', gray: '#808080', green: '#008000', greenyellow: '#adff2f',
  grey: '#808080', honeydew: '#f0fff0', hotpink: '#ff69b4', indianred: '#cd5c5c',
  indigo: '#4b0082', ivory: '#fffff0', khaki: '#f0e68c', lavender: '#e6e6fa',
  lavenderblush: '#fff0f5', lawngreen: '#7cfc00', lemonchiffon: '#fffacd', lightblue: '#add8e6',
  lightcoral: '#f08080', lightcyan: '#e0ffff', lightgoldenrodyellow: '#fafad2', lightgray: '#d3d3d3',
  lightgreen: '#90ee90', lightgrey: '#d3d3d3', lightpink: '#ffb6c1', lightsalmon: '#ffa07a',
  lightseagreen: '#20b2aa', lightskyblue: '#87cefa', lightslategray: '#778899', lightslategrey: '#778899',
  lightsteelblue: '#b0c4de', lightyellow: '#ffffe0', lime: '#00ff00', limegreen: '#32cd32',
  linen: '#faf0e6', magenta: '#ff00ff', maroon: '#800000', mediumaquamarine: '#66cdaa',
  mediumblue: '#0000cd', mediumorchid: '#ba55d3', mediumpurple: '#9370db', mediumseagreen: '#3cb371',
  mediumslateblue: '#7b68ee', mediumspringgreen: '#00fa9a', mediumturquoise: '#48d1cc', mediumvioletred: '#c71585',
  midnightblue: '#191970', mintcream: '#f5fffa', mistyrose: '#ffe4e1', moccasin: '#ffe4b5',
  navajowhite: '#ffdead', navy: '#000080', oldlace: '#fdf5e6', olive: '#808000',
  olivedrab: '#6b8e23', orange: '#ffa500', orangered: '#ff4500', orchid: '#da70d6',
  palegoldenrod: '#eee8aa', palegreen: '#98fb98', paleturquoise: '#afeeee', palevioletred: '#db7093',
  papayawhip: '#ffefd5', peachpuff: '#ffdab9', peru: '#cd853f', pink: '#ffc0cb',
  plum: '#dda0dd', powderblue: '#b0e0e6', purple: '#800080', rebeccapurple: '#663399',
  red: '#ff0000', rosybrown: '#bc8f8f', royalblue: '#4169e1', saddlebrown: '#8b4513',
  salmon: '#fa8072', sandybrown: '#f4a460', seagreen: '#2e8b57', seashell: '#fff5ee',
  sienna: '#a0522d', silver: '#c0c0c0', skyblue: '#87ceeb', slateblue: '#6a5acd',
  slategray: '#708090', slategrey: '#708090', snow: '#fffafa', springgreen: '#00ff7f',
  steelblue: '#4682b4', tan: '#d2b48c', teal: '#008080', thistle: '#d8bfd8',
  tomato: '#ff6347', turquoise: '#40e0d0', violet: '#ee82ee', wheat: '#f5deb3',
  white: '#ffffff', whitesmoke: '#f5f5f5', yellow: '#ffff00', yellowgreen: '#9acd32',
  transparent: '#00000000',
};

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

function parseHex(raw: string): RgbaColor | undefined {
  const h = raw.slice(1);
  if (h.length === 3 || h.length === 4) {
    if (!/^[0-9a-f]+$/i.test(h)) return undefined;
    const r = parseInt(h[0] + h[0], 16) / 255;
    const g = parseInt(h[1] + h[1], 16) / 255;
    const b = parseInt(h[2] + h[2], 16) / 255;
    const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
    return { r, g, b, a };
  }
  if (h.length === 6 || h.length === 8) {
    if (!/^[0-9a-f]+$/i.test(h)) return undefined;
    const r = parseInt(h.slice(0, 2), 16) / 255;
    const g = parseInt(h.slice(2, 4), 16) / 255;
    const b = parseInt(h.slice(4, 6), 16) / 255;
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }
  return undefined;
}

function parseAngleDeg(s: string): number | undefined {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/i.exec(s);
  if (!m) return undefined;
  const val = parseFloat(m[1]);
  switch ((m[2] ?? 'deg').toLowerCase()) {
    case 'deg': return val;
    case 'rad': return (val * 180) / Math.PI;
    case 'grad': return val * 0.9;
    case 'turn': return val * 360;
    default: return undefined;
  }
}

function parseAlpha(s: string | undefined): number {
  if (!s) return 1;
  if (s.endsWith('%')) return clamp01(parseFloat(s) / 100);
  const v = parseFloat(s);
  return Number.isNaN(v) ? 1 : clamp01(v);
}

function splitColorArgs(inner: string): { parts: string[]; alpha?: string } {
  const slashIdx = inner.indexOf('/');
  let main = inner;
  let alpha: string | undefined;
  if (slashIdx >= 0) {
    main = inner.slice(0, slashIdx);
    alpha = inner.slice(slashIdx + 1).trim();
  }
  const parts = main.includes(',')
    ? main.split(',').map((p) => p.trim()).filter(Boolean)
    : main.trim().split(/\s+/).filter(Boolean);
  if (!alpha && parts.length === 4) {
    alpha = parts.pop();
  }
  return { parts, alpha };
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (hn < 60) [r, g, b] = [c, x, 0];
  else if (hn < 120) [r, g, b] = [x, c, 0];
  else if (hn < 180) [r, g, b] = [0, c, x];
  else if (hn < 240) [r, g, b] = [0, x, c];
  else if (hn < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [clamp01(r + m), clamp01(g + m), clamp01(b + m)];
}

function hwbToRgb(h: number, w: number, bl: number): [number, number, number] {
  if (w + bl >= 1) {
    const g = w / (w + bl);
    return [g, g, g];
  }
  const [r, g, b] = hslToRgb(h, 1, 0.5);
  const f = 1 - w - bl;
  return [clamp01(r * f + w), clamp01(g * f + w), clamp01(b * f + w)];
}

function linearToSrgb(c: number): number {
  const abs = Math.abs(c);
  const v = abs > 0.0031308 ? 1.055 * Math.pow(abs, 1 / 2.4) - 0.055 : 12.92 * abs;
  return clamp01(c < 0 ? -v : v);
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function oklabToRgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  return [linearToSrgb(r), linearToSrgb(g), linearToSrgb(bl)];
}

function rgbToOklab(c: RgbaColor): [number, number, number] {
  const lr = srgbToLinear(c.r);
  const lg = srgbToLinear(c.g);
  const lb = srgbToLinear(c.b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

/** CIE Lab (D50) -> XYZ D50 -> XYZ D65 (Bradford) -> linear sRGB -> sRGB. */
function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;
  const eps = 216 / 24389;
  const kappa = 24389 / 27;
  const xr = fx * fx * fx > eps ? fx * fx * fx : (116 * fx - 16) / kappa;
  const yr = L > kappa * eps ? Math.pow((L + 16) / 116, 3) : L / kappa;
  const zr = fz * fz * fz > eps ? fz * fz * fz : (116 * fz - 16) / kappa;
  // D50 reference white
  const X50 = xr * 0.96422;
  const Y50 = yr * 1.0;
  const Z50 = zr * 0.82521;
  // Bradford D50 -> D65
  const X65 = 0.9555766 * X50 - 0.0230393 * Y50 + 0.0631636 * Z50;
  const Y65 = -0.0282895 * X50 + 1.0099416 * Y50 + 0.0210077 * Z50;
  const Z65 = 0.0122982 * X50 - 0.0204830 * Y50 + 1.3299098 * Z50;
  // XYZ D65 -> linear sRGB
  const r = 3.2404542 * X65 - 1.5371385 * Y65 - 0.4985314 * Z65;
  const g = -0.9692660 * X65 + 1.8760108 * Y65 + 0.0415560 * Z65;
  const bl = 0.0556434 * X65 - 0.2040259 * Y65 + 1.0572252 * Z65;
  return [linearToSrgb(r), linearToSrgb(g), linearToSrgb(bl)];
}

function splitTopLevelCommasColor(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = s.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseColorMix(inner: string, depth: number): RgbaColor | undefined {
  if (depth > 3) return undefined;
  const args = splitTopLevelCommasColor(inner);
  if (args.length !== 3) return undefined;
  const spaceMatch = /^in\s+([a-z0-9-]+)(?:\s+(?:shorter|longer|increasing|decreasing)\s+hue)?$/i.exec(args[0]);
  if (!spaceMatch) return undefined;
  const space = spaceMatch[1].toLowerCase();

  const parseMixArg = (raw: string): { color: RgbaColor; pct?: number } | undefined => {
    const pctMatch = /\s+(\d+(?:\.\d+)?)%$/.exec(raw);
    const pct = pctMatch ? parseFloat(pctMatch[1]) : undefined;
    const colorStr = pctMatch ? raw.slice(0, pctMatch.index).trim() : raw.trim();
    const color = parseColor(colorStr, depth + 1);
    return color ? { color, pct } : undefined;
  };

  const a1 = parseMixArg(args[1]);
  const a2 = parseMixArg(args[2]);
  if (!a1 || !a2) return undefined;

  let p1: number;
  let p2: number;
  if (a1.pct === undefined && a2.pct === undefined) { p1 = 50; p2 = 50; }
  else if (a1.pct === undefined) { p2 = a2.pct!; p1 = Math.max(0, 100 - p2); }
  else if (a2.pct === undefined) { p1 = a1.pct; p2 = Math.max(0, 100 - p1); }
  else { p1 = a1.pct; p2 = a2.pct; }
  const sum = p1 + p2;
  if (sum <= 0) return undefined;
  const w1 = p1 / sum;
  const w2 = p2 / sum;
  const alphaMult = sum < 100 ? sum / 100 : 1;
  const outA = clamp01((a1.color.a * w1 + a2.color.a * w2) * alphaMult);

  if (space === 'oklab' || space === 'oklch') {
    const [l1, oa1, ob1] = rgbToOklab(a1.color);
    const [l2, oa2, ob2] = rgbToOklab(a2.color);
    const [r, g, b] = oklabToRgb(l1 * w1 + l2 * w2, oa1 * w1 + oa2 * w2, ob1 * w1 + ob2 * w2);
    return { r, g, b, a: outA };
  }
  return {
    r: clamp01(a1.color.r * w1 + a2.color.r * w2),
    g: clamp01(a1.color.g * w1 + a2.color.g * w2),
    b: clamp01(a1.color.b * w1 + a2.color.b * w2),
    a: outA,
  };
}

export function rgbToOklch(c: RgbaColor): { l: number; c: number; h: number } {
  const lr = srgbToLinear(c.r);
  const lg = srgbToLinear(c.g);
  const lb = srgbToLinear(c.b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const C = Math.hypot(a, b);
  let H = (Math.atan2(b, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { l: L, c: C, h: C < 1e-4 ? 0 : H };
}

export function rgbToHsl(c: RgbaColor): { h: number; s: number; l: number } {
  const max = Math.max(c.r, c.g, c.b);
  const min = Math.min(c.r, c.g, c.b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === c.r) h = ((c.g - c.b) / d + (c.g < c.b ? 6 : 0)) * 60;
  else if (max === c.g) h = ((c.b - c.r) / d + 2) * 60;
  else h = ((c.r - c.g) / d + 4) * 60;
  return { h, s, l };
}

export function parseColor(raw: string, depth = 0): RgbaColor | undefined {
  const s = raw.trim();
  if (!s || depth > 4) return undefined;
  if (s.startsWith('#')) return parseHex(s);
  const lower = s.toLowerCase();
  if (Object.hasOwn(NAMED_COLORS, lower)) return parseHex(NAMED_COLORS[lower]);

  if (lower.startsWith('color-mix(') && s.endsWith(')')) {
    return parseColorMix(s.slice(10, -1), depth);
  }

  // CSS Color 4: color(srgb r g b [/ a]) and color(display-p3 r g b [/ a])
  if (lower.startsWith('color(') && s.endsWith(')')) {
    const inner = s.slice(6, -1).trim();
    const slashIdx = inner.indexOf('/');
    const mainPart = slashIdx >= 0 ? inner.slice(0, slashIdx).trim() : inner;
    const alphaPart = slashIdx >= 0 ? inner.slice(slashIdx + 1).trim() : undefined;
    const parts = mainPart.split(/\s+/).filter(Boolean);
    if (parts.length === 4) {
      const space = parts[0].toLowerCase();
      const ch = parts.slice(1).map((p) => (p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p)));
      if (!ch.some(Number.isNaN)) {
        const a = parseAlpha(alphaPart);
        if (space === 'srgb') return { r: clamp01(ch[0]), g: clamp01(ch[1]), b: clamp01(ch[2]), a };
        if (space === 'srgb-linear') return { r: linearToSrgb(ch[0]), g: linearToSrgb(ch[1]), b: linearToSrgb(ch[2]), a };
        if (space === 'display-p3') {
          const lr = srgbToLinear(clamp01(ch[0]));
          const lg = srgbToLinear(clamp01(ch[1]));
          const lb = srgbToLinear(clamp01(ch[2]));
          // Display-P3 linear -> sRGB linear
          const sr = 1.2249401 * lr - 0.2249404 * lg;
          const sg = -0.0420569 * lr + 1.0420571 * lg;
          const sb = -0.0196376 * lr - 0.0786361 * lg + 1.0982735 * lb;
          return { r: linearToSrgb(sr), g: linearToSrgb(sg), b: linearToSrgb(sb), a };
        }
      }
    }
    return undefined;
  }

  const fnMatch = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*([^()]+)\s*\)$/i.exec(s);
  if (!fnMatch) return undefined;
  const fn = fnMatch[1].toLowerCase();
  const { parts, alpha } = splitColorArgs(fnMatch[2]);
  if (parts.length !== 3) return undefined;
  const a = parseAlpha(alpha);

  if (fn === 'rgb' || fn === 'rgba') {
    const ch = parts.map((p) => {
      if (p.endsWith('%')) return clamp01(parseFloat(p) / 100);
      return clamp01(parseFloat(p) / 255);
    });
    if (ch.some(Number.isNaN)) return undefined;
    return { r: ch[0], g: ch[1], b: ch[2], a };
  }

  if (fn === 'hsl' || fn === 'hsla') {
    const h = parseAngleDeg(parts[0]);
    if (h === undefined || !parts[1].endsWith('%') || !parts[2].endsWith('%')) return undefined;
    const sat = clamp01(parseFloat(parts[1]) / 100);
    const lig = clamp01(parseFloat(parts[2]) / 100);
    if (Number.isNaN(sat) || Number.isNaN(lig)) return undefined;
    const [r, g, b] = hslToRgb(h, sat, lig);
    return { r, g, b, a };
  }

  if (fn === 'hwb') {
    const h = parseAngleDeg(parts[0]);
    if (h === undefined || !parts[1].endsWith('%') || !parts[2].endsWith('%')) return undefined;
    const w = clamp01(parseFloat(parts[1]) / 100);
    const bl = clamp01(parseFloat(parts[2]) / 100);
    if (Number.isNaN(w) || Number.isNaN(bl)) return undefined;
    const [r, g, b] = hwbToRgb(h, w, bl);
    return { r, g, b, a };
  }

  if (fn === 'lab') {
    const L = parts[0].endsWith('%') ? parseFloat(parts[0]) : parseFloat(parts[0]);
    const la = parts[1].endsWith('%') ? parseFloat(parts[1]) * 1.25 : parseFloat(parts[1]);
    const lb = parts[2].endsWith('%') ? parseFloat(parts[2]) * 1.25 : parseFloat(parts[2]);
    if (Number.isNaN(L) || Number.isNaN(la) || Number.isNaN(lb)) return undefined;
    const [r, g, b] = labToRgb(L, la, lb);
    return { r, g, b, a };
  }

  if (fn === 'lch') {
    const L = parts[0].endsWith('%') ? parseFloat(parts[0]) : parseFloat(parts[0]);
    const C = parts[1].endsWith('%') ? parseFloat(parts[1]) * 1.5 : parseFloat(parts[1]);
    const H = parseAngleDeg(parts[2]);
    if (Number.isNaN(L) || Number.isNaN(C) || H === undefined) return undefined;
    const rad = (H * Math.PI) / 180;
    const [r, g, b] = labToRgb(L, C * Math.cos(rad), C * Math.sin(rad));
    return { r, g, b, a };
  }

  if (fn === 'oklab') {
    const L = parts[0].endsWith('%') ? parseFloat(parts[0]) / 100 : parseFloat(parts[0]);
    const oa = parts[1].endsWith('%') ? (parseFloat(parts[1]) / 100) * 0.4 : parseFloat(parts[1]);
    const ob = parts[2].endsWith('%') ? (parseFloat(parts[2]) / 100) * 0.4 : parseFloat(parts[2]);
    if (Number.isNaN(L) || Number.isNaN(oa) || Number.isNaN(ob)) return undefined;
    const [r, g, b] = oklabToRgb(L, oa, ob);
    return { r, g, b, a };
  }

  if (fn === 'oklch') {
    const L = parts[0].endsWith('%') ? parseFloat(parts[0]) / 100 : parseFloat(parts[0]);
    const C = parts[1].endsWith('%') ? (parseFloat(parts[1]) / 100) * 0.4 : parseFloat(parts[1]);
    const H = parseAngleDeg(parts[2]);
    if (Number.isNaN(L) || Number.isNaN(C) || H === undefined) return undefined;
    const rad = (H * Math.PI) / 180;
    const [r, g, b] = oklabToRgb(L, C * Math.cos(rad), C * Math.sin(rad));
    return { r, g, b, a };
  }

  return undefined;
}

export function formatHex(c: RgbaColor): string {
  const hex2 = (v: number) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0');
  const base = `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
  return c.a < 0.999 ? `${base}${hex2(c.a)}` : base;
}

export function formatRgb(c: RgbaColor): string {
  const r = Math.round(clamp01(c.r) * 255);
  const g = Math.round(clamp01(c.g) * 255);
  const b = Math.round(clamp01(c.b) * 255);
  if (c.a < 0.999) return `rgb(${r} ${g} ${b} / ${Number(c.a.toFixed(2))})`;
  return `rgb(${r} ${g} ${b})`;
}

export function formatHsl(c: RgbaColor): string {
  const { h, s, l } = rgbToHsl(c);
  const hr = Math.round(h);
  const sr = Math.round(s * 100);
  const lr = Math.round(l * 100);
  if (c.a < 0.999) return `hsl(${hr} ${sr}% ${lr}% / ${Number(c.a.toFixed(2))})`;
  return `hsl(${hr} ${sr}% ${lr}%)`;
}

export function formatOklch(c: RgbaColor): string {
  const { l, c: ch, h } = rgbToOklch(c);
  const ls = Number(l.toFixed(3));
  const cs = Number(ch.toFixed(3));
  const hs = Number(h.toFixed(1));
  if (c.a < 0.999) return `oklch(${ls} ${cs} ${hs} / ${Number(c.a.toFixed(2))})`;
  return `oklch(${ls} ${cs} ${hs})`;
}

/** WCAG 2.1 relative luminance and contrast ratio (1..21). */
export function relativeLuminance(c: RgbaColor): number {
  const r = srgbToLinear(c.r);
  const g = srgbToLinear(c.g);
  const b = srgbToLinear(c.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fg: RgbaColor, bg: RgbaColor): number {
  // Alpha-composite fg over bg if translucent
  const r = fg.r * fg.a + bg.r * (1 - fg.a);
  const g = fg.g * fg.a + bg.g * (1 - fg.a);
  const b = fg.b * fg.a + bg.b * (1 - fg.a);
  const l1 = relativeLuminance({ r, g, b, a: 1 });
  const l2 = relativeLuminance(bg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

export function wcagRating(ratio: number): 'AAA' | 'AA' | 'AA Large' | 'Fail' {
  if (ratio >= 7) return 'AAA';
  if (ratio >= 4.5) return 'AA';
  if (ratio >= 3) return 'AA Large';
  return 'Fail';
}

const COLOR_SCAN_RE = /#[0-9a-fA-F]{3,8}\b|\bcolor-mix\((?:[^()]|\([^()]*\))+\)|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]+\)/gi;

const MAX_COLOR_VALUE_LEN = 16_384;
const MAX_COLORS_PER_VALUE = 64;

/** Extracts all literal color occurrences within a declaration value string. */
export function findColorsInValue(value: string, valueStartOffset: number): ColorMatch[] {
  if (value.length > MAX_COLOR_VALUE_LEN) return [];
  const out: ColorMatch[] = [];
  COLOR_SCAN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = COLOR_SCAN_RE.exec(value)) !== null) {
    if (out.length >= MAX_COLORS_PER_VALUE) return out;
    const parsed = parseColor(m[0]);
    if (parsed) {
      out.push({
        start: valueStartOffset + m.index,
        end: valueStartOffset + m.index + m[0].length,
        raw: m[0],
        color: parsed,
      });
    }
  }
  // Check standalone named color words (only if not inside a function already matched)
  const wordRe = /\b[a-z]{3,20}\b/gi;
  while ((m = wordRe.exec(value)) !== null) {
    if (out.length >= MAX_COLORS_PER_VALUE) return out;
    const lower = m[0].toLowerCase();
    if (!Object.hasOwn(NAMED_COLORS, lower) || lower === 'transparent') continue;
    const absStart = valueStartOffset + m.index;
    const absEnd = absStart + m[0].length;
    // Skip if preceded by `-`, `.`, `#`, `$`, `@` or followed by `-` or `(`
    const prev = m.index > 0 ? value[m.index - 1] : '';
    const next = m.index + m[0].length < value.length ? value[m.index + m[0].length] : '';
    if (prev === '-' || prev === '.' || prev === '#' || prev === '$' || prev === '@' || next === '-' || next === '(') continue;
    if (out.some((o) => absStart >= o.start && absEnd <= o.end)) continue;
    const parsed = parseColor(lower);
    if (parsed) out.push({ start: absStart, end: absEnd, raw: m[0], color: parsed });
  }
  return out;
}
