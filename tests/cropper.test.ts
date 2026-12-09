import { describe, expect, it } from 'vitest';
import { computeCropPlan, resizeGrayscale, resizeRGBA } from '../src/imaging/cropper';

describe('computeCropPlan 上下文外扩与边界钳制', () => {
  it('在选区四周按比例外扩并保持在文档边界内', () => {
    const plan = computeCropPlan(
      { left: 400, top: 300, right: 600, bottom: 500 },
      { width: 2000, height: 1500 },
      { paddingRatio: 0.4, minPaddingPx: 64, maxDimension: 1024 }
    );

    // 选区 200x200，40% 外扩为 80px
    expect(plan.cropBounds).toEqual({
      left: 320,
      top: 220,
      right: 680,
      bottom: 580,
    });
    expect(plan.cropWidth).toBe(360);
    expect(plan.cropHeight).toBe(360);
    expect(plan.targetWidth % 8).toBe(0);
    expect(plan.targetHeight % 8).toBe(0);
  });

  it('选区紧贴画布左上角与右下角时自动钳制不越界', () => {
    const plan = computeCropPlan(
      { left: 5, top: 5, right: 205, bottom: 205 },
      { width: 220, height: 220 },
      { paddingRatio: 0.5, minPaddingPx: 64, maxDimension: 1024 }
    );

    expect(plan.cropBounds.left).toBe(0);
    expect(plan.cropBounds.top).toBe(0);
    expect(plan.cropBounds.right).toBe(220);
    expect(plan.cropBounds.bottom).toBe(220);
  });

  it('超大选区自动等比缩小到 maxDimension 以内并按 8 对齐', () => {
    const plan = computeCropPlan(
      { left: 0, top: 0, right: 4000, bottom: 2000 },
      { width: 4000, height: 2000 },
      { paddingRatio: 0, minPaddingPx: 0, maxDimension: 1024, alignment: 8 }
    );

    expect(plan.targetWidth).toBe(1024);
    expect(plan.targetHeight).toBe(512);
  });
});

describe('纯内存双线性缩放', () => {
  it('RGBA 缩放输出长度准确并保留纯色通道', () => {
    const src = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      src[i * 4] = 200;
      src[i * 4 + 1] = 100;
      src[i * 4 + 2] = 50;
      src[i * 4 + 3] = 255;
    }
    const dst = resizeRGBA(src, 4, 4, 8, 8);
    expect(dst.length).toBe(8 * 8 * 4);
    expect(dst[0]).toBe(200);
    expect(dst[1]).toBe(100);
    expect(dst[2]).toBe(50);
    expect(dst[3]).toBe(255);
  });

  it('单通道灰度缩放保留边界值', () => {
    const src = new Uint8Array(4 * 4).fill(255);
    const dst = resizeGrayscale(src, 4, 4, 6, 6);
    expect(dst.length).toBe(36);
    expect(dst[15]).toBe(255);
  });
});
