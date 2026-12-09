import type { CropPlan, ImageSize, RectBounds } from '../types/generation';

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function alignDimension(val: number, alignment: number): number {
  const aligned = Math.round(val / alignment) * alignment;
  return Math.max(alignment, aligned);
}

/**
 * 计算带上下文扩展的裁剪计划：
 * - 在选区外接框四周外扩指定比例，保留周边光影与透视语义
 * - 自动钳制到文档有效边界内
 * - 当裁剪区域超过 maxDimension 时等比缩放并按 alignment（默认 8px）对齐
 */
export function computeCropPlan(
  selectionBounds: RectBounds,
  docSize: ImageSize,
  options: {
    paddingRatio?: number;
    minPaddingPx?: number;
    maxDimension?: number;
    alignment?: number;
    /** 是否将裁剪框外扩贴合标准模型宽高比 (1:1 / 3:2 / 2:3)，避免云端生图拉伸畸变 */
    matchStandardAspect?: boolean;
  } = {}
): CropPlan {
  const paddingRatio = options.paddingRatio ?? 0.4;
  const minPaddingPx = options.minPaddingPx ?? 64;
  const maxDimension = options.maxDimension ?? 1024;
  const alignment = options.alignment ?? 8;
  const matchStandardAspect = options.matchStandardAspect ?? false;

  const selLeft = clamp(Math.floor(selectionBounds.left), 0, docSize.width);
  const selTop = clamp(Math.floor(selectionBounds.top), 0, docSize.height);
  const selRight = clamp(Math.ceil(selectionBounds.right), selLeft + 1, docSize.width);
  const selBottom = clamp(Math.ceil(selectionBounds.bottom), selTop + 1, docSize.height);

  const selW = Math.max(1, selRight - selLeft);
  const selH = Math.max(1, selBottom - selTop);

  const padX = Math.max(minPaddingPx, Math.round(selW * paddingRatio));
  const padY = Math.max(minPaddingPx, Math.round(selH * paddingRatio));

  let cropLeft = clamp(selLeft - padX, 0, docSize.width - 1);
  let cropTop = clamp(selTop - padY, 0, docSize.height - 1);
  let cropRight = clamp(selRight + padX, cropLeft + 1, docSize.width);
  let cropBottom = clamp(selBottom + padY, cropTop + 1, docSize.height);

  // 若启用标准宽高比贴合：仅通过外扩较短边（绝不裁切选区），将 cropBounds 补齐到 1:1 / 3:2 / 2:3
  if (matchStandardAspect) {
    const rawW = cropRight - cropLeft;
    const rawH = cropBottom - cropTop;
    const rawRatio = rawW / Math.max(1, rawH);
    const targetRatio = rawRatio > 1.25 ? 1.5 : rawRatio < 0.8 ? 2 / 3 : 1.0;

    let desiredW = rawW;
    let desiredH = rawH;
    if (rawRatio < targetRatio) {
      desiredW = Math.round(rawH * targetRatio);
    } else {
      desiredH = Math.round(rawW / targetRatio);
    }

    // 限制不超过文档总尺寸，同时保持中心对称扩展
    desiredW = Math.min(desiredW, docSize.width);
    desiredH = Math.min(desiredH, docSize.height);

    const cx = (cropLeft + cropRight) / 2;
    const cy = (cropTop + cropBottom) / 2;
    cropLeft = clamp(Math.round(cx - desiredW / 2), 0, Math.max(0, docSize.width - desiredW));
    cropTop = clamp(Math.round(cy - desiredH / 2), 0, Math.max(0, docSize.height - desiredH));
    cropRight = clamp(cropLeft + desiredW, cropLeft + 1, docSize.width);
    cropBottom = clamp(cropTop + desiredH, cropTop + 1, docSize.height);
  }

  const cropWidth = Math.max(1, cropRight - cropLeft);
  const cropHeight = Math.max(1, cropBottom - cropTop);

  const longest = Math.max(cropWidth, cropHeight);
  const rawScale = longest > maxDimension ? maxDimension / longest : 1;

  const targetWidth = alignDimension(cropWidth * rawScale, alignment);
  const targetHeight = alignDimension(cropHeight * rawScale, alignment);

  return {
    selectionBounds: {
      left: selLeft,
      top: selTop,
      right: selRight,
      bottom: selBottom,
    },
    cropBounds: {
      left: cropLeft,
      top: cropTop,
      right: cropRight,
      bottom: cropBottom,
    },
    cropWidth,
    cropHeight,
    targetWidth,
    targetHeight,
    scale: targetWidth / cropWidth,
  };
}

/**
 * 纯内存双线性插值 RGBA 缩放（零 Canvas 2D 依赖，适配 UXP 与 Node 测试）
 */
export function resizeRGBA(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8Array {
  if (srcW === dstW && srcH === dstH) {
    return new Uint8Array(src);
  }

  const dst = new Uint8Array(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy = (y + 0.5) * scaleY - 0.5;
    const y0 = clamp(Math.floor(sy), 0, srcH - 1);
    const y1 = clamp(y0 + 1, 0, srcH - 1);
    const fy = Math.max(0, sy - y0);

    for (let x = 0; x < dstW; x++) {
      const sx = (x + 0.5) * scaleX - 0.5;
      const x0 = clamp(Math.floor(sx), 0, srcW - 1);
      const x1 = clamp(x0 + 1, 0, srcW - 1);
      const fx = Math.max(0, sx - x0);

      const idx00 = (y0 * srcW + x0) * 4;
      const idx10 = (y0 * srcW + x1) * 4;
      const idx01 = (y1 * srcW + x0) * 4;
      const idx11 = (y1 * srcW + x1) * 4;
      const dstIdx = (y * dstW + x) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      for (let c = 0; c < 4; c++) {
        dst[dstIdx + c] = Math.round(
          src[idx00 + c] * w00 +
            src[idx10 + c] * w10 +
            src[idx01 + c] * w01 +
            src[idx11 + c] * w11
        );
      }
    }
  }

  return dst;
}

/**
 * 单通道灰度图双线性缩放（用于蒙版缩放）
 */
export function resizeGrayscale(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8Array {
  if (srcW === dstW && srcH === dstH) {
    return new Uint8Array(src);
  }

  const dst = new Uint8Array(dstW * dstH);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy = (y + 0.5) * scaleY - 0.5;
    const y0 = clamp(Math.floor(sy), 0, srcH - 1);
    const y1 = clamp(y0 + 1, 0, srcH - 1);
    const fy = Math.max(0, sy - y0);

    for (let x = 0; x < dstW; x++) {
      const sx = (x + 0.5) * scaleX - 0.5;
      const x0 = clamp(Math.floor(sx), 0, srcW - 1);
      const x1 = clamp(x0 + 1, 0, srcW - 1);
      const fx = Math.max(0, sx - x0);

      const v00 = src[y0 * srcW + x0];
      const v10 = src[y0 * srcW + x1];
      const v01 = src[y1 * srcW + x0];
      const v11 = src[y1 * srcW + x1];

      const v =
        v00 * (1 - fx) * (1 - fy) +
        v10 * fx * (1 - fy) +
        v01 * (1 - fx) * fy +
        v11 * fx * fy;

      dst[y * dstW + x] = Math.round(v);
    }
  }

  return dst;
}
