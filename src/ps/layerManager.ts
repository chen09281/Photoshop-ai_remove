/* eslint-disable @typescript-eslint/no-explicit-any */
import { resizeRGBA } from '../imaging/cropper';
import { createThumbnailDataUrl, decodePngToRgba, encodeRgbaToPng } from '../imaging/pngCodec';
import type {
  CropPlan,
  GeneratedImageResult,
  GenerationGroupRecord,
  GenerationMode,
  ReferenceImage,
  VariationItem,
} from '../types/generation';
import { getHostModules, isInsidePhotoshop } from './uxpRuntime';

export interface WriteVariationsParams {
  mode: GenerationMode;
  prompt: string;
  negativePrompt?: string;
  providerId: string;
  modelName: string;
  cropPlan: CropPlan;
  contextRgbaOriginal: Uint8Array;
  maskGrayOriginal?: Uint8Array;
  results: GeneratedImageResult[];
  /** 若提供已有组 ID，则把新变体追加到该图层组中 */
  existingGroupRecord?: GenerationGroupRecord;
}

/**
 * 将 AI 生成的多张变体无损写入 Photoshop：
 * - 创建规范命名的「AI 创成式图层组」
 * - 每张变体独立成层，精准回填到 cropBounds 原坐标
 * - 仅激活第 1 张变体，其余隐藏，方便用户在面板点击缩略图无缝切换
 * - 若原操作带选区，自动为该图层组绑定选区图层蒙版
 */
export async function writeVariationsToPhotoshop(
  params: WriteVariationsParams
): Promise<GenerationGroupRecord> {
  const {
    mode,
    prompt,
    negativePrompt,
    providerId,
    modelName,
    cropPlan,
    contextRgbaOriginal,
    maskGrayOriginal,
    results,
    existingGroupRecord,
  } = params;

  if (results.length === 0) {
    throw new Error('AI 引擎未返回任何图像结果');
  }

  // 非 PS 环境的降级模拟（方便开发调试）
  if (!isInsidePhotoshop()) {
    const now = Date.now();
    const variations: VariationItem[] = results.map((res, idx) => ({
      id: `var_${now}_${idx}`,
      layerId: 1000 + idx,
      thumbnailDataUrl: createThumbnailDataUrl(res.pngBytes),
      seed: res.seed,
      createdAt: now,
    }));

    return {
      id: existingGroupRecord?.id ?? `grp_${now}`,
      groupLayerId: existingGroupRecord?.groupLayerId ?? 900,
      groupName: existingGroupRecord?.groupName ?? buildGroupName(mode, prompt),
      mode,
      prompt,
      negativePrompt,
      providerId,
      modelName,
      cropBounds: cropPlan.cropBounds,
      activeVariationId: variations[0].id,
      variations: existingGroupRecord
        ? [...existingGroupRecord.variations, ...variations]
        : variations,
      createdAt: existingGroupRecord?.createdAt ?? now,
    };
  }

  const { photoshop } = getHostModules();
  const { app, core, imaging, action } = photoshop;
  const doc = app.activeDocument;
  if (!doc) {
    throw new Error('当前没有活动文档，无法写入生成结果');
  }

  const now = Date.now();
  const groupName = existingGroupRecord?.groupName ?? buildGroupName(mode, prompt);
  let groupLayerId = existingGroupRecord?.groupLayerId ?? -1;
  const newVariations: VariationItem[] = [];

  await core.executeAsModal(
    async () => {
      // 1. 查找或创建 AI 生成图层组
      let targetGroup: any = null;
      if (existingGroupRecord) {
        targetGroup = findLayerById(doc.layers, existingGroupRecord.groupLayerId);
      }

      if (!targetGroup) {
        targetGroup = await doc.createLayerGroup({ name: groupName });
        groupLayerId = targetGroup.id;

        // 如果当前存在选区，自动为新图层组添加选区蒙版（非破坏性）
        if (maskGrayOriginal) {
          try {
            await selectLayerById(action, targetGroup.id);
            await action.batchPlay(
              [
                {
                  _obj: 'make',
                  new: { _class: 'channel' },
                  at: { _ref: 'channel', _enum: 'channel', _value: 'mask' },
                  using: { _enum: 'userMaskEnabled', _value: 'revealSelection' },
                },
                // 给组蒙版赋予轻微无损羽化，边缘衔接更自然且用户可在属性面板随时二次调节
                {
                  _obj: 'set',
                  _target: [{ _ref: 'layer', _enum: 'ordinal', _value: 'targetEnum' }],
                  to: {
                    _obj: 'layer',
                    userMaskFeather: { _unit: 'pixelsUnit', _value: 4 },
                  },
                },
              ],
              {}
            );
          } catch {
            // 若选区已被取消，不影响像素软融合结果
          }
        }
      }

      // 取消选区避免干扰 putPixels 写入区域
      try {
        await action.batchPlay(
          [
            {
              _obj: 'set',
              _target: [{ _ref: 'channel', _property: 'selection' }],
              to: { _enum: 'ordinal', _value: 'none' },
            },
          ],
          {}
        );
      } catch {
        // 忽略无选区异常
      }

      // 若是追加变体，先隐藏原有变体图层
      if (existingGroupRecord) {
        for (const v of existingGroupRecord.variations) {
          const oldLayer = findLayerById(doc.layers, v.layerId);
          if (oldLayer) oldLayer.visible = false;
        }
      }

      // 2. 逐张创建变体图层并高速回填像素（直接写入完整 AI 生成图，由外层原生图层组蒙版无损遮罩）
      const baseIndex = existingGroupRecord?.variations.length ?? 0;
      for (let i = 0; i < results.length; i++) {
        const res = results[i];
        const decoded = decodePngToRgba(res.pngBytes);

        // 先对齐到目标比例尺寸（此时 cropBounds 已贴合 1:1 / 3:2 / 2:3，0 拉伸畸变）
        const fittedTargetRgba =
          decoded.width === cropPlan.targetWidth && decoded.height === cropPlan.targetHeight
            ? decoded.rgba
            : resizeRGBA(
                decoded.rgba,
                decoded.width,
                decoded.height,
                cropPlan.targetWidth,
                cropPlan.targetHeight
              );

        const layer = await doc.createPixelLayer({
          name: `变体 #${baseIndex + i + 1}${res.seed ? ` (Seed ${res.seed})` : ''}`,
        });

        // 移入目标图层组内
        await layer.move(targetGroup, 'placeInside');

        // 写入像素到精确左上角坐标
        const psImageData = await imaging.createImageDataFromBuffer(fittedTargetRgba, {
          width: cropPlan.targetWidth,
          height: cropPlan.targetHeight,
          components: 4,
          colorSpace: 'RGB',
          colorProfile: 'sRGB IEC61966-2.1',
        });

        await imaging.putPixels({
          documentID: doc.id,
          layerID: layer.id,
          imageData: psImageData,
          targetBounds: {
            left: cropPlan.cropBounds.left,
            top: cropPlan.cropBounds.top,
          },
          replace: true,
        });
        psImageData.dispose();

        // 若原始裁剪尺寸大于目标尺寸，调用 Photoshop 原生硬件缩放并做坐标自校准（保证 0 像素偏移）
        if (
          cropPlan.cropWidth !== cropPlan.targetWidth ||
          cropPlan.cropHeight !== cropPlan.targetHeight
        ) {
          const scaleXPercent = (cropPlan.cropWidth / cropPlan.targetWidth) * 100;
          const scaleYPercent = (cropPlan.cropHeight / cropPlan.targetHeight) * 100;
          const topLeftAnchor = photoshop.constants?.AnchorPosition?.TOPLEFT;
          try {
            if (topLeftAnchor !== undefined) {
              await layer.scale(scaleXPercent, scaleYPercent, topLeftAnchor);
            } else {
              await layer.scale(scaleXPercent, scaleYPercent);
            }
          } catch {
            await selectLayerById(action, layer.id);
            await action.batchPlay(
              [
                {
                  _obj: 'transform',
                  _target: [{ _ref: 'layer', _enum: 'ordinal', _value: 'targetEnum' }],
                  freeTransformCenterState: { _enum: 'quadCenterState', _value: 'QCSCorner0' },
                  width: { _unit: 'percentUnit', _value: scaleXPercent },
                  height: { _unit: 'percentUnit', _value: scaleYPercent },
                  interfaceIconFrameDimmed: { _enum: 'interpolationType', _value: 'bicubic' },
                },
              ],
              {}
            );
          }

          // 强制校准图层左上角坐标回 cropBounds，彻底杜绝任何锚点偏移
          try {
            const b = layer.bounds;
            const curLeft = Number(b.left);
            const curTop = Number(b.top);
            if (Number.isFinite(curLeft) && Number.isFinite(curTop)) {
              const dx = Math.round(cropPlan.cropBounds.left - curLeft);
              const dy = Math.round(cropPlan.cropBounds.top - curTop);
              if (dx !== 0 || dy !== 0) {
                await layer.translate(dx, dy);
              }
            }
          } catch {
            // 忽略 bounds 读取异常
          }
        }

        // 仅激活第一张新生成的变体
        layer.visible = i === 0;

        newVariations.push({
          id: `var_${now}_${i}`,
          layerId: layer.id,
          thumbnailDataUrl: createThumbnailDataUrl(res.pngBytes),
          seed: res.seed,
          createdAt: now,
        });
      }

      // 选中图层组方便用户继续操作
      await selectLayerById(action, targetGroup.id);
    },
    { commandName: 'AI 创成式生成：写入无损变体图层' }
  );

  const allVariations = existingGroupRecord
    ? [...existingGroupRecord.variations, ...newVariations]
    : newVariations;

  return {
    id: existingGroupRecord?.id ?? `grp_${now}`,
    groupLayerId,
    groupName,
    mode,
    prompt,
    negativePrompt,
    providerId,
    modelName,
    cropBounds: cropPlan.cropBounds,
    activeVariationId: newVariations[0].id,
    variations: allVariations,
    createdAt: existingGroupRecord?.createdAt ?? now,
  };
}

/**
 * 切换图层组内当前激活显示的变体
 */
export async function switchActiveVariationInPS(
  variations: VariationItem[],
  targetVariationId: string
): Promise<void> {
  if (!isInsidePhotoshop()) return;
  const { photoshop } = getHostModules();
  const { app, core } = photoshop;
  const doc = app.activeDocument;
  if (!doc) return;

  await core.executeAsModal(
    async () => {
      for (const item of variations) {
        const layer = findLayerById(doc.layers, item.layerId);
        if (layer) {
          layer.visible = item.id === targetVariationId;
        }
      }
    },
    { commandName: 'AI 创成式生成：切换变体' }
  );
}

/**
 * 删除单张变体对应的 PS 图层
 */
export async function deleteVariationInPS(layerId: number): Promise<void> {
  if (!isInsidePhotoshop()) return;
  const { photoshop } = getHostModules();
  const { app, core } = photoshop;
  const doc = app.activeDocument;
  if (!doc) return;

  await core.executeAsModal(
    async () => {
      const layer = findLayerById(doc.layers, layerId);
      if (layer) {
        await layer.delete();
      }
    },
    { commandName: 'AI 创成式生成：删除变体' }
  );
}

/**
 * 一键抓取当前画布或活动图层作为参考图
 */
export async function captureCurrentLayerAsReference(maxEdge = 768): Promise<ReferenceImage> {
  if (!isInsidePhotoshop()) {
    throw new Error('仅在 Photoshop 宿主中支持从图层抓取参考图');
  }

  const { photoshop } = getHostModules();
  const { app, core, imaging } = photoshop;
  const doc = app.activeDocument;
  if (!doc) {
    throw new Error('当前没有打开的文档');
  }

  let pngBytes!: Uint8Array;
  let refName = doc.activeLayers?.[0]?.name ?? '当前画布参考图';

  await core.executeAsModal(
    async () => {
      const activeLayer = doc.activeLayers?.[0];
      const pixelResult = await imaging.getPixels({
        documentID: doc.id,
        layerID: activeLayer?.id,
        colorSpace: 'RGB',
        componentSize: 8,
        applyAlpha: false,
      });

      const imgData = pixelResult.imageData;
      const raw = new Uint8Array(await imgData.getData({ chunky: true }));
      const comps = imgData.components ?? 4;
      const w = imgData.width;
      const h = imgData.height;
      imgData.dispose();

      // 转为 RGBA
      const rgba = new Uint8Array(w * h * 4);
      if (comps === 4) {
        rgba.set(raw.subarray(0, w * h * 4));
      } else {
        for (let i = 0; i < w * h; i++) {
          rgba[i * 4] = raw[i * comps];
          rgba[i * 4 + 1] = raw[i * comps + 1] ?? raw[i * comps];
          rgba[i * 4 + 2] = raw[i * comps + 2] ?? raw[i * comps];
          rgba[i * 4 + 3] = 255;
        }
      }

      const longest = Math.max(w, h);
      const scale = longest > maxEdge ? maxEdge / longest : 1;
      const tw = Math.max(1, Math.round(w * scale));
      const th = Math.max(1, Math.round(h * scale));
      const resized = resizeRGBA(rgba, w, h, tw, th);
      pngBytes = encodeRgbaToPng(resized, tw, th);
    },
    { commandName: 'AI 创成式生成：提取图层参考图' }
  );

  return {
    id: `ref_${Date.now()}`,
    name: refName,
    dataUrl: createThumbnailDataUrl(pngBytes, 240),
    pngBytes,
  };
}

function buildGroupName(mode: GenerationMode, prompt: string): string {
  const modeLabel: Record<GenerationMode, string> = {
    inpaint: 'AI 局部重绘',
    outpaint: 'AI 创成式扩展',
    remove: 'AI 智能移除',
    img2img: 'AI 全图编辑',
  };
  const snippet = prompt.trim().slice(0, 16);
  return snippet ? `${modeLabel[mode]} · ${snippet}` : modeLabel[mode];
}

function findLayerById(layers: any, targetId: number): any | null {
  if (!layers) return null;
  for (const layer of layers) {
    if (layer.id === targetId) return layer;
    if (layer.layers && layer.layers.length > 0) {
      const found = findLayerById(layer.layers, targetId);
      if (found) return found;
    }
  }
  return null;
}

async function selectLayerById(action: any, layerId: number): Promise<void> {
  await action.batchPlay(
    [
      {
        _obj: 'select',
        _target: [{ _ref: 'layer', _id: layerId }],
        makeVisible: false,
      },
    ],
    {}
  );
}
