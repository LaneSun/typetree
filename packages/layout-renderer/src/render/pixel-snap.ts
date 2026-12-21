import type { FrameCamera, Rect } from '../contracts.js';

export function normalizeDpr(dpr?: number): number {
  return dpr !== undefined && Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
}

export function resolveContextDpr(
  ctx: CanvasRenderingContext2D,
  dpr?: number,
): number {
  if (dpr !== undefined && Number.isFinite(dpr) && dpr > 0) {
    return dpr;
  }
  if (typeof ctx.getTransform === 'function') {
    try {
      const t = ctx.getTransform();
      if (t !== null && t !== undefined && Number.isFinite(t.a) && t.a > 0) {
        return t.a;
      }
    } catch {
      // Fall through to 1
    }
  }
  return 1;
}

export function snapFillPx(v: number, dpr = 1): number {
  const safeDpr = normalizeDpr(dpr);
  return Math.round(v * safeDpr) / safeDpr;
}

export function strokeWidthForCssPx(
  cssPx = 1,
  dpr = 1,
): { readonly lineWidth: number; readonly devPx: number } {
  const safeDpr = normalizeDpr(dpr);
  const devPx = Math.max(1, Math.round(cssPx * safeDpr));
  return { lineWidth: devPx / safeDpr, devPx };
}

export function snapStrokePx(
  v: number,
  strokeDevPx = 1,
  dpr = 1,
): number {
  const safeDpr = normalizeDpr(dpr);
  const devStroke = Math.max(1, Math.round(strokeDevPx));
  if ((devStroke & 1) === 1) {
    return (Math.floor(v * safeDpr) + 0.5) / safeDpr;
  }
  return Math.round(v * safeDpr) / safeDpr;
}

export function snapRectEdges(
  x: number,
  y: number,
  width: number,
  height: number,
  dpr = 1,
): Rect {
  const x0 = snapFillPx(x, dpr);
  const y0 = snapFillPx(y, dpr);
  const x1 = snapFillPx(x + width, dpr);
  const y1 = snapFillPx(y + height, dpr);
  return {
    x: x0,
    y: y0,
    width: Math.max(0, x1 - x0),
    height: Math.max(0, y1 - y0),
  };
}

export function snapCameraToDevicePixels(
  camera: FrameCamera,
  dpr = 1,
): FrameCamera {
  const safeDpr = normalizeDpr(dpr);
  const zoom =
    camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
  const scale = zoom * safeDpr;
  const x = Math.round(camera.x * scale) / scale;
  const y = Math.round(camera.y * scale) / scale;
  if (x === camera.x && y === camera.y) return camera;
  return { ...camera, x, y };
}

export function computeFontBaselineOffset(
  ctx: CanvasRenderingContext2D,
  font: string,
  fontSizePx: number,
  lineHeightPx: number,
): number {
  ctx.font = font;
  if (typeof ctx.measureText === 'function') {
    const metrics = ctx.measureText('Hg') as TextMetrics & {
      readonly fontBoundingBoxAscent?: number;
      readonly fontBoundingBoxDescent?: number;
    };
    const ascent = metrics.fontBoundingBoxAscent;
    const descent = metrics.fontBoundingBoxDescent;
    if (
      typeof ascent === 'number' &&
      typeof descent === 'number' &&
      Number.isFinite(ascent) &&
      Number.isFinite(descent) &&
      ascent + descent > 0
    ) {
      return (lineHeightPx - (ascent + descent)) / 2 + ascent;
    }
  }
  return (lineHeightPx - fontSizePx) / 2 + fontSizePx * 0.8;
}
