import { encodeRgbaToPng } from './pngCodec';

// 挖空图和 OpenAI 透明蒙版必须使用完全相同的编辑区域。
function isEditPixel(value: number): boolean {
  return value > 127;
}

/**
 * 对单通道灰度蒙版执行形态学膨胀（扩大重绘区外圈，确保把物体边缘暗影也一并覆盖清除）
 */
export function dilateGrayscaleMask(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number
): Uint8Array {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return new Uint8Array(mask);

  // 可分离 1D 最大值滤波（近似方形膨胀，速度极快）
  const horiz = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let maxV = 0;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r);
      for (let k = x0; k <= x1; k++) {
        if (mask[row + k] > maxV) maxV = mask[row + k];
      }
      horiz[row + x] = maxV;
    }
  }

  const out = new Uint8Array(width * height);
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      let maxV = 0;
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(height - 1, y + r);
      for (let k = y0; k <= y1; k++) {
        if (horiz[k * width + x] > maxV) maxV = horiz[k * width + x];
      }
      out[y * width + x] = maxV;
    }
  }
  return out;
}

/**
 * 将上下文原图中选区蒙版覆盖的区域直接挖空为全透明（RGBA = 0,0,0,0），
 * 让 gpt-image-1/2 等多模态编辑模型完全看不到原物体，只能无缝重建背景或生成新内容。
 */
export function eraseMaskedRegionToTransparentPng(
  contextRgba: Uint8Array,
  mask: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const out = new Uint8Array(contextRgba.length);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    if (isEditPixel(mask[i])) {
      out[p] = 0;
      out[p + 1] = 0;
      out[p + 2] = 0;
      out[p + 3] = 0;
    } else {
      out[p] = contextRgba[p];
      out[p + 1] = contextRgba[p + 1];
      out[p + 2] = contextRgba[p + 2];
      out[p + 3] = contextRgba[p + 3];
    }
  }
  return encodeRgbaToPng(out, width, height);
}

/**
 * 对单通道灰度蒙版执行可分离盒式模糊（2-pass 近似高斯羽化）
 */
export function featherGrayscaleMask(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number
): Uint8Array {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) {
    return new Uint8Array(mask);
  }

  let current = new Uint8Array(mask);
  for (let pass = 0; pass < 2; pass++) {
    const horiz = new Uint8Array(width * height);
    const windowSize = r * 2 + 1;

    // 水平方向
    for (let y = 0; y < height; y++) {
      const rowOffset = y * width;
      let sum = 0;
      for (let i = -r; i <= r; i++) {
        const cx = Math.max(0, Math.min(width - 1, i));
        sum += current[rowOffset + cx];
      }
      for (let x = 0; x < width; x++) {
        horiz[rowOffset + x] = Math.round(sum / windowSize);
        const removeX = Math.max(0, x - r);
        const addX = Math.min(width - 1, x + r + 1);
        sum += current[rowOffset + addX] - current[rowOffset + removeX];
      }
    }

    // 垂直方向
    const vert = new Uint8Array(width * height);
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let i = -r; i <= r; i++) {
        const cy = Math.max(0, Math.min(height - 1, i));
        sum += horiz[cy * width + x];
      }
      for (let y = 0; y < height; y++) {
        vert[y * width + x] = Math.round(sum / windowSize);
        const removeY = Math.max(0, y - r);
        const addY = Math.min(height - 1, y + r + 1);
        sum += horiz[addY * width + x] - horiz[removeY * width + x];
      }
    }

    current = vert;
  }

  return current;
}

/**
 * 将单通道灰度蒙版转为标准黑白不透明 RGBA（白=255 重绘区域，黑=0 保留区域）
 */
export function grayscaleMaskToRgba(mask: Uint8Array, width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const v = mask[i];
    const p = i * 4;
    rgba[p] = v;
    rgba[p + 1] = v;
    rgba[p + 2] = v;
    rgba[p + 3] = 255;
  }
  return rgba;
}

/**
 * 将单通道灰度蒙版转为 OpenAI /v1/images/edits 所需的透明通道蒙版
 * OpenAI edits 约定：alpha = 0（全透明）表示需要重绘的区域，alpha = 255 表示保留区域
 */
export function grayscaleMaskToOpenAIEditMaskPng(
  mask: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const isEditRegion = isEditPixel(mask[i]);
    const p = i * 4;
    rgba[p] = 0;
    rgba[p + 1] = 0;
    rgba[p + 2] = 0;
    rgba[p + 3] = isEditRegion ? 0 : 255;
  }
  return encodeRgbaToPng(rgba, width, height);
}

/**
 * 生成带半透明洋红高亮选区的参考叠加图（供 Nano Banana / Gemini 多模态编辑精准识别编辑区域）
 */
export function createHighlightedOverlayPng(
  contextRgba: Uint8Array,
  mask: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const out = new Uint8Array(contextRgba.length);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const m = mask[i] / 255;
    if (m > 0.05) {
      const alpha = 0.42 * m;
      out[p] = Math.round(contextRgba[p] * (1 - alpha) + 255 * alpha);
      out[p + 1] = Math.round(contextRgba[p + 1] * (1 - alpha) + 32 * alpha);
      out[p + 2] = Math.round(contextRgba[p + 2] * (1 - alpha) + 180 * alpha);
      out[p + 3] = 255;
    } else {
      out[p] = contextRgba[p];
      out[p + 1] = contextRgba[p + 1];
      out[p + 2] = contextRgba[p + 2];
      out[p + 3] = contextRgba[p + 3];
    }
  }
  return encodeRgbaToPng(out, width, height);
}

/**
 * 将生成图与原上下文图按羽化蒙版进行软边缘预融合（作为非破坏性图层蒙版的双保险）
 */
export function alphaBlendWithMask(
  baseRgba: Uint8Array,
  generatedRgba: Uint8Array,
  featherMask: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const alpha = featherMask[i] / 255;
    out[p] = Math.round(baseRgba[p] * (1 - alpha) + generatedRgba[p] * alpha);
    out[p + 1] = Math.round(baseRgba[p + 1] * (1 - alpha) + generatedRgba[p + 1] * alpha);
    out[p + 2] = Math.round(baseRgba[p + 2] * (1 - alpha) + generatedRgba[p + 2] * alpha);
    out[p + 3] = Math.max(baseRgba[p + 3], Math.round(255 * alpha));
  }
  return out;
}
