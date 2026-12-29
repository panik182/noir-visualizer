// Colour arithmetic with no runtime imports, so it can be checked without a window.

/** `a` blended towards `b` by `k` (0..1). Anything that is not #rrggbb stays `a`. */
export function mixColor(a: string, b: string, k: number) {
  const ma = /^#?([0-9a-f]{6})$/i.exec(a.trim());
  const mb = /^#?([0-9a-f]{6})$/i.exec(b.trim());
  if (!ma || !mb || k <= 0) return a;
  const t = Math.min(1, k);
  const na = Number.parseInt(ma[1], 16);
  const nb = Number.parseInt(mb[1], 16);
  const ch = (shift: number) => {
    const x = (na >> shift) & 255;
    const y = (nb >> shift) & 255;
    return Math.round(x + (y - x) * t)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}
