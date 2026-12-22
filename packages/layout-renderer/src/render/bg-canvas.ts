import { ScalarSubKind } from '@typetree/core';
import type { DocReader } from '@typetree/core';
import {
  computeFontBaselineOffset,
  resolveContextDpr,
  snapFillPx,
  snapGutterFrameEdges,
  snapRectEdges,
  snapStrokePx,
  strokeWidthForCssPx,
} from './pixel-snap.js';
import {
  COMMENT_BAR_MARGIN_LEFT,
  COMMENT_BAR_WIDTH,
  COMMENT_DOG_EAR_SIZE,
  CELL_PAD_X,
  COLLAPSED_PREVIEW_GAP,
  DECOR_ARROW_RIGHT,
  DECOR_FOLD_GUTTER,
  formatCommentPrefix,
  formatCommentSuffix,
} from '../layout/measure.js';
import { resolveCommentPalette } from '../theme/palette.js';
import { DEFAULT_GRID_LINE_COLOR } from '../layout/scene-compiler.js';
import type {
  ColResizeGuide,
  CustomPainter,
  FrameCamera,
  Rect,
  ResolvedHueColors,
  SceneDecor,
  SceneFrameRect,
  SceneGridLine,
  SceneIRPacket,
  SceneRenderLayer,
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

function normalizeZoom(camera: FrameCamera): number {
  return camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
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

function fillSharpOrRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  if (w <= 0 || h <= 0) return;
  if (radius <= 0) {
    ctx.fillRect(x, y, w, h);
    return;
  }
  roundedRectPath(ctx, x, y, w, h, radius);
  ctx.fill();
}

function strokeSharpOrRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  if (w <= 0 || h <= 0) return;
  if (radius <= 0) {
    if (typeof ctx.strokeRect === 'function') {
      ctx.strokeRect(x, y, w, h);
    } else if (typeof ctx.rect === 'function') {
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      ctx.stroke();
    }
    return;
  }
  roundedRectPath(ctx, x, y, w, h, radius);
  ctx.stroke();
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
  strokeW: number,
): void {
  if (width <= 0 || height <= 0) return;
  const ix = x + strokeW / 2;
  const iy = y + strokeW / 2;
  const iw = Math.max(0, width - strokeW);
  const ih = Math.max(0, height - strokeW);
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
    fillSharpOrRoundedRect(ctx, x, y, width, height, radius);

    ctx.strokeStyle = resolveDiagnosticStroke(palette, 'error');
    ctx.lineWidth = strokeW;
    strokeSharpOrRoundedRect(ctx, ix, iy, iw, ih, radius);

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
  safeDpr: number,
  strokeW: number,
  strokeDevPx: number,
  halfStroke: number,
  hoveredFoldNodeId: number | null | undefined,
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
  const hasDiagnostic = frame.diagnosticSeverity !== undefined;
  const { x: fx, y: fy, width: fw, height: fh } = snapGutterFrameEdges(
    frame.rect,
    camera,
    zoom,
    safeDpr,
    strokeW,
    frame.gutterTop,
    frame.gutterLeft,
  );
  const ix = fx + halfStroke;
  const iy = fy + halfStroke;
  const iw = Math.max(0, fw - strokeW);
  const ih = Math.max(0, fh - strokeW);

  ctx.globalAlpha = 1;

  if (frame.isCollapsedChip === true) {
    const hovered =
      frame.isHovered === true ||
      (hoveredFoldNodeId !== null &&
        hoveredFoldNodeId !== undefined &&
        frame.nodeId === hoveredFoldNodeId);
    ctx.fillStyle = hovered ? colors.fill : colors.bg;
    fillSharpOrRoundedRect(ctx, fx, fy, fw, fh, radius);
    if (!hasDiagnostic) {
      ctx.strokeStyle = colors.stroke;
      ctx.lineWidth = strokeW;
      strokeSharpOrRoundedRect(ctx, ix, iy, iw, ih, radius);
    }
    const foldZoneW = snapFillPx(DECOR_FOLD_GUTTER * zoom, safeDpr);
    if (fw > foldZoneW + 4) {
      const divX = snapStrokePx(fx + foldZoneW, strokeDevPx, safeDpr);
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = strokeW;
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.moveTo(divX, snapFillPx(fy + strokeW, safeDpr));
      ctx.lineTo(divX, snapFillPx(fy + fh - strokeW, safeDpr));
      ctx.stroke();
    }
  }

  if (frame.isCollapsedChip !== true) {
    if (frame.isGhost === true) {
      if (fw > 0 && fh > 0) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = palette.bgSunken;
        ctx.fillRect(fx, fy, fw, fh);
      }
    } else {
      switch (frame.surface) {
        case 'none':
          break;
        case 'inline':
          ctx.fillStyle = colors.bg;
          fillSharpOrRoundedRect(ctx, fx, fy, fw, fh, radius);
          break;
        case 'fill':
          ctx.fillStyle = colors.bg;
          fillSharpOrRoundedRect(ctx, fx, fy, fw, fh, radius);
          break;
        case 'bg':
          if (!frame.isHeader && !frame.isFooter) {
            ctx.fillStyle = palette.bg;
            fillSharpOrRoundedRect(ctx, fx, fy, fw, fh, radius);
          }
          break;
        case 'code':
          ctx.fillStyle = palette.bgSunken;
          fillSharpOrRoundedRect(ctx, fx, fy, fw, fh, radius);
          if (!hasDiagnostic) {
            ctx.strokeStyle = palette.border;
            ctx.lineWidth = strokeW;
            strokeSharpOrRoundedRect(ctx, ix, iy, iw, ih, radius);
          }
          break;
        case 'badge':
          ctx.fillStyle = colors.fill;
          fillSharpOrRoundedRect(ctx, fx, fy, fw, fh, radius);
          if (!hasDiagnostic) {
            ctx.strokeStyle = colors.stroke;
            ctx.lineWidth = strokeW;
            strokeSharpOrRoundedRect(ctx, ix, iy, iw, ih, radius);
          }
          break;
        case 'placeholder': {
          const pw = Math.max(fw, Math.round(16 * zoom));
          const ph = Math.max(fh, Math.round(14 * zoom));

          ctx.globalAlpha = 0.5;
          ctx.fillStyle = colors.bg;
          fillSharpOrRoundedRect(ctx, fx, fy, pw, ph, radius);

          if (!hasDiagnostic) {
            ctx.globalAlpha = 0.45;
            ctx.strokeStyle = colors.stroke;
            ctx.lineWidth = strokeW;
            ctx.setLineDash([3, 2]);
            strokeSharpOrRoundedRect(
              ctx,
              ix,
              iy,
              Math.max(0, pw - strokeW),
              Math.max(0, ph - strokeW),
              radius,
            );
            ctx.setLineDash([]);
          }
          ctx.globalAlpha = 1;
          break;
        }
        case 'error': {
          const severity =
            frame.diagnosticSeverity === 'warning' ? 'warning' : 'error';
          ctx.fillStyle = resolveDiagnosticFill(palette, severity);
          fillSharpOrRoundedRect(ctx, fx, fy, fw, fh, radius);
          break;
        }
        case 'comment': {
          const cPal = resolveCommentPalette(palette);
          ctx.globalAlpha = 1;
          ctx.fillStyle =
            frame.isHovered === true ? cPal.bgHover : cPal.bg;
          ctx.fillRect(fx, fy, fw, fh);
          break;
        }
      }

      if (frame.booleanPill === true) {
        const firstLineH = Math.min(sh, palette.lineHeightPx * zoom);
        const size = Math.max(7, Math.min(10, Math.round(8 * zoom)));
        const bx = snapFillPx(sx + 4 * zoom, safeDpr);
        const by = snapFillPx(sy + firstLineH / 2 - size / 2, safeDpr);
        const pillBoxRadius = Math.min(2, radius);
        const isTrue =
          reader !== undefined &&
          typeof reader.exists === 'function' &&
          typeof reader.subKind === 'function' &&
          reader.exists(frame.nodeId) &&
          reader.subKind(frame.nodeId) === ScalarSubKind.BoolTrue;

        ctx.globalAlpha = 1;
        if (isTrue) {
          ctx.fillStyle = colors.fg;
          fillSharpOrRoundedRect(ctx, bx, by, size, size, pillBoxRadius);
          ctx.save();
          try {
            ctx.strokeStyle = palette.bg;
            ctx.lineWidth = strokeW;
            ctx.lineCap = 'square';
            ctx.lineJoin = 'miter';
            ctx.beginPath();
            ctx.moveTo(
              snapFillPx(bx + size * 0.22, safeDpr),
              snapFillPx(by + size * 0.54, safeDpr),
            );
            ctx.lineTo(
              snapFillPx(bx + size * 0.43, safeDpr),
              snapFillPx(by + size * 0.74, safeDpr),
            );
            ctx.lineTo(
              snapFillPx(bx + size * 0.78, safeDpr),
              snapFillPx(by + size * 0.28, safeDpr),
            );
            ctx.stroke();
          } finally {
            ctx.restore();
          }
        } else {
          ctx.fillStyle = palette.bg;
          fillSharpOrRoundedRect(ctx, bx, by, size, size, pillBoxRadius);
          ctx.strokeStyle = colors.stroke;
          ctx.lineWidth = strokeW;
          strokeSharpOrRoundedRect(
            ctx,
            bx + halfStroke,
            by + halfStroke,
            Math.max(0, size - strokeW),
            Math.max(0, size - strokeW),
            pillBoxRadius,
          );
        }
      } else if (
        frame.surface === 'fill' &&
        frame.hue === 'blue' &&
        frame.hasWidget !== true &&
        !hasDiagnostic
      ) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = colors.stroke;
        ctx.lineWidth = strokeW;
        strokeSharpOrRoundedRect(ctx, ix, iy, iw, ih, radius);
      }
    }
  }

  if (frame.isHeader && fw > 0 && fh > 0) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.bgElevated;
    ctx.fillRect(fx, fy, fw, fh);
    ctx.fillStyle = palette.borderStrong;
    ctx.fillRect(
      fx,
      snapFillPx(fy + fh - strokeW, safeDpr),
      fw,
      strokeW,
    );
  }

  if (frame.isFooter && fw > 0 && fh > 0) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.bgElevated;
    ctx.fillRect(fx, fy, fw, fh);
    ctx.fillStyle = palette.borderStrong;
    ctx.fillRect(fx, fy, fw, strokeW);
  }

  if (frame.badgeText !== undefined && frame.badgeText.length > 0) {
    const badgeColors = palette.resolveHue('amber');
    const badgeFontPx = Math.max(
      8,
      Math.round(Math.max(9, palette.fontSizePx - 2) * zoom),
    );
    const badgeFont = '600 ' + badgeFontPx + 'px ' + palette.fontMono;
    let labelW = frame.badgeText.length * badgeFontPx * 0.6;
    ctx.save();
    try {
      ctx.font = badgeFont;
      if (typeof ctx.measureText === 'function') {
        const measured = ctx.measureText(frame.badgeText).width;
        if (Number.isFinite(measured)) labelW = measured;
      }
      const pillH = Math.max(10, Math.round(14 * zoom));
      const pillPadX = Math.max(3, Math.round(4 * zoom));
      const rightReserve =
        (frame.showArrow ? DECOR_ARROW_RIGHT + 4 : CELL_PAD_X) * zoom;
      const maxPillW = Math.max(0, fw - rightReserve - 4 * zoom);
      const pillW = Math.min(maxPillW, Math.ceil(labelW) + pillPadX * 2);
      if (pillW >= 8) {
        const anchorY =
          frame.badgeAnchorY !== undefined
            ? (frame.badgeAnchorY - camera.y) * zoom
            : sy;
        const firstLineH = Math.min(sh, palette.lineHeightPx * zoom);
        const px = snapFillPx(sx + sw - rightReserve - pillW, safeDpr);
        const py = snapFillPx(anchorY + (firstLineH - pillH) / 2, safeDpr);
        const pillRadius = Math.min(pillH / 2, radius);
        ctx.globalAlpha = 1;
        ctx.fillStyle = badgeColors.fill;
        fillSharpOrRoundedRect(ctx, px, py, pillW, pillH, pillRadius);
        ctx.strokeStyle = badgeColors.stroke;
        ctx.lineWidth = strokeW;
        strokeSharpOrRoundedRect(
          ctx,
          px + halfStroke,
          py + halfStroke,
          Math.max(0, pillW - strokeW),
          Math.max(0, pillH - strokeW),
          pillRadius,
        );
        ctx.fillStyle = badgeColors.fg;
        ctx.font = badgeFont;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        const baseline = snapFillPx(
          py + computeFontBaselineOffset(ctx, badgeFont, badgeFontPx, pillH),
          safeDpr,
        );
        ctx.fillText(
          frame.badgeText,
          snapFillPx(px + pillW / 2, safeDpr),
          baseline,
        );
      }
    } finally {
      ctx.restore();
    }
  }

  if (frame.customPainterId !== undefined && customPainters !== undefined) {
    const painter = customPainters.get(frame.customPainterId);
    if (painter !== undefined && reader !== undefined) {
      if (isPainterCircuitBroken(painter)) {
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
          strokeW,
        );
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
            strokeW,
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
  safeDpr: number,
  strokeW: number,
  strokeDevPx: number,
  halfStroke: number,
  hoveredFoldNodeId: number | null | undefined,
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
      const barW = Math.max(2, Math.round(2 * zoom));
      const x0 = snapFillPx(sx + marginX, safeDpr);
      const x1 = snapFillPx(sx + marginX + barW, safeDpr);
      const y0 = snapFillPx(sy + marginY, safeDpr);
      const y1 = snapFillPx(sy + sh - marginY, safeDpr);
      const w = Math.max(0, x1 - x0);
      const h = Math.max(0, y1 - y0);
      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.stroke;
      if (w > 0 && h > 0) {
        ctx.fillRect(x0, y0, w, h);
      }
      break;
    }
    case 'sbracket': {
      const t = strokeW;
      const ear = Math.max(3, Math.min(6, Math.round(4 * zoom)));
      const marginY = Math.min(4 * zoom, sh * 0.2);
      const padX = Math.max(1, Math.round(2 * zoom));
      const y0 = snapFillPx(sy + marginY, safeDpr);
      const y3 = Math.max(y0, snapFillPx(sy + sh - marginY, safeDpr));
      const y1 = Math.min(y3, snapFillPx(y0 + t, safeDpr));
      const y2 = Math.max(y1, snapFillPx(y3 - t, safeDpr));

      const minX = snapFillPx(sx, safeDpr);
      const maxX = snapFillPx(sx + sw, safeDpr);

      const xL0 = snapFillPx(sx + padX, safeDpr);
      const xL1 = Math.max(xL0, Math.min(maxX, snapFillPx(xL0 + t, safeDpr)));
      const xL2 = Math.max(
        xL1,
        Math.min(maxX, snapFillPx(sx + padX + ear, safeDpr)),
      );

      const xR2 = snapFillPx(sx + sw - padX, safeDpr);
      const xR1 = Math.min(xR2, Math.max(minX, snapFillPx(xR2 - t, safeDpr)));
      const xR0 = Math.min(
        xR1,
        Math.max(minX, snapFillPx(sx + sw - padX - ear, safeDpr)),
      );

      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.stroke;
      // Left '[' — 3 strictly disjoint fillRects
      if (xL1 > xL0 && y3 > y0) ctx.fillRect(xL0, y0, xL1 - xL0, y3 - y0);
      if (xL2 > xL1 && y1 > y0) ctx.fillRect(xL1, y0, xL2 - xL1, y1 - y0);
      if (xL2 > xL1 && y3 > y2) ctx.fillRect(xL1, y2, xL2 - xL1, y3 - y2);

      // Right ']' — 3 strictly disjoint fillRects
      if (xR2 > xR1 && y3 > y0) ctx.fillRect(xR1, y0, xR2 - xR1, y3 - y0);
      if (xR1 > xR0 && y1 > y0) ctx.fillRect(xR0, y0, xR1 - xR0, y1 - y0);
      if (xR1 > xR0 && y3 > y2) ctx.fillRect(xR0, y2, xR1 - xR0, y3 - y2);
      break;
    }
    case 'cbracket': {
      const marginY = Math.min(4 * zoom, sh * 0.2);
      const top = snapStrokePx(sy + marginY, strokeDevPx, safeDpr);
      const bottom = snapStrokePx(sy + sh - marginY, strokeDevPx, safeDpr);
      const mid = snapStrokePx(sy + sh / 2, strokeDevPx, safeDpr);
      const padX = Math.max(1, Math.min(2 * zoom, sw * 0.1));
      const span = Math.max(2, Math.min(4 * zoom, sh * 0.25));
      const tipGap = Math.max(1, strokeW);
      const halfTip = tipGap / 2;
      const shoulder = Math.min(
        span,
        Math.max(0, (bottom - top - tipGap) * 0.25),
      );
      const midTop = mid - halfTip;
      const midBot = mid + halfTip;
      const leftOuter = snapStrokePx(
        sx + padX + span * 0.5,
        strokeDevPx,
        safeDpr,
      );
      const leftInner = snapStrokePx(sx + padX + span, strokeDevPx, safeDpr);
      const rightOuter = snapStrokePx(
        sx + sw - padX - span * 0.5,
        strokeDevPx,
        safeDpr,
      );
      const rightInner = snapStrokePx(
        sx + sw - padX - span,
        strokeDevPx,
        safeDpr,
      );

      ctx.save();
      try {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = colors.stroke;
        ctx.lineWidth = strokeW;
        ctx.lineCap = 'square';
        ctx.lineJoin = 'miter';
        ctx.miterLimit = 2;
        ctx.beginPath();
        ctx.moveTo(leftInner, top);
        ctx.quadraticCurveTo(leftOuter, top, leftOuter, top + shoulder);
        ctx.lineTo(
          leftOuter,
          Math.max(top + shoulder, midTop - shoulder * 0.5),
        );
        ctx.quadraticCurveTo(
          leftOuter,
          midTop,
          leftOuter - span * 0.5,
          midTop,
        );
        ctx.lineTo(leftOuter - span * 0.5, midBot);
        ctx.quadraticCurveTo(
          leftOuter,
          midBot,
          leftOuter,
          Math.min(bottom - shoulder, midBot + shoulder * 0.5),
        );
        ctx.lineTo(leftOuter, bottom - shoulder);
        ctx.quadraticCurveTo(leftOuter, bottom, leftInner, bottom);

        ctx.moveTo(rightInner, top);
        ctx.quadraticCurveTo(rightOuter, top, rightOuter, top + shoulder);
        ctx.lineTo(
          rightOuter,
          Math.max(top + shoulder, midTop - shoulder * 0.5),
        );
        ctx.quadraticCurveTo(
          rightOuter,
          midTop,
          rightOuter + span * 0.5,
          midTop,
        );
        ctx.lineTo(rightOuter + span * 0.5, midBot);
        ctx.quadraticCurveTo(
          rightOuter,
          midBot,
          rightOuter,
          Math.min(bottom - shoulder, midBot + shoulder * 0.5),
        );
        ctx.lineTo(rightOuter, bottom - shoulder);
        ctx.quadraticCurveTo(rightOuter, bottom, rightInner, bottom);
        ctx.stroke();
      } finally {
        ctx.restore();
      }
      break;
    }
    case 'pbracket': {
      const marginY = Math.min(4 * zoom, sh * 0.2);
      const top = snapStrokePx(sy + marginY, strokeDevPx, safeDpr);
      const bottom = snapStrokePx(sy + sh - marginY, strokeDevPx, safeDpr);
      const mid = snapStrokePx(sy + sh / 2, strokeDevPx, safeDpr);
      const padX = Math.max(1, Math.min(2 * zoom, sw * 0.1));
      const span = Math.max(2, Math.min(4 * zoom, sh * 0.3));
      const leftOuter = snapStrokePx(sx + padX, strokeDevPx, safeDpr);
      const leftInner = snapStrokePx(
        sx + padX + span,
        strokeDevPx,
        safeDpr,
      );
      const rightOuter = snapStrokePx(
        sx + sw - padX,
        strokeDevPx,
        safeDpr,
      );
      const rightInner = snapStrokePx(
        sx + sw - padX - span,
        strokeDevPx,
        safeDpr,
      );

      ctx.globalAlpha = 1;
      ctx.strokeStyle = colors.stroke;
      ctx.lineWidth = strokeW;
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
      const top = snapStrokePx(sy + marginY, strokeDevPx, safeDpr);
      const bottom = snapStrokePx(sy + sh - marginY, strokeDevPx, safeDpr);
      const mid = snapStrokePx(sy + sh / 2, strokeDevPx, safeDpr);
      const padX = Math.max(1, Math.min(2 * zoom, sw * 0.1));
      const span = Math.max(2, Math.min(4 * zoom, sw * 0.2));
      const leftCusp = snapStrokePx(sx + padX, strokeDevPx, safeDpr);
      const leftInner = snapStrokePx(
        sx + padX + span,
        strokeDevPx,
        safeDpr,
      );
      const rightCusp = snapStrokePx(
        sx + sw - padX,
        strokeDevPx,
        safeDpr,
      );
      const rightInner = snapStrokePx(
        sx + sw - padX - span,
        strokeDevPx,
        safeDpr,
      );

      ctx.save();
      try {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = colors.stroke;
        ctx.lineWidth = strokeW;
        ctx.lineJoin = 'bevel';
        ctx.miterLimit = 2;
        ctx.lineCap = 'square';
        ctx.beginPath();
        ctx.moveTo(leftInner, top);
        ctx.lineTo(leftCusp, mid);
        ctx.lineTo(leftInner, bottom);
        ctx.moveTo(rightInner, top);
        ctx.lineTo(rightCusp, mid);
        ctx.lineTo(rightInner, bottom);
        ctx.stroke();
      } finally {
        ctx.restore();
      }
      break;
    }
    case 'quotes': {
      const mOut = 3;
      const gQuote = Math.max(2, Math.round(palette.fontSizePx * 0.17));
      const fontPx = Math.max(8, Math.round(palette.fontSizePx * zoom));
      const lineH = Math.max(10, Math.round(palette.lineHeightPx * zoom));
      const font = fontPx + 'px ' + palette.fontMono;
      const baselineOffset = computeFontBaselineOffset(
        ctx,
        font,
        fontPx,
        lineH,
      );
      const worldLineH = palette.lineHeightPx > 0 ? palette.lineHeightPx : 18;
      const worldFontPx = palette.fontSizePx > 0 ? palette.fontSizePx : 12;
      const worldAnalyticBaseline =
        (worldLineH - worldFontPx) / 2 + worldFontPx * 0.8;
      const firstBaselineY = snapFillPx(sy + baselineOffset, safeDpr);

      ctx.globalAlpha = 0.6;
      ctx.fillStyle = colors.fg;
      ctx.font = font;
      ctx.textBaseline = 'alphabetic';

      ctx.textAlign = 'left';
      ctx.fillText(
        '"',
        snapFillPx(sx + mOut * zoom, safeDpr),
        firstBaselineY,
      );

      if (decor.hideClosingQuote !== true) {
        if (
          decor.lastLineEndX !== undefined &&
          decor.lastLineBaselineY !== undefined
        ) {
          const rawOffsetY =
            decor.lastLineBaselineY - decor.rect.y - worldAnalyticBaseline;
          const closingBaselineY =
            Math.abs(rawOffsetY) <= 1e-6
              ? firstBaselineY
              : snapFillPx(sy + rawOffsetY * zoom + baselineOffset, safeDpr);
          ctx.textAlign = 'left';
          ctx.fillText(
            '"',
            snapFillPx(
              (decor.lastLineEndX + gQuote - camera.x) * zoom,
              safeDpr,
            ),
            closingBaselineY,
          );
        } else {
          ctx.textAlign = 'right';
          ctx.fillText(
            '"',
            snapFillPx(sx + sw - mOut * zoom, safeDpr),
            firstBaselineY,
          );
        }
      }
      ctx.globalAlpha = 1;
      break;
    }
    case 'arrow': {
      const label = decor.label ?? '→';
      const fontPx = Math.max(8, Math.round(palette.fontSizePx * zoom));
      const lineH = Math.max(
        10,
        Math.round(Math.min(sh, palette.lineHeightPx * zoom)),
      );
      const font = fontPx + 'px ' + palette.fontMono;
      const baselineY = snapFillPx(
        sy + computeFontBaselineOffset(ctx, font, fontPx, lineH),
        safeDpr,
      );
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = colors.stroke;
      ctx.font = font;
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'right';
      ctx.fillText(
        label,
        snapFillPx(sx + sw - 2 * zoom, safeDpr),
        baselineY,
      );
      ctx.globalAlpha = 1;
      break;
    }
    case 'tag-pill': {
      const label = decor.label ?? '';
      const marginY = Math.min(2 * zoom, sh * 0.2);
      const fontPx = Math.max(8, Math.round(palette.fontSizePx * zoom));
      const font = fontPx + 'px ' + palette.fontMono;
      const padX = Math.max(3, Math.round(4 * zoom));
      let labelWidth = 0;

      ctx.globalAlpha = 1;
      ctx.font = font;
      if (label.length > 0) {
        labelWidth =
          typeof ctx.measureText === 'function'
            ? ctx.measureText(label).width
            : label.length * fontPx * 0.6;
      }

      const x0 = snapFillPx(sx + Math.min(2 * zoom, sw * 0.1), safeDpr);
      const x1 = snapFillPx(sx + sw, safeDpr);
      const py = snapFillPx(sy + marginY, safeDpr);
      const py1 = snapFillPx(sy + sh - marginY, safeDpr);
      const ph = Math.max(1, py1 - py);
      const available = Math.max(0, x1 - x0);
      const desiredWidth =
        label.length > 0
          ? Math.ceil(labelWidth) + padX * 2
          : Math.max(8, Math.round(8 * zoom));
      const pillW = Math.max(0, Math.min(available, desiredWidth));

      if (pillW > 0) {
        const pillRadius = Math.min(ph / 2, radius);
        ctx.fillStyle = colors.fill;
        fillSharpOrRoundedRect(ctx, x0, py, pillW, ph, pillRadius);

        ctx.strokeStyle = colors.stroke;
        ctx.lineWidth = strokeW;
        strokeSharpOrRoundedRect(
          ctx,
          x0 + halfStroke,
          py + halfStroke,
          Math.max(0, pillW - strokeW),
          Math.max(0, ph - strokeW),
          pillRadius,
        );

        if (label.length > 0) {
          const baseline = snapFillPx(
            py + computeFontBaselineOffset(ctx, font, fontPx, ph),
            safeDpr,
          );
          ctx.fillStyle = colors.fg;
          ctx.font = font;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'alphabetic';
          ctx.fillText(
            label,
            snapFillPx(x0 + pillW / 2, safeDpr),
            baseline,
          );
        }
      }
      break;
    }
    case 'fold-chevron': {
      const cx = snapFillPx(sx + sw / 2, safeDpr);
      const cy = snapFillPx(sy + sh / 2, safeDpr);
      const arm = Math.max(
        2.5,
        Math.min(4.5, Math.round(3 * zoom * safeDpr) / safeDpr),
      );
      const half = Math.max(
        1.5,
        Math.round(arm * 0.65 * safeDpr) / safeDpr,
      );
      const hovered =
        decor.isHovered === true ||
        (hoveredFoldNodeId !== null &&
          hoveredFoldNodeId !== undefined &&
          decor.nodeId === hoveredFoldNodeId);
      ctx.save();
      try {
        ctx.strokeStyle = hovered ? palette.fgBright : colors.fg;
        ctx.lineWidth = strokeW;
        ctx.lineCap = 'square';
        ctx.lineJoin = 'miter';
        ctx.globalAlpha = hovered ? 1 : 0.85;
        ctx.beginPath();
        if (decor.collapsed === true) {
          ctx.moveTo(snapFillPx(cx - half, safeDpr), snapFillPx(cy - arm, safeDpr));
          ctx.lineTo(snapFillPx(cx + half, safeDpr), cy);
          ctx.lineTo(snapFillPx(cx - half, safeDpr), snapFillPx(cy + arm, safeDpr));
        } else {
          ctx.moveTo(snapFillPx(cx - arm, safeDpr), snapFillPx(cy - half, safeDpr));
          ctx.lineTo(cx, snapFillPx(cy + half, safeDpr));
          ctx.lineTo(snapFillPx(cx + arm, safeDpr), snapFillPx(cy - half, safeDpr));
        }
        ctx.stroke();
      } finally {
        ctx.restore();
      }
      break;
    }
    case 'comment-bar': {
      const cPal = resolveCommentPalette(palette);
      const target: Rect =
        decor.rect.width > COMMENT_BAR_WIDTH + 2
          ? {
              x: decor.rect.x + COMMENT_BAR_MARGIN_LEFT,
              y: decor.rect.y + 1,
              width: COMMENT_BAR_WIDTH,
              height: Math.max(1, decor.rect.height - 2),
            }
          : decor.rect;
      const snapped = snapRectEdges(
        (target.x - camera.x) * zoom,
        (target.y - camera.y) * zoom,
        target.width * zoom,
        target.height * zoom,
        safeDpr,
      );
      if (snapped.width > 0 && snapped.height > 0) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = cPal.bar;
        ctx.fillRect(snapped.x, snapped.y, snapped.width, snapped.height);
      }
      break;
    }
    case 'comment-dog-ear': {
      const cPal = resolveCommentPalette(palette);
      const inset = decor.hasDiagnostic === true ? 1 : 0;
      const rx = snapFillPx(
        (decor.rect.x + decor.rect.width - inset - camera.x) * zoom,
        safeDpr,
      );
      const ry = snapFillPx(
        (decor.rect.y + inset - camera.y) * zoom,
        safeDpr,
      );
      const sz = Math.max(3, Math.round(COMMENT_DOG_EAR_SIZE * zoom));
      ctx.globalAlpha = 1;
      ctx.fillStyle = cPal.marker;
      ctx.beginPath();
      ctx.moveTo(rx - sz, ry);
      ctx.lineTo(rx, ry);
      ctx.lineTo(rx, ry + sz);
      ctx.closePath();
      ctx.fill();
      break;
    }
  }
}

function isStickyLayer(layer: SceneRenderLayer | undefined): boolean {
  return layer !== undefined && layer !== 'body';
}

function hasAnyStickyPrimitives(packet: SceneIRPacket): boolean {
  return (
    packet.frames.some((frame) => isStickyLayer(frame.layer)) ||
    packet.decors.some((decor) => isStickyLayer(decor.layer)) ||
    packet.gridLines.some((line) => isStickyLayer(line.layer)) ||
    packet.textRuns.some((run) => isStickyLayer(run.layer))
  );
}

function matchesLayerFilter(
  layer: SceneRenderLayer | undefined,
  filter: ((layer: SceneRenderLayer) => boolean) | undefined,
): boolean {
  if (filter === undefined) return true;
  return filter(layer ?? 'body');
}

function paintDiagnosticBordersPass(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  frames: readonly SceneFrameRect[],
  palette: ThemePaletteSnapshot,
  zoom: number,
  safeDpr: number,
  strokeW: number,
  halfStroke: number,
  layerFilter?: (layer: SceneRenderLayer) => boolean,
): void {
  const warnings: SceneFrameRect[] = [];
  const errors: SceneFrameRect[] = [];
  for (const frame of frames) {
    if (!matchesLayerFilter(frame.layer, layerFilter)) continue;
    if (frame.diagnosticSeverity === 'error') {
      errors.push(frame);
    } else if (frame.diagnosticSeverity === 'warning') {
      warnings.push(frame);
    } else if (frame.surface === 'error') {
      errors.push(frame);
    }
  }
  if (warnings.length === 0 && errors.length === 0) return;

  const radius = Math.max(0, palette.radius);
  const paintBatch = (
    batch: readonly SceneFrameRect[],
    severity: 'error' | 'warning',
  ): void => {
    if (batch.length === 0) return;
    ctx.globalAlpha = 1;
    ctx.strokeStyle = resolveDiagnosticStroke(palette, severity);
    ctx.lineWidth = strokeW;
    for (const frame of batch) {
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
        continue;
      }
      const { x: fx, y: fy, width: fw, height: fh } = snapGutterFrameEdges(
        frame.rect,
        camera,
        zoom,
        safeDpr,
        strokeW,
        frame.gutterTop,
        frame.gutterLeft,
      );
      if (fw <= 0 || fh <= 0) continue;
      strokeSharpOrRoundedRect(
        ctx,
        fx + halfStroke,
        fy + halfStroke,
        Math.max(0, fw - strokeW),
        Math.max(0, fh - strokeW),
        radius,
      );
    }
  };

  paintBatch(warnings, 'warning');
  paintBatch(errors, 'error');
}

function computeTopOverlayBleed(
  snappedY: number,
  topOverlayScreenY: number | null | undefined,
  strokeW: number,
): number {
  if (
    topOverlayScreenY === null ||
    topOverlayScreenY === undefined ||
    !(snappedY > 0)
  ) {
    return 0;
  }
  if (Math.abs(snappedY - topOverlayScreenY) > strokeW + 1e-4) {
    return 0;
  }
  return Math.min(snappedY, strokeW * 2);
}

function paintGridLinePass(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  lines: readonly SceneGridLine[],
  palette: ThemePaletteSnapshot,
  zoom: number,
  safeDpr: number,
  strokeW: number,
  strokeDevPx: number,
  halfStroke: number,
  topOverlayScreenY?: number | null,
): void {
  const gridGroups = new Map<
    string,
    Array<{
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    }>
  >();
  for (const line of lines) {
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
    const resolvedColor =
      !line.color ||
      line.color === DEFAULT_GRID_LINE_COLOR ||
      line.color === 'rgba(128, 128, 128, 0.22)'
        ? palette.border
        : line.color;
    let group = gridGroups.get(resolvedColor);
    if (group === undefined) {
      group = [];
      gridGroups.set(resolvedColor, group);
    }
    group.push({ x1, y1, x2, y2 });
  }
  for (const [color, segments] of gridGroups) {
    ctx.globalAlpha = 1;
    ctx.lineWidth = strokeW;
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (const seg of segments) {
      if (Math.abs(seg.x1 - seg.x2) <= 1e-6) {
        const gx = snapFillPx(seg.x1, safeDpr) + halfStroke;
        const sy1 = snapFillPx(seg.y1, safeDpr);
        const bleed = computeTopOverlayBleed(sy1, topOverlayScreenY, strokeW);
        ctx.moveTo(gx, sy1 - bleed);
        ctx.lineTo(gx, snapFillPx(seg.y2, safeDpr));
      } else if (Math.abs(seg.y1 - seg.y2) <= 1e-6) {
        const gy = snapFillPx(seg.y1, safeDpr) + halfStroke;
        ctx.moveTo(snapFillPx(seg.x1, safeDpr), gy);
        ctx.lineTo(snapFillPx(seg.x2, safeDpr), gy);
      } else {
        ctx.moveTo(
          snapStrokePx(seg.x1, strokeDevPx, safeDpr),
          snapStrokePx(seg.y1, strokeDevPx, safeDpr),
        );
        ctx.lineTo(
          snapStrokePx(seg.x2, strokeDevPx, safeDpr),
          snapStrokePx(seg.y2, strokeDevPx, safeDpr),
        );
      }
    }
    ctx.stroke();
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
  dpr?: number,
  hoveredFoldNodeId?: number | null,
  layerFilter?: (layer: SceneRenderLayer) => boolean,
): void {
  const zoom = normalizeZoom(camera);
  const safeDpr = resolveContextDpr(ctx, dpr);
  const { lineWidth: strokeW, devPx: strokeDevPx } = strokeWidthForCssPx(
    1,
    safeDpr,
  );
  const halfStroke = strokeW / 2;
  const effectiveFilter =
    layerFilter ??
    (packet.sticky?.hasActiveSticky === true
      ? (layer: SceneRenderLayer): boolean => layer === 'body'
      : undefined);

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
      if (!matchesLayerFilter(frame.layer, effectiveFilter)) continue;
      paintFrame(
        ctx,
        camera,
        frame,
        palette,
        zoom,
        customPainters,
        reader,
        onPainterError,
        safeDpr,
        strokeW,
        strokeDevPx,
        halfStroke,
        hoveredFoldNodeId,
      );
    }

    paintGridLinePass(
      ctx,
      camera,
      packet.gridLines.filter((line) =>
        matchesLayerFilter(line.layer, effectiveFilter),
      ),
      palette,
      zoom,
      safeDpr,
      strokeW,
      strokeDevPx,
      halfStroke,
    );

    for (const decor of packet.decors) {
      if (!matchesLayerFilter(decor.layer, effectiveFilter)) continue;
      paintDecor(
        ctx,
        camera,
        decor,
        palette,
        zoom,
        safeDpr,
        strokeW,
        strokeDevPx,
        halfStroke,
        hoveredFoldNodeId,
      );
    }

    paintDiagnosticBordersPass(
      ctx,
      camera,
      packet.frames,
      palette,
      zoom,
      safeDpr,
      strokeW,
      halfStroke,
      effectiveFilter,
    );
  } finally {
    ctx.restore();
  }
}

function fillStickyWorldRect(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  zoom: number,
  safeDpr: number,
  color: string,
  topOverlayScreenY?: number | null,
  strokeW = 0,
): void {
  const snapped = snapRectEdges(
    (rect.x - camera.x) * zoom,
    (rect.y - camera.y) * zoom,
    rect.width * zoom,
    rect.height * zoom,
    safeDpr,
  );
  if (snapped.width <= 0 || snapped.height <= 0) return;
  const topBleed =
    strokeW > 0
      ? computeTopOverlayBleed(snapped.y, topOverlayScreenY, strokeW)
      : 0;
  ctx.globalAlpha = 1;
  ctx.fillStyle = color;
  ctx.fillRect(
    snapped.x,
    snapped.y - topBleed,
    snapped.width,
    snapped.height + topBleed,
  );
}

function paintStickyBorderRect(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  zoom: number,
  safeDpr: number,
  color: string,
  strokeW: number,
  edges: { readonly top?: boolean; readonly right?: boolean; readonly bottom?: boolean; readonly left?: boolean },
  topOverlayScreenY?: number | null,
): void {
  const snapped = snapRectEdges(
    (rect.x - camera.x) * zoom,
    (rect.y - camera.y) * zoom,
    rect.width * zoom,
    rect.height * zoom,
    safeDpr,
  );
  if (snapped.width <= 0 || snapped.height <= 0) return;
  const topBleed = computeTopOverlayBleed(snapped.y, topOverlayScreenY, strokeW);
  ctx.globalAlpha = 1;
  ctx.fillStyle = color;
  if (edges.top === true) {
    ctx.fillRect(
      snapped.x,
      snapFillPx(snapped.y, safeDpr),
      snapped.width,
      strokeW,
    );
  }
  if (edges.bottom === true) {
    ctx.fillRect(
      snapped.x,
      snapFillPx(snapped.y + snapped.height - strokeW, safeDpr),
      snapped.width,
      strokeW,
    );
  }
  if (edges.left === true) {
    ctx.fillRect(
      snapFillPx(snapped.x, safeDpr),
      snapped.y - topBleed,
      strokeW,
      snapped.height + topBleed,
    );
  }
  if (edges.right === true) {
    ctx.fillRect(
      snapFillPx(snapped.x + snapped.width - strokeW, safeDpr),
      snapped.y - topBleed,
      strokeW,
      snapped.height + topBleed,
    );
  }
}

function paintStickyColResizeGuide(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  guide: ColResizeGuide,
  palette: ThemePaletteSnapshot,
  safeDpr: number,
): void {
  const zoom = normalizeZoom(camera);
  const { lineWidth, devPx } = strokeWidthForCssPx(1, safeDpr);
  const x = snapStrokePx((guide.x - camera.x) * zoom, devPx, safeDpr);
  const y1 = snapFillPx((guide.y1 - camera.y) * zoom, safeDpr);
  const y2 = snapFillPx((guide.y2 - camera.y) * zoom, safeDpr);
  ctx.save();
  try {
    ctx.globalAlpha = 1;
    ctx.strokeStyle = palette.selection;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash?.([3, 2]);
    ctx.beginPath();
    ctx.moveTo(x, y1);
    ctx.lineTo(x, y2);
    ctx.stroke();
  } finally {
    ctx.setLineDash?.([]);
    ctx.restore();
  }
}

function paintStickyLayerPrimitives(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  packet: SceneIRPacket,
  palette: ThemePaletteSnapshot,
  layer: SceneRenderLayer,
  zoom: number,
  customPainters: ReadonlyMap<string, CustomPainter> | undefined,
  reader: DocReader | undefined,
  onPainterError: PainterErrorCallback | undefined,
  safeDpr: number,
  strokeW: number,
  strokeDevPx: number,
  halfStroke: number,
  hoveredFoldNodeId: number | null | undefined,
  topOverlayScreenY?: number | null,
): void {
  for (const frame of packet.frames) {
    if ((frame.layer ?? 'body') !== layer) continue;
    paintFrame(
      ctx,
      camera,
      frame,
      palette,
      zoom,
      customPainters,
      reader,
      onPainterError,
      safeDpr,
      strokeW,
      strokeDevPx,
      halfStroke,
      hoveredFoldNodeId,
    );
  }
  paintGridLinePass(
    ctx,
    camera,
    packet.gridLines.filter((line) => (line.layer ?? 'body') === layer),
    palette,
    zoom,
    safeDpr,
    strokeW,
    strokeDevPx,
    halfStroke,
    topOverlayScreenY,
  );
  for (const decor of packet.decors) {
    if ((decor.layer ?? 'body') !== layer) continue;
    paintDecor(
      ctx,
      camera,
      decor,
      palette,
      zoom,
      safeDpr,
      strokeW,
      strokeDevPx,
      halfStroke,
      hoveredFoldNodeId,
    );
  }
}

export function paintStickyCanvas(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  packet: SceneIRPacket,
  palette: ThemePaletteSnapshot,
  customPainters?: ReadonlyMap<string, CustomPainter>,
  reader?: DocReader,
  onPainterError?: PainterErrorCallback,
  dpr?: number,
  hoveredFoldNodeId?: number | null,
  colResizeGuide?: ColResizeGuide | null,
): void {
  const zoom = normalizeZoom(camera);
  const safeDpr = resolveContextDpr(ctx, dpr);
  const { lineWidth: strokeW, devPx: strokeDevPx } = strokeWidthForCssPx(
    1,
    safeDpr,
  );
  const halfStroke = strokeW / 2;

  ctx.save();
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;

  try {
    ctx.clearRect(0, 0, camera.viewportWidth, camera.viewportHeight);

    if (
      packet.sticky?.hasActiveSticky !== true &&
      !hasAnyStickyPrimitives(packet) &&
      (colResizeGuide === undefined || colResizeGuide === null)
    ) {
      return;
    }

    const sticky = packet.sticky;
    const topOverlayScreenY =
      sticky?.topOverlayInset !== undefined && sticky.topOverlayInset > 0
        ? snapFillPx(sticky.topOverlayInset * zoom, safeDpr)
        : null;

    // Pass 1 — sticky-1d occlusion backdrops and primitives.
    if (sticky !== undefined) {
      for (const geom of sticky.tables.values()) {
        if (geom.headerBandRect !== undefined) {
          fillStickyWorldRect(
            ctx,
            camera,
            geom.headerBandRect,
            zoom,
            safeDpr,
            palette.bgElevated,
            topOverlayScreenY,
            strokeW,
          );
        }
        if (geom.footerBandRect !== undefined) {
          fillStickyWorldRect(
            ctx,
            camera,
            geom.footerBandRect,
            zoom,
            safeDpr,
            palette.bgElevated,
          );
        }
        if (geom.frozenBandRect !== undefined) {
          fillStickyWorldRect(
            ctx,
            camera,
            geom.frozenBandRect,
            zoom,
            safeDpr,
            palette.bg,
          );
        }
      }
    }
    paintStickyLayerPrimitives(
      ctx,
      camera,
      packet,
      palette,
      'sticky-1d',
      zoom,
      customPainters,
      reader,
      onPainterError,
      safeDpr,
      strokeW,
      strokeDevPx,
      halfStroke,
      hoveredFoldNodeId,
      topOverlayScreenY,
    );
    if (sticky !== undefined) {
      for (const geom of sticky.tables.values()) {
        if (geom.headerBandRect !== undefined) {
          paintStickyBorderRect(
            ctx,
            camera,
            geom.headerBandRect,
            zoom,
            safeDpr,
            palette.borderStrong,
            strokeW,
            { bottom: true },
          );
        }
        if (geom.footerBandRect !== undefined) {
          paintStickyBorderRect(
            ctx,
            camera,
            geom.footerBandRect,
            zoom,
            safeDpr,
            palette.borderStrong,
            strokeW,
            { top: true },
          );
        }
        if (geom.frozenBandRect !== undefined) {
          paintStickyBorderRect(
            ctx,
            camera,
            geom.frozenBandRect,
            zoom,
            safeDpr,
            palette.borderStrong,
            strokeW,
            { right: true },
          );
          if (!geom.isHeaderSticky && geom.frozenWidth > 0) {
            const frozenHeaderH = Math.max(
              0,
              geom.frozenBandRect.y - geom.headerY,
            );
            if (frozenHeaderH > 0) {
              paintStickyBorderRect(
                ctx,
                camera,
                {
                  x: geom.frozenOriginX,
                  y: geom.headerY,
                  width: geom.frozenWidth,
                  height: frozenHeaderH,
                },
                zoom,
                safeDpr,
                palette.borderStrong,
                strokeW,
                { right: true },
              );
            }
          }
        }
      }
    }
    paintDiagnosticBordersPass(
      ctx,
      camera,
      packet.frames,
      palette,
      zoom,
      safeDpr,
      strokeW,
      halfStroke,
      (layer) => layer === 'sticky-1d',
    );

    // Pass 2 — sticky-2d 2D corners.
    if (sticky !== undefined) {
      for (const geom of sticky.tables.values()) {
        if (geom.topLeftCornerRect !== undefined) {
          fillStickyWorldRect(
            ctx,
            camera,
            geom.topLeftCornerRect,
            zoom,
            safeDpr,
            palette.bgElevated,
            topOverlayScreenY,
            strokeW,
          );
        }
        if (geom.bottomLeftCornerRect !== undefined) {
          fillStickyWorldRect(
            ctx,
            camera,
            geom.bottomLeftCornerRect,
            zoom,
            safeDpr,
            palette.bgElevated,
          );
        }
      }
    }
    paintStickyLayerPrimitives(
      ctx,
      camera,
      packet,
      palette,
      'sticky-2d',
      zoom,
      customPainters,
      reader,
      onPainterError,
      safeDpr,
      strokeW,
      strokeDevPx,
      halfStroke,
      hoveredFoldNodeId,
      topOverlayScreenY,
    );
    if (sticky !== undefined) {
      for (const geom of sticky.tables.values()) {
        if (geom.topLeftCornerRect !== undefined) {
          paintStickyBorderRect(
            ctx,
            camera,
            geom.topLeftCornerRect,
            zoom,
            safeDpr,
            palette.borderStrong,
            strokeW,
            { right: true, bottom: true },
            topOverlayScreenY,
          );
        }
        if (geom.bottomLeftCornerRect !== undefined) {
          paintStickyBorderRect(
            ctx,
            camera,
            geom.bottomLeftCornerRect,
            zoom,
            safeDpr,
            palette.borderStrong,
            strokeW,
            { right: true, top: true },
          );
        }
      }
    }
    paintDiagnosticBordersPass(
      ctx,
      camera,
      packet.frames,
      palette,
      zoom,
      safeDpr,
      strokeW,
      halfStroke,
      (layer) => layer === 'sticky-2d',
    );

    // Pass 3 — ancestor sticky block headers.
    if (sticky !== undefined) {
      for (const bh of sticky.blockHeaders) {
        fillStickyWorldRect(
          ctx,
          camera,
          bh.rect,
          zoom,
          safeDpr,
          palette.bgElevated,
          topOverlayScreenY,
          strokeW,
        );
      }
    }
    paintStickyLayerPrimitives(
      ctx,
      camera,
      packet,
      palette,
      'sticky-ancestor',
      zoom,
      customPainters,
      reader,
      onPainterError,
      safeDpr,
      strokeW,
      strokeDevPx,
      halfStroke,
      hoveredFoldNodeId,
    );
    if (sticky !== undefined) {
      for (const bh of sticky.blockHeaders) {
        paintStickyBorderRect(
          ctx,
          camera,
          bh.rect,
          zoom,
          safeDpr,
          palette.borderStrong,
          strokeW,
          { bottom: true },
        );
      }
    }
    paintDiagnosticBordersPass(
      ctx,
      camera,
      packet.frames,
      palette,
      zoom,
      safeDpr,
      strokeW,
      halfStroke,
      (layer) => layer === 'sticky-ancestor',
    );

    // Pass 4 — column resize guide on top.
    if (colResizeGuide !== undefined && colResizeGuide !== null) {
      paintStickyColResizeGuide(ctx, camera, colResizeGuide, palette, safeDpr);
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

function measureOverflowText(
  ctx: CanvasRenderingContext2D,
  text: string,
  fontPx: number,
): number {
  if (typeof ctx.measureText === 'function') {
    try {
      const measured = ctx.measureText(text);
      if (measured !== undefined && Number.isFinite(measured.width)) {
        return measured.width;
      }
    } catch {
      // Fall through to deterministic estimate.
    }
  }
  return text.length * Math.max(1, fontPx) * 0.6;
}

function truncateOverflowLine(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  fontPx: number,
): string {
  if (maxWidth <= 0) return '';
  if (measureOverflowText(ctx, text, fontPx) <= maxWidth) return text;
  const ellipsis = '…';
  if (measureOverflowText(ctx, ellipsis, fontPx) > maxWidth) {
    // Too narrow to even show the ellipsis; keep the original text and let
    // the canvas clip rect handle overflow.
    return text;
  }
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = text.slice(0, mid) + ellipsis;
    if (measureOverflowText(ctx, candidate, fontPx) <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, lo) + ellipsis;
}

export function paintOverflowTextRuns(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  runs: readonly SceneTextRun[],
  palette: ThemePaletteSnapshot,
  dpr?: number,
): void {
  if (runs.length === 0) return;

  const zoom = normalizeZoom(camera);
  const safeDpr = resolveContextDpr(ctx, dpr);
  const { lineWidth: strokeW } = strokeWidthForCssPx(1, safeDpr);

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

      const { x: fx, y: fy, width: fw, height: fh } = snapGutterFrameEdges(
        run.rect,
        camera,
        zoom,
        safeDpr,
        strokeW,
        run.gutterTop,
        run.gutterLeft,
      );
      const colors = palette.resolveHue(run.hue);
      if (run.isComment === true) {
        const cPal = resolveCommentPalette(palette);
        const worldFont = Math.max(
          10,
          (palette.fontSizePx > 0 ? palette.fontSizePx : 12) - 1,
        );
        const scalarLineH =
          palette.lineHeightPx > 0 ? palette.lineHeightPx : 18;
        const inlineSingleLine =
          !run.multiline && run.rect.height >= scalarLineH;
        const worldLineH = inlineSingleLine
          ? scalarLineH
          : Math.max(15, scalarLineH - 2);
        const fontPx = Math.max(3, Math.round(worldFont * zoom));
        const lineH = Math.max(4, Math.round(worldLineH * zoom));
        const font = `${fontPx}px ${palette.fontMono}`;
        const lines = run.wrappedLines ?? run.text.split(/\r\n|\r|\n/);
        const hasBody = run.text.length > 0;
        const prefixText = formatCommentPrefix(
          run.commentPrefix ?? '',
          hasBody,
        );
        const suffixText = formatCommentSuffix(run.commentSuffix, hasBody);
        const textXStart =
          run.align === 'left'
            ? fx
            : run.align === 'right'
              ? fx + fw
              : fx + fw / 2;
        const baselineOffset = computeFontBaselineOffset(
          ctx,
          font,
          fontPx,
          lineH,
        );
        const firstBaseline = snapFillPx(fy + baselineOffset, safeDpr);
        ctx.save();
        try {
          ctx.beginPath();
          ctx.rect(fx, fy, fw, fh);
          ctx.clip();
          ctx.globalAlpha = 1;
          ctx.font = font;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          let startX = textXStart;
          if (prefixText.length > 0) {
            ctx.fillStyle = cPal.sigil;
            ctx.fillText(prefixText, startX, firstBaseline);
            startX += measureOverflowText(ctx, prefixText, fontPx);
          }
          ctx.fillStyle = cPal.fg;
          let lastLineEndX = startX;
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i] ?? '';
            const lineX = startX;
            if (line.length > 0) {
              ctx.fillText(line, lineX, firstBaseline + i * lineH);
            }
            lastLineEndX =
              lineX + measureOverflowText(ctx, line, fontPx);
          }
          const lastBaseline =
            firstBaseline + Math.max(0, lines.length - 1) * lineH;
          if (
            run.commentExpandHint !== undefined &&
            run.commentExpandHint.length > 0
          ) {
            ctx.fillStyle = cPal.sigil;
            ctx.fillText(
              ' ' + run.commentExpandHint,
              lastLineEndX,
              lastBaseline,
            );
          } else if (suffixText.length > 0) {
            ctx.fillStyle = cPal.sigil;
            ctx.fillText(suffixText, lastLineEndX, lastBaseline);
          }
        } finally {
          ctx.restore();
        }
        continue;
      }
      const isCollapsedChip = run.isCollapsedChip === true;
      const opacity = isCollapsedChip
        ? 1
        : run.isPlaceholder
          ? 0.78
          : run.isGhost
            ? 0.62
            : 1;
      const family = run.mono ? palette.fontMono : palette.fontSans;
      const fontPx = Math.max(3, Math.round(palette.fontSizePx * zoom));
      const baseLineH = Math.max(4, Math.round(palette.lineHeightPx * zoom));
      const font = fontPx + 'px ' + family;
      const lines = run.wrappedLines ?? run.text.split(/\r\n|\r|\n/);
      const lineH = run.multiline ? baseLineH : Math.max(1, fh);
      const baselineOffset = computeFontBaselineOffset(
        ctx,
        font,
        fontPx,
        lineH,
      );
      const firstBaseline = snapFillPx(fy + baselineOffset, safeDpr);
      const textX =
        run.align === 'left'
          ? fx
          : run.align === 'right'
            ? fx + fw
            : fx + fw / 2;

      ctx.save();
      try {
        ctx.beginPath();
        ctx.rect(fx, fy, fw, fh);
        ctx.clip();
        ctx.globalAlpha = opacity;
        ctx.font = font;
        ctx.textAlign = run.align;
        ctx.textBaseline = 'alphabetic';

        if (isCollapsedChip) {
          ctx.fillStyle = colors.fg;
          const summary = run.text;
          const preview = run.collapsedPreview;
          const gap = Math.max(4, Math.round(COLLAPSED_PREVIEW_GAP * zoom));
          if (preview !== undefined && preview.length > 0) {
            const summaryW = measureOverflowText(ctx, summary, fontPx);
            const previewW = measureOverflowText(ctx, preview, fontPx);
            const totalW = summaryW + gap + previewW;
            let startX: number;
            if (run.align === 'right') {
              startX = fx + fw - totalW;
            } else if (run.align === 'center') {
              startX = fx + (fw - totalW) / 2;
            } else {
              startX = fx;
            }
            ctx.textAlign = 'left';
            ctx.fillStyle = colors.fg;
            ctx.fillText(
              summary,
              snapFillPx(startX, safeDpr),
              firstBaseline,
            );
            ctx.fillStyle = palette.fgMuted;
            ctx.fillText(
              preview,
              snapFillPx(startX + summaryW + gap, safeDpr),
              firstBaseline,
            );
          } else {
            ctx.fillText(summary, textX, firstBaseline);
          }
        } else {
          ctx.fillStyle = paintOverflowRunColor(run, colors, palette);
          if (!run.multiline) {
            const line = lines[0] ?? '';
            const fitted = truncateOverflowLine(ctx, line, fw, fontPx);
            if (fitted.length > 0) {
              ctx.fillText(fitted, textX, firstBaseline);
            }
          } else {
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i];
              if (line === undefined) continue;
              ctx.fillText(line, textX, firstBaseline + i * lineH);
            }
          }
        }
      } finally {
        ctx.restore();
      }
    }
  } finally {
    ctx.restore();
  }
}
