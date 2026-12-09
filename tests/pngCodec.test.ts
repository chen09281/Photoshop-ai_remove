import { describe, expect, it } from 'vitest';
import {
  createHighlightedOverlayPng,
  dilateGrayscaleMask,
  eraseMaskedRegionToTransparentPng,
  featherGrayscaleMask,
  grayscaleMaskToOpenAIEditMaskPng,
} from '../src/imaging/maskProcessor';
import {
  base64ToUint8,
  decodePngToRgba,
  encodeRgbaToPng,
  uint8ToBase64,
} from '../src/imaging/pngCodec';

describe('PNG 编解码与蒙版转换', () => {
  it('RGBA -> PNG -> RGBA 往返无损一致', () => {
    const w = 16;
    const h = 16;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = (i * 7) % 256;
      rgba[i * 4 + 1] = (i * 13) % 256;
      rgba[i * 4 + 2] = (i * 19) % 256;
      rgba[i * 4 + 3] = 255;
    }

    const png = encodeRgbaToPng(rgba, w, h);
    const b64 = uint8ToBase64(png);
    const restoredPng = base64ToUint8(b64);
    const decoded = decodePngToRgba(restoredPng);

    expect(decoded.width).toBe(w);
    expect(decoded.height).toBe(h);
    expect(Array.from(decoded.rgba)).toEqual(Array.from(rgba));
  });

  it('OpenAI 编辑蒙版将白色重绘区转为透明 alpha=0，黑色保留区为 alpha=255', () => {
    const mask = new Uint8Array([255, 0, 255, 0]);
    const png = grayscaleMaskToOpenAIEditMaskPng(mask, 2, 2);
    const decoded = decodePngToRgba(png);

    expect(decoded.rgba[0 * 4 + 3]).toBe(0);
    expect(decoded.rgba[1 * 4 + 3]).toBe(255);
    expect(decoded.rgba[2 * 4 + 3]).toBe(0);
    expect(decoded.rgba[3 * 4 + 3]).toBe(255);
  });

  it('蒙版羽化在边缘产生平滑过渡灰度值', () => {
    const w = 20;
    const h = 20;
    const mask = new Uint8Array(w * h);
    for (let y = 6; y < 14; y++) {
      for (let x = 6; x < 14; x++) {
        mask[y * w + x] = 255;
      }
    }
    const feathered = featherGrayscaleMask(mask, w, h, 3);
    // 边缘像素应处于 (0, 255) 之间
    const edgeVal = feathered[6 * w + 6];
    expect(edgeVal).toBeGreaterThan(0);
    expect(edgeVal).toBeLessThan(255);
  });

  it('高亮叠加图能合法编码为 PNG', () => {
    const rgba = new Uint8Array(4 * 4 * 4).fill(128);
    const mask = new Uint8Array(16).fill(255);
    const overlayPng = createHighlightedOverlayPng(rgba, mask, 4, 4);
    const decoded = decodePngToRgba(overlayPng);
    expect(decoded.width).toBe(4);
    expect(decoded.rgba[0]).toBeGreaterThan(128); // 红色通道被洋红提亮
  });

  it('dilateGrayscaleMask 与 eraseMaskedRegionToTransparentPng 正确扩张并挖空选区', () => {
    const w = 5;
    const h = 5;
    const mask = new Uint8Array(w * h);
    mask[2 * w + 2] = 255; // 中心单像素
    const dilated = dilateGrayscaleMask(mask, w, h, 1);
    expect(dilated[1 * w + 2]).toBe(255);
    expect(dilated[0]).toBe(0);

    const ctx = new Uint8Array(w * h * 4).fill(180);
    const erasedPng = eraseMaskedRegionToTransparentPng(ctx, dilated, w, h);
    const dec = decodePngToRgba(erasedPng);
    // 被膨胀选区覆盖的像素应完全透明，未覆盖的角落保持不透明
    expect(dec.rgba[(2 * w + 2) * 4 + 3]).toBe(0);
    expect(dec.rgba[0 * 4 + 3]).toBe(180);
  });
});
