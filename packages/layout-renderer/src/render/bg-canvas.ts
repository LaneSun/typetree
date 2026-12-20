import { ScalarSubKind } from '@typetree/core';
import type { DocReader } from '@typetree/core';
import type {
  CustomPainter,
  FrameCamera,
  ResolvedHueColors,
  SceneDecor,
  SceneFrameRect,
  SceneIRPacket,
  SceneTextRun,
  ThemePaletteSnapshot,
} from '../contracts.js';

export const CIRCUIT_BREAKER_THRESHOLD = 3;

export type PainterErrorCallback = (
  painterId: string,
  error: unknown,
  circuitBroken: boolean,
) => void;

interface PainterBreakerState {
  consecutiveFailures: number;
  broken: boolean;
}

const painterBreakerStates = new WeakMap<CustomPainter, PainterBreakerState>();

const CULL_MARGIN = 32;

const ERROR_STROKE_DARK = 'oklch(0.66 0.22 25)';
const ERROR_STROKE_LIGHT = 'oklch(0.55 0.22 25)';
const WARNING_STROKE_DARK = 'oklch(0.74 0.18 82)';
const WARNING_STROKE_LIGHT = 'oklch(0.62 0.17 82)';
const ERROR_TEXT_DARK = 'oklch(0.68 0.19 25)';
const ERROR_TEXT_LIGHT = 'oklch(0.55 0.22 25)';

function getBreakerState(painter: CustomPainter): PainterBreakerState {
  let state = painterBreakerStates.get(painter);
  if (state === undefined) {
    state = { consecutiveFailures: 0, broken: false };
    painterBreakerStates.set(painter, state);
  }
  return state;
}

export function resetPainterCircuitBreaker(painter: CustomPainter): void {
  painterBreakerStates.set(painter, { consecutiveFailures: 0, broken: false });
}

export function isPainterCircuitBroken(painter: CustomPainter): boolean {
  return painterBreakerStates.get(painter)?.broken ?? false;
}

function recordPainterSuccess(painter: CustomPainter): void {
  const state = getBreakerState(painter);
  state.consecutiveFailures = 0;
}

function recordPainterFailure(painter: CustomPainter): boolean {
  const state = getBreakerState(painter);
  state.consecutiveFailures += 1;
  if (state.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
    state.broken = true;
    return true;
  }
  return false;
}

function snapFill(value: number): number {
  return Math.round(value);
}

function snapStroke(value: number): number {
  return Math.floor(value) + 0.5;
}

function normalizeZoom(camera: FrameCamera): number {
  return camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
}

function formatCssNumber(value: number): string {
  return String(Number(value.toFixed(3)));
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function isOutsideViewport(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
): boolean {
  return (
    x + width < -CULL_MARGIN ||
    x > viewportWidth + CULL_MARGIN ||
    y + height < -CULL_MARGIN ||
    y > viewportHeight + CULL_MARGIN
  );
}

function isSegmentOutsideViewport(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  viewportWidth: number,
  viewportHeight: number,
): boolean {
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  return (
    maxX < -CULL_MARGIN ||
    minX > viewportWidth + CULL_MARGIN ||
    maxY < -CULL_MARGIN ||
    minY > viewportHeight + CULL_MARGIN
  );
}

function resolveDiagnosticStroke(
  palette: ThemePaletteSnapshot,
  severity: 'error' | 'warning',
): string {
  if (severity === 'warning') {
    return palette.mode === 'dark' ? WARNING_STROKE_DARK : WARNING_STROKE_LIGHT;
  }
  return palette.mode === 'dark' ? ERROR_STROKE_DARK : ERROR_STROKE_LIGHT;
}

function resolveErrorMessageColor(palette: ThemePaletteSnapshot): string {
  return palette.mode === 'dark' ? ERROR_TEXT_DARK : ERROR_TEXT_LIGHT;
}

function resolveDiagnosticFill(
  palette: ThemePaletteSnapshot,
  severity: 'error' | 'warning',
): string {
  return palette.resolveHue(severity === 'warning' ? 'amber' : 'red').bg;
}

function drawPainterFallback(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  painterId: string,
  palette: ThemePaletteSnapshot,
  zoom: number,
): void {
  if (width <= 0 || height <= 0) return;
  ctx.save();
  try {
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.beginPath();
    ctx.rect(x, y, width, height);
    ctx.clip();

    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.resolveHue('red').bg;
    roundedRectPath(ctx, x, y, width, height, radius);
    ctx.fill();

    ctx.strokeStyle = resolveDiagnosticStroke(palette, 'error');
    ctx.lineWidth = 1;
    roundedRectPath(
      ctx,
      snapStroke(x),
      snapStroke(y),
      Math.max(0, width - 1),
      Math.max(0, height - 1),
      radius,
    );
    ctx.stroke();

    const fontPx = Math.max(
      8,
      Math.round(Math.min(12, palette.fontSizePx * zoom * 0.8)),
    );
    ctx.fillStyle = resolveDiagnosticStroke(palette, 'error');
    ctx.font = `${fontPx}px ${palette.fontMono}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`! ${painterId}`, x + 4, y + height / 2);
  } finally {
    ctx.restore();
  }
}

function paintFrame(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  frame: SceneFrameRect,
  palette: ThemePaletteSnapshot,
  zoom: number,
  customPainters: ReadonlyMap<string, CustomPainter> | undefined,
  reader: DocReader | undefined,
  onPainterError: PainterErrorCallback | undefined,
): void {
  const sx = (frame.rect.x - camera.x) * zoom;
  const sy = (frame.rect.y - camera.y) * zoom;
  const sw = frame.rect.width * zoom;
  const sh = frame.rect.height * zoom;

  if (
    isOutsideViewport(
      sx,
      sy,
      sw,
      sh,
      camera.viewportWidth,
      camera.viewportHeight,
    )
  ) {
    return;
  }

  const colors = palette.resolveHue(frame.hue);
  const radius = Math.max(0, palette.radius);
  const fx = snapFill(sx);
  const fy = snapFill(sy);
  const fw = snapFill(sw);
  const fh = snapFill(sh);
  const ix = fx + 0.5;
  const iy = fy + 0.5;
  const iw = Math.max(0, fw - 1);
  const ih = Math.max(0, fh - 1);

  ctx.globalAlpha = 1;

  switch (frame.surface) {
    case 'none':
      break;
    case 'inline':
      ctx.fillStyle = colors.bg;
      roundedRectPath(ctx, fx, fy, fw, fh, radius);
      ctx.fill();
      ctx.strokeStyle = palette.bg;
      ctx.lineWidth = 1;
      roundedRectPath(ctx, ix, iy, iw, ih, radius);
      ctx.stroke();
      break;
    case 'fill':
      ctx.fillStyle = colors.bg;
      roundedRectPath(ctx, fx, fy, fw, fh, radius);
      ctx.fill();
      break;
    case 'bg':
      ctx.fillStyle = palette.bg;
      roundedRectPath(ctx, fx, fy, fw, fh, radius);
      ctx.fill();
      break;
    case 'code':
      ctx.fillStyle = palette.bgSunken;
      roundedRectPath(ctx, fx, fy, fw, fh, radius);
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1;
      roundedRectPath(ctx, ix, iy, iw, ih, radius);
      ctx.stroke();
      break;
    case 'badge':
      ctx.fillStyle = colors.fill;
      roundedRectPath(ctx, fx, fy, fw, fh, radius);
      ctx.fill();
      ctx.strokeStyle = colors.stroke;
      ctx.lineWidth = 1;
      roundedRectPath(ctx, ix, iy, iw, ih, radius);
      ctx.stroke();
      break;
    case 'placeholder': {
      const pw = Math.max(fw, Math.round(16 * zoom));
      const ph = Math.max(fh, Math.round(14 * zoom));

      ctx.globalAlpha = 0.5;
      ctx.fillStyle = colors.bg;
      roundedRectPath(ctx, fx, fy, pw, ph, radius);
      ctx.fill();

      ctx.globalAlpha = 0.45;
      ctx.strokeStyle = colors.stroke;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 2]);
      roundedRectPath(
        ctx,
        ix,
        iy,
        Math.max(0, pw - 1),
        Math.max(0, ph - 1),
        radius,
      );
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      break;
    }
    case 'error': {
      const severity = frame.diagnosticSeverity === 'warning' ? 'warning' : 'error';
      ctx.fillStyle = resolveDiagnosticFill(palette, severity);
      roundedRectPath(ctx, fx, fy, fw, fh, radius);
      ctx.fill();
      ctx.strokeStyle = resolveDiagnosticStroke(palette, severity);
      ctx.lineWidth = 1;
      roundedRectPath(ctx, ix, iy, iw, ih, radius);
      ctx.stroke();
      break;
    }
  }

  if (frame.booleanPill === true) {
    ctx.globalAlpha = 1;
    ctx.strokeStyle = colors.stroke;
    ctx.lineWidth = 1;
    roundedRectPath(ctx, ix, iy, iw, ih, radius);
    ctx.stroke();

    const size = Math.max(6, Math.min(10, Math.round(8 * zoom)));
    const bx = snapFill(sx + 3 * zoom);
    const by = snapFill(sy + (sh - size) / 2);
    ctx.fillStyle = colors.fill;
    ctx.fillRect(bx, by, size, size);

    ctx.strokeStyle = colors.stroke;
    ctx.lineWidth = 1;
    roundedRectPath(
      ctx,
      bx + 0.5,
      by + 0.5,
      Math.max(0, size - 1),
      Math.max(0, size - 1),
      Math.min(1, radius),
    );
    ctx.stroke();

    if (
      reader !== undefined &&
      typeof reader.exists === 'function' &&
      typeof reader.subKind === 'function' &&
      reader.exists(frame.nodeId) &&
      reader.subKind(frame.nodeId) === ScalarSubKind.BoolTrue
    ) {
      ctx.fillStyle = colors.fg;
      ctx.fillRect(
        bx + 2,
        by + 2,
        Math.max(2, size - 4),
        Math.max(2, size - 4),
      );
    }
  } else if (frame.surface === 'fill' && frame.hue === 'blue') {
    ctx.globalAlpha = 1;
    ctx.strokeStyle = colors.stroke;
    ctx.lineWidth = 1;
    roundedRectPath(ctx, ix, iy, iw, ih, radius);
    ctx.stroke();
  }

  if (frame.isHeader) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.bgElevated;
    roundedRectPath(ctx, fx, fy, fw, fh, radius);
    ctx.fill();
    if (fw > 0 && fh > 0) {
      const lineY = fy + fh - 0.5;
      const lineX1 = fx + 0.5;
      const lineX2 = Math.max(lineX1, fx + fw - 0.5);
      ctx.strokeStyle = palette.borderStrong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(lineX1, lineY);
      ctx.lineTo(lineX2, lineY);
      ctx.stroke();
    }
  }

  if (frame.isFooter) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.bgElevated;
    roundedRectPath(ctx, fx, fy, fw, fh, radius);
    ctx.fill();
    if (fw > 0 && fh > 0) {
      const lineY = fy + 0.5;
      const lineX1 = fx + 0.5;
      const lineX2 = Math.max(lineX1, fx + fw - 0.5);
      ctx.strokeStyle = palette.borderStrong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(lineX1, lineY);
      ctx.lineTo(lineX2, lineY);
      ctx.stroke();
    }
  }

  if (frame.isGhost && fw > 0 && fh > 0) {
    ctx.save();
    try {
      ctx.shadowBlur = 0;
      ctx.shadowColor = 'transparent';
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
      ctx.beginPath();
      ctx.rect(fx, fy, fw, fh);
      ctx.clip();

      ctx.globalAlpha = 0.55;
      ctx.fillStyle = palette.bgSunken;
      ctx.fillRect(fx, fy, fw, fh);

      ctx.globalAlpha = 0.45;
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let d = -fh; d < fw; d += 6) {
        ctx.moveTo(snapStroke(fx + d), snapStroke(fy + fh));
        ctx.lineTo(snapStroke(fx + d + fh), snapStroke(fy));
      }
      ctx.stroke();
    } finally {
      ctx.restore();
    }
  }

  if (frame.diagnosticSeverity !== undefined && frame.surface !== 'error') {
    ctx.globalAlpha = 1;
    ctx.strokeStyle = resolveDiagnosticStroke(
      palette,
      frame.diagnosticSeverity,
    );
    ctx.lineWidth = 1;
    roundedRectPath(ctx, ix, iy, iw, ih, radius);
    ctx.stroke();
  }

  if (frame.customPainterId !== undefined && customPainters !== undefined) {
    const painter = customPainters.get(frame.customPainterId);
    if (painter !== undefined && reader !== undefined) {
      if (isPainterCircuitBroken(painter)) {
        drawPainterFallback(ctx, fx, fy, fw, fh, radius, painter.id, palette, zoom);
      } else {
        let restored = false;
        ctx.save();
        try {
          ctx.beginPath();
          ctx.rect(fx, fy, fw, fh);
          ctx.clip();
          painter.paint(
            ctx,
            { x: sx, y: sy, width: sw, height: sh },
            reader,
            frame.nodeId,
            palette,
          );
          recordPainterSuccess(painter);
        } catch (err) {
          ctx.restore();
          restored = true;
          const broken = recordPainterFailure(painter);
          drawPainterFallback(
            ctx,
            fx,
            fy,
            fw,
            fh,
            radius,
            painter.id,
            palette,
            zoom,
          );
          onPainterError?.(painter.id, err, broken);
        } finally {
          if (!restored) {
            ctx.restore();
          }
        }
      }
    }
  }
}

function paintDecor(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  decor: SceneDecor,
  palette: ThemePaletteSnapshot,
  zoom: number,
): void {
  if (decor.kind === 'none') return;

  const sx = (decor.rect.x - camera.x) * zoom;
  const sy = (decor.rect.y - camera.y) * zoom;
  const sw = decor.rect.width * zoom;
  const sh = decor.rect.height * zoom;

  if (
    isOutsideViewport(
      sx,
      sy,
      sw,
      sh,
      camera.viewportWidth,
      camera.viewportHeight,
    )
  ) {
    return;
  }

  const colors: ResolvedHueColors = palette.resolveHue(decor.hue);
  const radius = Math.max(0, palette.radius);

  switch (decor.kind) {
    case 'hint-bar': {
      const marginY = Math.min(4 * zoom, sh * 0.25);
      const marginX = 2 * zoom;
      const barW = Math.max(2, Math.round(3 * zoom));
      const barH = Math.max(2, Math.round(sh - marginY * 2));
      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.stroke;
      roundedRectPath(
        ctx,
        snapFill(sx + marginX),
        snapFill(sy + marginY),
        barW,
        barH,
        barW / 2,
      );
      ctx.fill();
      break;
    }
    case 'sbracket': {
      const t = Math.max(1, Math.round(2 * zoom));
      const ear = Math.max(3, Math.min(6, Math.round(4 * zoom)));
      const marginY = Math.min(4 * zoom, sh * 0.2);
      const padX = Math.max(1, Math.round(2 * zoom));
      const leftX = snapFill(sx + padX);
      const rightEdge = snapFill(sx + sw - padX);
      const barTop = snapFill(sy + marginY);
      const barBottom = snapFill(sy + sh - marginY);
      const barH = Math.max(t, barBottom - barTop);
      const leftEar = Math.min(ear, Math.max(0, sw));
      const rightEar = Math.min(ear, Math.max(0, sw));

      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.stroke;
      ctx.fillRect(leftX, barTop, t, barH);
      ctx.fillRect(leftX, barTop, leftEar, t);
      ctx.fillRect(leftX, barTop + barH - t, leftEar, t);

      const rightX = rightEdge - t;
      ctx.fillRect(rightX, barTop, t, barH);
      ctx.fillRect(rightEdge - rightEar, barTop, rightEar, t);
      ctx.fillRect(rightEdge - rightEar, barTop + barH - t, rightEar, t);
      break;
    }
    case 'cbracket': {
      const marginY = Math.min(4 * zoom, sh * 0.2);
      const top = snapStroke(sy + marginY);
      const bottom = snapStroke(sy + sh - marginY);
      const mid = snapStroke(sy + sh / 2);
      const padX = Math.max(1, Math.min(2 * zoom, sw * 0.1));
      const span = Math.max(2, Math.min(4 * zoom, sh * 0.25));
      const shoulder = Math.min(span, Math.max(0, (bottom - top) * 0.25));
      const leftOuter = snapStroke(sx + padX + span * 0.5);
      const leftInner = snapStroke(sx + padX + span);
      const rightOuter = snapStroke(sx + sw - padX - span * 0.5);
      const rightInner = snapStroke(sx + sw - padX - span);

      ctx.globalAlpha = 1;
      ctx.strokeStyle = colors.stroke;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(leftInner, top);
      ctx.quadraticCurveTo(leftOuter, top, leftOuter, top + shoulder);
      ctx.lineTo(leftOuter, mid - shoulder * 0.5);
      ctx.quadraticCurveTo(
        leftOuter,
        mid,
        leftOuter - span * 0.5,
        mid,
      );
      ctx.quadraticCurveTo(
        leftOuter,
        mid,
        leftOuter,
        mid + shoulder * 0.5,
      );
      ctx.lineTo(leftOuter, bottom - shoulder);
      ctx.quadraticCurveTo(leftOuter, bottom, leftInner, bottom);

      ctx.moveTo(rightInner, top);
      ctx.quadraticCurveTo(rightOuter, top, rightOuter, top + shoulder);
      ctx.lineTo(rightOuter, mid - shoulder * 0.5);
      ctx.quadraticCurveTo(
        rightOuter,
        mid,
        rightOuter + span * 0.5,
        mid,
      );
      ctx.quadraticCurveTo(
        rightOuter,
        mid,
        rightOuter,
        mid + shoulder * 0.5,
      );
      ctx.lineTo(rightOuter, bottom - shoulder);
      ctx.quadraticCurveTo(rightOuter, bottom, rightInner, bottom);
      ctx.stroke();
      break;
    }
    case 'pbracket': {
      const marginY = Math.min(4 * zoom, sh * 0.2);
      const top = snapStroke(sy + marginY);
      const bottom = snapStroke(sy + sh - marginY);
      const mid = snapStroke(sy + sh / 2);
      const padX = Math.max(1, Math.min(2 * zoom, sw * 0.1));
      const span = Math.max(2, Math.min(4 * zoom, sh * 0.3));
      const leftOuter = snapStroke(sx + padX);
      const leftInner = snapStroke(sx + padX + span);
      const rightOuter = snapStroke(sx + sw - padX);
      const rightInner = snapStroke(sx + sw - padX - span);

      ctx.globalAlpha = 1;
      ctx.strokeStyle = colors.stroke;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(leftInner, top);
      ctx.quadraticCurveTo(leftOuter - span * 0.35, mid, leftInner, bottom);
      ctx.moveTo(rightInner, top);
      ctx.quadraticCurveTo(
        rightOuter + span * 0.35,
        mid,
        rightInner,
        bottom,
      );
      ctx.stroke();
      break;
    }
    case 'abracket': {
      const marginY = Math.min(4 * zoom, sh * 0.2);
      const top = snapStroke(sy + marginY);
      const bottom = snapStroke(sy + sh - marginY);
      const mid = snapStroke(sy + sh / 2);
      const padX = Math.max(1, Math.min(2 * zoom, sw * 0.1));
      const span = Math.max(2, Math.min(4 * zoom, sw * 0.2));
      const leftCusp = snapStroke(sx + padX);
      const leftInner = snapStroke(sx + padX + span);
      const rightCusp = snapStroke(sx + sw - padX);
      const rightInner = snapStroke(sx + sw - padX - span);

      ctx.globalAlpha = 1;
      ctx.strokeStyle = colors.stroke;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(leftInner, top);
      ctx.lineTo(leftCusp, mid);
      ctx.lineTo(leftInner, bottom);
      ctx.moveTo(rightInner, top);
      ctx.lineTo(rightCusp, mid);
      ctx.lineTo(rightInner, bottom);
      ctx.stroke();
      break;
    }
    case 'quotes': {
      const firstBaselineY =
        sy + Math.round(palette.lineHeightPx * 0.78 * zoom);
      const fontPx = Math.round(palette.fontSizePx * zoom);
      ctx.globalAlpha = 0.6;
      ctx.fillStyle = colors.fg;
      ctx.font = `${fontPx}px ${palette.fontMono}`;
      ctx.textBaseline = 'alphabetic';

      ctx.textAlign = 'left';
      ctx.fillText('"', sx + Math.round(2 * zoom), firstBaselineY);

      if (
        decor.lastLineEndX !== undefined &&
        decor.lastLineBaselineY !== undefined
      ) {
        ctx.textAlign = 'left';
        ctx.fillText(
          '"',
          (decor.lastLineEndX - camera.x) * zoom,
          (decor.lastLineBaselineY - camera.y) * zoom,
        );
      } else {
        ctx.textAlign = 'right';
        ctx.fillText(
          '"',
          sx + sw - Math.round(2 * zoom),
          firstBaselineY,
        );
      }
      ctx.globalAlpha = 1;
      break;
    }
    case 'arrow': {
      const label = decor.label ?? '→';
      const fontPx = Math.round(palette.fontSizePx * zoom);
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = colors.stroke;
      ctx.font = `${fontPx}px ${palette.fontMono}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        label,
        sx + sw - Math.round(2 * zoom),
        sy + Math.min(sh, palette.lineHeightPx * zoom) / 2,
      );
      ctx.globalAlpha = 1;
      break;
    }
    case 'tag-pill': {
      const label = decor.label ?? '';
      const marginY = Math.min(2 * zoom, sh * 0.2);
      const fontPx = Math.round(palette.fontSizePx * zoom);
      const padX = Math.max(3, Math.round(4 * zoom));
      let labelWidth = 0;

      ctx.globalAlpha = 1;
      ctx.font = `${fontPx}px ${palette.fontMono}`;
      if (label.length > 0) {
        labelWidth =
          typeof ctx.measureText === 'function'
            ? ctx.measureText(label).width
            : label.length * fontPx * 0.6;
      }

      const py = snapFill(sy + marginY);
      const ph = Math.max(1, snapFill(sh - marginY * 2));
      const px = snapFill(sx + Math.min(2 * zoom, sw * 0.1));
      const available = Math.max(0, snapFill(sw) - (px - snapFill(sx)));
      const desiredWidth =
        label.length > 0
          ? Math.ceil(labelWidth) + padX * 2
          : Math.max(8, Math.round(8 * zoom));
      const pillW = Math.max(0, Math.min(available, desiredWidth));

      if (pillW > 0) {
        const pillRadius = Math.min(ph / 2, Math.max(radius, 2));
        ctx.fillStyle = colors.fill;
        roundedRectPath(ctx, px, py, pillW, ph, pillRadius);
        ctx.fill();

        ctx.strokeStyle = colors.stroke;
        ctx.lineWidth = 1;
        roundedRectPath(
          ctx,
          snapStroke(px),
          snapStroke(py),
          Math.max(0, pillW - 1),
          Math.max(0, ph - 1),
          pillRadius,
        );
        ctx.stroke();

        if (label.length > 0) {
          ctx.fillStyle = colors.fg;
          ctx.font = `${fontPx}px ${palette.fontMono}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, px + pillW / 2, py + ph / 2);
        }
      }
      break;
    }
    case 'fold-chevron': {
      const cx = Math.round(sx + sw / 2);
      const cy = Math.round(sy + sh / 2);
      const r = Math.max(3, Math.min(5, Math.round(3.5 * zoom)));
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = colors.fg;
      ctx.beginPath();
      if (decor.collapsed === true) {
        ctx.moveTo(Math.round(cx - r * 0.5), Math.round(cy - r));
        ctx.lineTo(Math.round(cx + r * 0.85), Math.round(cy));
        ctx.lineTo(Math.round(cx - r * 0.5), Math.round(cy + r));
      } else {
        ctx.moveTo(Math.round(cx - r), Math.round(cy - r * 0.5));
        ctx.lineTo(Math.round(cx + r), Math.round(cy - r * 0.5));
        ctx.lineTo(Math.round(cx), Math.round(cy + r * 0.85));
      }
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;
      break;
    }
  }
}

export function paintBackgroundCanvas(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  packet: SceneIRPacket,
  palette: ThemePaletteSnapshot,
  customPainters?: ReadonlyMap<string, CustomPainter>,
  reader?: DocReader,
  onPainterError?: PainterErrorCallback,
): void {
  const zoom = normalizeZoom(camera);

  ctx.save();
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;

  try {
    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, camera.viewportWidth, camera.viewportHeight);

    for (const frame of packet.frames) {
      paintFrame(
        ctx,
        camera,
        frame,
        palette,
        zoom,
        customPainters,
        reader,
        onPainterError,
      );
    }

    for (const line of packet.gridLines) {
      const x1 = (line.x1 - camera.x) * zoom;
      const y1 = (line.y1 - camera.y) * zoom;
      const x2 = (line.x2 - camera.x) * zoom;
      const y2 = (line.y2 - camera.y) * zoom;
      if (
        isSegmentOutsideViewport(
          x1,
          y1,
          x2,
          y2,
          camera.viewportWidth,
          camera.viewportHeight,
        )
      ) {
        continue;
      }
      ctx.globalAlpha = 1;
      ctx.strokeStyle = line.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(snapStroke(x1), snapStroke(y1));
      ctx.lineTo(snapStroke(x2), snapStroke(y2));
      ctx.stroke();
    }

    for (const decor of packet.decors) {
      paintDecor(ctx, camera, decor, palette, zoom);
    }
  } finally {
    ctx.restore();
  }
}

function paintOverflowRunColor(
  run: SceneTextRun,
  colors: ResolvedHueColors,
  palette: ThemePaletteSnapshot,
): string {
  if (run.isError) return resolveErrorMessageColor(palette);
  if (run.isPlaceholder || run.isGhost) return palette.fgMuted;
  return colors.fg;
}

export function paintOverflowTextRuns(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  runs: readonly SceneTextRun[],
  palette: ThemePaletteSnapshot,
): void {
  if (runs.length === 0) return;

  const zoom = normalizeZoom(camera);
  const fontSize = Math.max(1, palette.fontSizePx * zoom);
  const lineHeight = Math.max(1, palette.lineHeightPx * zoom);

  ctx.save();
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;

  try {
    for (const run of runs) {
      const sx = (run.rect.x - camera.x) * zoom;
      const sy = (run.rect.y - camera.y) * zoom;
      const sw = run.rect.width * zoom;
      const sh = run.rect.height * zoom;
      if (sw <= 0 || sh <= 0) continue;
      if (
        isOutsideViewport(
          sx,
          sy,
          sw,
          sh,
          camera.viewportWidth,
          camera.viewportHeight,
        )
      ) {
        continue;
      }

      const colors = palette.resolveHue(run.hue);
      const opacity = run.isPlaceholder ? 0.78 : run.isGhost ? 0.62 : 1;
      const family = run.mono ? palette.fontMono : palette.fontSans;
      const font = `${formatCssNumber(fontSize)}px ${family}`;
      const lines = run.text.split(/\r\n|\r|\n/);
      const firstBaseline = sy + Math.round(lineHeight * 0.78);
      const textX =
        run.align === 'left'
          ? sx
          : run.align === 'right'
            ? sx + sw
            : sx + sw / 2;

      ctx.save();
      try {
        ctx.beginPath();
        ctx.rect(sx, sy, sw, sh);
        ctx.clip();
        ctx.globalAlpha = opacity;
        ctx.fillStyle = paintOverflowRunColor(run, colors, palette);
        ctx.font = font;
        ctx.textAlign = run.align;
        ctx.textBaseline = 'alphabetic';

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (line === undefined) continue;
          ctx.fillText(line, textX, firstBaseline + i * lineHeight);
        }
      } finally {
        ctx.restore();
      }
    }
  } finally {
    ctx.restore();
  }
}
