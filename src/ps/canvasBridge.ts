/* eslint-disable @typescript-eslint/no-explicit-any */
import { computeCropPlan, resizeGrayscale, resizeRGBA } from '../imaging/cropper';
import {
  createHighlightedOverlayPng,
  dilateGrayscaleMask,
  eraseMaskedRegionToTransparentPng,
  featherGrayscaleMask,
  grayscaleMaskToRgba,
} from '../imaging/maskProcessor';
import { encodeRgbaToPng } from '../imaging/pngCodec';
import type {
  CropPlan,
  GenerationMode,
  GenerationParams,
  RectBounds,
} from '../types/generation';
import { getHostModules, isInsidePhotoshop } from './uxpRuntime';

export interface DocumentSnapshot {
  hasDocument: boolean;
  documentId?: number;
  documentTitle?: string;
  width: number;
  height: number;
  hasSelection: boolean;
  selectionBounds?: RectBounds;
  activeLayerId?: number;
  activeLayerName?: string;
  suggestedMode: GenerationMode;
}

export interface CapturedGenerationPayload {
  /** 发起生成时的 Photoshop 文档 ID */
  documentId?: number;
  cropPlan: CropPlan;
  detectedMode: GenerationMode;
  /** 原始裁剪分辨率的 RGBA 数据 */
  contextRgbaOriginal: Uint8Array;
  /** 原始裁剪分辨率的羽化灰度蒙版（仅当有选区时存在） */
  maskGrayOriginal?: Uint8Array;
  /** 发送给 AI 模型的上下文 PNG */
  contextImagePng: Uint8Array;
  /** 将选区透明挖空后的上下文 PNG（防止多模态模型残留原物体） */
  erasedContextPng?: Uint8Array;
  /** 发送给 AI 模型的黑白蒙版 PNG */
  maskImagePng?: Uint8Array;
  /** 带选区洋红高亮提示的叠加图 PNG（用于多模态模型） */
  highlightedOverlayPng?: Uint8Array;
}

/**
 * 读取当前 Photoshop 文档与选区快照
 */
export async function getDocumentSnapshot(): Promise<DocumentSnapshot> {
  if (!isInsidePhotoshop()) {
    return {
      hasDocument: false,
      width: 1024,
      height: 1024,
      hasSelection: false,
      suggestedMode: 'inpaint',
    };
  }

  const { photoshop } = getHostModules();
  const doc = photoshop.app.activeDocument;
  if (!doc) {
    return {
      hasDocument: false,
      width: 0,
      height: 0,
      hasSelection: false,
      suggestedMode: 'inpaint',
    };
  }

  const width = Math.round(Number(doc.width));
  const height = Math.round(Number(doc.height));
  const activeLayer = doc.activeLayers?.[0];

  let hasSelection = false;
  let selectionBounds: RectBounds | undefined;

  const extractNumber = (v: any): number => {
    if (typeof v === 'number') return v;
    if (v && typeof v === 'object' && typeof v._value === 'number') return v._value;
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  };

  // 方式 1：通过 DOM API 读取 doc.selection.bounds（兼容仅含 left/top/right/bottom 的情况）
  try {
    const selBounds = doc.selection?.bounds;
    if (selBounds) {
      const left = Math.round(extractNumber(selBounds.left));
      const top = Math.round(extractNumber(selBounds.top));
      const right = Math.round(extractNumber(selBounds.right));
      const bottom = Math.round(extractNumber(selBounds.bottom));
      if (
        Number.isFinite(left) &&
        Number.isFinite(top) &&
        Number.isFinite(right) &&
        Number.isFinite(bottom) &&
        right - left > 0 &&
        bottom - top > 0
      ) {
        hasSelection = true;
        selectionBounds = { left, top, right, bottom };
      }
    }
  } catch {
    hasSelection = false;
  }

  // 方式 2：batchPlay 兜底读取当前文档 selection 属性（适配套索/羽化/复杂选区）
  if (!hasSelection) {
    try {
      const [res] = await photoshop.action.batchPlay(
        [
          {
            _obj: 'get',
            _target: [
              { _property: 'selection' },
              { _ref: 'document', _id: doc.id },
            ],
          },
        ],
        { synchronousExecution: false }
      );
      const sel = res?.selection;
      if (sel) {
        const left = Math.round(extractNumber(sel.left));
        const top = Math.round(extractNumber(sel.top));
        const right = Math.round(extractNumber(sel.right));
        const bottom = Math.round(extractNumber(sel.bottom));
        if (
          Number.isFinite(left) &&
          Number.isFinite(top) &&
          Number.isFinite(right) &&
          Number.isFinite(bottom) &&
          right - left > 0 &&
          bottom - top > 0
        ) {
          hasSelection = true;
          selectionBounds = { left, top, right, bottom };
        }
      }
    } catch {
      // 当前确实没有选区
    }
  }

  return {
    hasDocument: true,
    documentId: doc.id,
    documentTitle: doc.title,
    width,
    height,
    hasSelection,
    selectionBounds,
    activeLayerId: activeLayer?.id,
    activeLayerName: activeLayer?.name,
    suggestedMode: hasSelection ? 'inpaint' : 'img2img',
  };
}

/**
 * 将 PS ImageData (RGB/RGBA/Grayscale) 统一转换为 4 通道 RGBA Uint8Array
 */
function normalizeToRGBA(
  rawBuffer: Uint8Array,
  width: number,
  height: number,
  components: number
): Uint8Array {
  const pixelCount = width * height;
  if (components === 4 && rawBuffer.length >= pixelCount * 4) {
    return new Uint8Array(rawBuffer.subarray(0, pixelCount * 4));
  }
  const rgba = new Uint8Array(pixelCount * 4);
  if (components === 3) {
    for (let i = 0; i < pixelCount; i++) {
      rgba[i * 4] = rawBuffer[i * 3];
      rgba[i * 4 + 1] = rawBuffer[i * 3 + 1];
      rgba[i * 4 + 2] = rawBuffer[i * 3 + 2];
      rgba[i * 4 + 3] = 255;
    }
    return rgba;
  }
  for (let i = 0; i < pixelCount; i++) {
    const v = rawBuffer[i] ?? 0;
    rgba[i * 4] = v;
    rgba[i * 4 + 1] = v;
    rgba[i * 4 + 2] = v;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

/**
 * 判断选区内是否存在明显透明像素（用于自动识别「创成式扩展 / Outpaint」）
 */
function hasTransparentAreaInMask(rgba: Uint8Array, mask: Uint8Array): boolean {
  let maskPixels = 0;
  let transparentInMask = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] > 127) {
      maskPixels++;
      if (rgba[i * 4 + 3] < 245) {
        transparentInMask++;
      }
    }
  }
  return maskPixels > 0 && transparentInMask / maskPixels > 0.05;
}

/**
 * 截取当前文档选区上下文像素与蒙版，供 AI 引擎消费
 */
export async function captureCanvasForGeneration(
  requestedMode: GenerationMode,
  params: GenerationParams,
  expectedDocumentId?: number
): Promise<CapturedGenerationPayload> {
  if (!isInsidePhotoshop()) {
    throw new Error('当前未在 Photoshop UXP 宿主环境中运行，请在 Photoshop 2026 中加载插件。');
  }

  const { photoshop } = getHostModules();
  const { app, core, imaging } = photoshop;
  const doc = app.activeDocument;
  if (!doc) {
    throw new Error('请先在 Photoshop 中打开一张图像文档。');
  }

  const assertSourceDocument = () => {
    if (app.activeDocument?.id !== doc.id ||
        (expectedDocumentId !== undefined && doc.id !== expectedDocumentId)) {
      throw new Error('读取画布时文档已切换，请切回原文档后重试。');
    }
  };
  assertSourceDocument();
  const snapshot = await getDocumentSnapshot();
  assertSourceDocument();
  const useSelection = requestedMode !== 'img2img' && snapshot.hasSelection && snapshot.selectionBounds;

  if ((requestedMode === 'inpaint' || requestedMode === 'remove') && !useSelection) {
    throw new Error('原选区已消失，请重新框选后生成。');
  }

  const selectionBounds: RectBounds = useSelection
    ? snapshot.selectionBounds!
    : { left: 0, top: 0, right: snapshot.width, bottom: snapshot.height };

  const cropPlan = computeCropPlan(
    selectionBounds,
    { width: snapshot.width, height: snapshot.height },
    {
      paddingRatio: useSelection ? params.contextPaddingRatio : 0,
      minPaddingPx: useSelection ? 64 : 0,
      maxDimension: params.maxDimension,
      alignment: 8,
      matchStandardAspect: Boolean(useSelection),
    }
  );

  let contextRgbaTarget!: Uint8Array;
  let maskGrayTarget: Uint8Array | undefined;

  await core.executeAsModal(
    async () => {
      assertSourceDocument();
      // 确保先退出「图层蒙版」编辑态，切回 RGB 复合通道，防止连续二次生成时读取像素/选区报错
      try {
        await photoshop.action.batchPlay(
          [
            {
              _obj: 'select',
              _target: [{ _ref: 'channel', _enum: 'channel', _value: 'RGB' }],
              makeVisible: false,
            },
          ],
          {}
        );
      } catch {
        // 忽略灰度/CMYK等非 RGB 文档的通道切换异常
      }

      // 1. 直接使用 Photoshop C++ 引擎硬件降采样读取上下文像素（避免 4K/8K 原图拖垮 JS 主线程）
      const pixelResult = await imaging.getPixels({
        documentID: doc.id,
        sourceBounds: cropPlan.cropBounds,
        targetSize: {
          width: cropPlan.targetWidth,
          height: cropPlan.targetHeight,
        },
        colorSpace: 'RGB',
        componentSize: 8,
        applyAlpha: false,
      });

      const imgData = pixelResult.imageData;
      const rawPixels = await imgData.getData({ chunky: true });
      const components = imgData.components ?? 4;
      const rawRgba = normalizeToRGBA(
        new Uint8Array(rawPixels),
        imgData.width,
        imgData.height,
        components
      );
      const gotW = imgData.width;
      const gotH = imgData.height;
      imgData.dispose();

      contextRgbaTarget =
        gotW === cropPlan.targetWidth && gotH === cropPlan.targetHeight
          ? rawRgba
          : resizeRGBA(rawRgba, gotW, gotH, cropPlan.targetWidth, cropPlan.targetHeight);

      // 2. 若有选区，读取原始精确选区（不传 targetSize，防止 PS 把选区紧边界拉伸撑满整个画幅！）
      if (useSelection) {
        const selResult = await imaging.getSelection({
          documentID: doc.id,
          componentSize: 8,
        });
        const selData = selResult.imageData;
        const rawMask = new Uint8Array(await selData.getData({ chunky: true }));
        const selW = selData.width;
        const selH = selData.height;
        selData.dispose();

        // 确定选区图像在文档坐标系下的精确边界
        const sb = selResult.sourceBounds ?? selectionBounds;
        const sbLeft = Math.round(Number(sb.left ?? selectionBounds.left));
        const sbTop = Math.round(Number(sb.top ?? selectionBounds.top));
        const sbRight = Math.round(Number(sb.right ?? sbLeft + selW));
        const sbBottom = Math.round(Number(sb.bottom ?? sbTop + selH));

        const scaleX = cropPlan.targetWidth / cropPlan.cropWidth;
        const scaleY = cropPlan.targetHeight / cropPlan.cropHeight;

        const dstLeft = Math.max(0, Math.round((sbLeft - cropPlan.cropBounds.left) * scaleX));
        const dstTop = Math.max(0, Math.round((sbTop - cropPlan.cropBounds.top) * scaleY));
        const dstRight = Math.min(
          cropPlan.targetWidth,
          Math.max(dstLeft + 1, Math.round((sbRight - cropPlan.cropBounds.left) * scaleX))
        );
        const dstBottom = Math.min(
          cropPlan.targetHeight,
          Math.max(dstTop + 1, Math.round((sbBottom - cropPlan.cropBounds.top) * scaleY))
        );
        const dstW = Math.max(1, dstRight - dstLeft);
        const dstH = Math.max(1, dstBottom - dstTop);

        const scaledSel = resizeGrayscale(rawMask, selW, selH, dstW, dstH);
        const fullMask = new Uint8Array(cropPlan.targetWidth * cropPlan.targetHeight);
        for (let y = 0; y < dstH; y++) {
          const ty = dstTop + y;
          if (ty >= cropPlan.targetHeight) continue;
          for (let x = 0; x < dstW; x++) {
            const tx = dstLeft + x;
            if (tx >= cropPlan.targetWidth) continue;
            fullMask[ty * cropPlan.targetWidth + tx] = scaledSel[y * dstW + x];
          }
        }

        // 只在这里羽化一次，原生组蒙版和像素 Alpha 使用同一份软边。
        const radius = Math.max(0, Math.round(params.featherRadius * cropPlan.scale));
        maskGrayTarget = fullMask;
        if (radius > 0) {
          const { targetWidth: w, targetHeight: h } = cropPlan;
          const expanded = dilateGrayscaleMask(fullMask, w, h, Math.min(4, Math.ceil(radius / 2)));
          const soft = featherGrayscaleMask(expanded, w, h, radius);
          // 细线、微小选区的峰值会被模糊冲淡。保留原选区内部，仅向外柔化过渡。
          for (let i = 0; i < soft.length; i++) soft[i] = Math.max(fullMask[i], soft[i]);
          maskGrayTarget = soft;
        }
        if (!maskGrayTarget.some((value) => value > 127)) {
          throw new Error('选区没有可重绘的像素，请扩大选区或减少选区羽化。');
        }
      }
    },
    { commandName: 'AI 创成式生成：读取画布与选区' }
  );

  // 3. 编码为 PNG（已在目标尺寸内，毫秒级完成）
  const contextImagePng = encodeRgbaToPng(
    contextRgbaTarget,
    cropPlan.targetWidth,
    cropPlan.targetHeight
  );

  let erasedContextPng: Uint8Array | undefined;
  let maskImagePng: Uint8Array | undefined;
  let highlightedOverlayPng: Uint8Array | undefined;
  let detectedMode: GenerationMode = requestedMode;

  if (maskGrayTarget) {
    if (requestedMode === 'inpaint' && hasTransparentAreaInMask(contextRgbaTarget, maskGrayTarget)) {
      detectedMode = 'outpaint';
    }
    erasedContextPng = eraseMaskedRegionToTransparentPng(
      contextRgbaTarget,
      maskGrayTarget,
      cropPlan.targetWidth,
      cropPlan.targetHeight
    );
    const maskRgba = grayscaleMaskToRgba(
      maskGrayTarget,
      cropPlan.targetWidth,
      cropPlan.targetHeight
    );
    maskImagePng = encodeRgbaToPng(maskRgba, cropPlan.targetWidth, cropPlan.targetHeight);
    highlightedOverlayPng = createHighlightedOverlayPng(
      contextRgbaTarget,
      maskGrayTarget,
      cropPlan.targetWidth,
      cropPlan.targetHeight
    );
  }

  return {
    documentId: doc.id,
    cropPlan,
    detectedMode,
    contextRgbaOriginal: contextRgbaTarget,
    maskGrayOriginal: maskGrayTarget,
    contextImagePng,
    erasedContextPng,
    maskImagePng,
    highlightedOverlayPng,
  };
}
