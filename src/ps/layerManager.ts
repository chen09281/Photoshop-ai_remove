/* eslint-disable @typescript-eslint/no-explicit-any */
import { resizeGrayscale, resizeRGBA } from '../imaging/cropper';
import { createThumbnailDataUrl, decodeImageToRgba, encodeRgbaToPng } from '../imaging/pngCodec';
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
  /** 发起生成时的源文档 ID（防止等待期间切换文档导致写错文档） */
  documentId?: number;
  mode: GenerationMode;
  prompt: string;
  negativePrompt?: string;
  providerId: string;
  modelName: string;
  cropPlan: CropPlan;
  contextRgbaOriginal: Uint8Array;
  maskGrayOriginal?: Uint8Array;
  /** 羽化已在采集时应用，保留此参数兼容旧调用方 */
  featherRadius?: number;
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

  // 在修改任何 Photoshop 图层可见性（例如隐藏原有变体）之前，先预解码全部生成图像（同时兼容 PNG 与 JPEG）
  const decodedResults = results.map((res, idx) => {
    try {
      return decodeImageToRgba(res.pngBytes);
    } catch (err) {
      throw new Error(
        `第 ${idx + 1} 张生成结果解码失败（仅支持 PNG/JPEG）: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  });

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
      documentId: params.documentId ?? existingGroupRecord?.documentId,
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
  const expectedDocId = params.documentId ?? existingGroupRecord?.documentId;
  if (existingGroupRecord && (expectedDocId === undefined || existingGroupRecord.documentId !== expectedDocId)) {
    throw new Error('无法确认历史变体所属的原文档，请重新生成。');
  }
  const targetDoc = findDocumentById(app, expectedDocId);
  if (!targetDoc) {
    throw new Error(
      expectedDocId !== undefined
        ? '发起生成的原文档已关闭或无法定位，已取消写入以防误写到其他文档。'
        : '当前没有活动文档，无法写入生成结果'
    );
  }
  const doc = targetDoc;

  const now = Date.now();
  const groupName = existingGroupRecord?.groupName ?? buildGroupName(mode, prompt);
  let groupLayerId = existingGroupRecord?.groupLayerId ?? -1;
  let finalHasGroupMask = existingGroupRecord?.hasGroupMask ?? false;
  const newVariations: VariationItem[] = [];

  const created: any[] = [];
  const visibility = new Map<any, boolean>();

  const writeLayers = async () => {
    // 先退出可能滞留的「图层蒙版」编辑态，切回 RGB 复合通道
    await selectRgbCompositeChannel(action);

    // 1. 查找或创建 AI 生成图层组
    let targetGroup: any = null;
    if (existingGroupRecord) {
      targetGroup = findLayerById(doc.layers, existingGroupRecord.groupLayerId);
      if (!targetGroup?.layers) {
        throw new Error('原生成组已删除或无法定位，请重新生成。');
      }
    }

    // 只有当已有组明确记录拥有原生组蒙版时，追加变体才跳过像素 Alpha 烘焙
    let groupMaskApplied = Boolean(
      existingGroupRecord && targetGroup && existingGroupRecord.hasGroupMask === true
    );
    if (!targetGroup) {
      // 先选中文档最顶层图层，避免新建的图层组被嵌套到上一次生成的图层组内部
      const topLayer = doc.layers?.[0];
      if (topLayer) {
        try {
          await selectLayerById(action, topLayer.id);
          await selectRgbCompositeChannel(action);
        } catch {
          // 忽略顶层选择异常
        }
      }

      targetGroup = await doc.createLayerGroup({ name: groupName });
      created.push(targetGroup);
      groupLayerId = targetGroup.id;

      // 二次兜底：若 PS 仍把新组放进了旧组里，将其移回文档根层级最上方
      try {
        if (targetGroup.parent && doc.layers?.[0] && doc.layers[0].id !== targetGroup.id) {
          await targetGroup.move(doc.layers[0], 'placeBefore');
        }
      } catch {
        // 忽略顶层移动异常
      }

      // 如果发起生成时捕获了选区蒙版，使用「捕获时的精确 maskGrayOriginal」写入图层组蒙版，
      // 绝不依赖回写时刻的活动选区（避免生成期间改选 B 或取消选区导致蒙版错位/失效）
      if (maskGrayOriginal && typeof imaging?.putLayerMask === 'function') {
        let createdEmptyBlackMask = false;
        try {
          await selectLayerById(action, targetGroup.id);
          await runAction(
            action,
            [
              {
                _obj: 'make',
                new: { _class: 'channel' },
                at: { _ref: 'channel', _enum: 'channel', _value: 'mask' },
                using: { _enum: 'userMaskEnabled', _value: 'hideAll' },
              },
            ],
            {}
          );
          createdEmptyBlackMask = true;

          const fullCropMask =
            cropPlan.cropWidth === cropPlan.targetWidth &&
            cropPlan.cropHeight === cropPlan.targetHeight
              ? maskGrayOriginal
              : resizeGrayscale(
                  maskGrayOriginal,
                  cropPlan.targetWidth,
                  cropPlan.targetHeight,
                  cropPlan.cropWidth,
                  cropPlan.cropHeight
                );
          const maskImageData = await imaging.createImageDataFromBuffer(fullCropMask, {
            width: cropPlan.cropWidth,
            height: cropPlan.cropHeight,
            components: 1,
            colorSpace: 'Grayscale',
          });
          try {
            await imaging.putLayerMask({
              documentID: doc.id,
              layerID: targetGroup.id,
              imageData: maskImageData,
              targetBounds: {
                left: cropPlan.cropBounds.left,
                top: cropPlan.cropBounds.top,
              },
              replace: false,
            });
            groupMaskApplied = true;
          } finally {
            maskImageData.dispose();
          }

          // 创建完蒙版后立即切回 RGB 复合通道，绝不滞留在「图层蒙版/8」通道上！
          await selectRgbCompositeChannel(action);
        } catch {
          groupMaskApplied = false;
          // 若全黑蒙版已创建但写入蒙版数据失败，必须立即删除该黑色蒙版，否则组内所有变体都会全黑不可见！
          if (createdEmptyBlackMask) {
            try {
              await selectLayerById(action, targetGroup.id);
              await runAction(
                action,
                [
                  {
                    _obj: 'delete',
                    _target: [{ _ref: 'channel', _enum: 'channel', _value: 'mask' }],
                  },
                ],
                {}
              );
            } catch {
              throw new Error('无法移除写入失败的组蒙版，已停止回填。');
            }
          }
          await selectRgbCompositeChannel(action);
        }
      }
    }
    finalHasGroupMask = groupMaskApplied;

    // 取消选区避免干扰 putPixels 写入区域
    try {
      await runAction(
        action,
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

    // 2. 逐张创建变体图层并高速回填像素（直接写入完整 AI 生成图，由外层原生图层组蒙版无损遮罩）
    const baseIndex = existingGroupRecord?.variations.length ?? 0;
    for (let i = 0; i < results.length; i++) {
      const res = results[i];
      const decoded = decodedResults[i];

      // 先对齐到目标比例尺寸（此时 cropBounds 已贴合 1:1 / 3:2 / 2:3，0 拉伸畸变）
      const fittedTargetRgba =
        decoded.width === cropPlan.targetWidth && decoded.height === cropPlan.targetHeight
          ? new Uint8Array(decoded.rgba)
          : resizeRGBA(
              decoded.rgba,
              decoded.width,
              decoded.height,
              cropPlan.targetWidth,
              cropPlan.targetHeight
            );

      // 若宿主不支持 putLayerMask 或组蒙版写入失败，则将捕获时的 maskGrayOriginal 直接烘焙进图层 Alpha，
      // 彻底杜绝选区被清除/修改时留下整块未遮罩裁剪方框
      if (maskGrayOriginal && !groupMaskApplied) {
        const pixelCount = cropPlan.targetWidth * cropPlan.targetHeight;
        for (let p = 0; p < pixelCount; p++) {
          const m = maskGrayOriginal[p] ?? 0;
          fittedTargetRgba[p * 4 + 3] = Math.round((fittedTargetRgba[p * 4 + 3] * m) / 255);
        }
      }

      const layer = await doc.createPixelLayer({
        name: `变体 #${baseIndex + i + 1}${res.seed !== undefined ? ` (Seed ${res.seed})` : ''}`,
      });

      created.push(layer);

      // 仅当新建图层尚未在目标组内时才移入，防止重复 placeInside 触发 PS 异常
      if (!layer.parent || layer.parent.id !== targetGroup.id) {
        await layer.move(targetGroup, 'placeInside');
      }
      await selectLayerById(action, layer.id);
      await selectRgbCompositeChannel(action);

      // 写入像素到精确左上角坐标
      const psImageData = await imaging.createImageDataFromBuffer(fittedTargetRgba, {
        width: cropPlan.targetWidth,
        height: cropPlan.targetHeight,
        components: 4,
        colorSpace: 'RGB',
        colorProfile: 'sRGB IEC61966-2.1',
      });

      try {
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
      } finally {
        psImageData.dispose();
      }

      // 若原始裁剪尺寸大于目标尺寸，调用 Photoshop 原生硬件缩放并做坐标自校准（保证 0 像素偏移）
      if (
        cropPlan.cropWidth !== cropPlan.targetWidth ||
        cropPlan.cropHeight !== cropPlan.targetHeight
      ) {
        const scaleXPercent = (cropPlan.cropWidth / cropPlan.targetWidth) * 100;
        const scaleYPercent = (cropPlan.cropHeight / cropPlan.targetHeight) * 100;
        // PS bounds 会略过透明边距，缩放后仍要保留这段边距。
        const before = layer.bounds;
        const offsetX = Number(before?.left ?? cropPlan.cropBounds.left) - cropPlan.cropBounds.left;
        const offsetY = Number(before?.top ?? cropPlan.cropBounds.top) - cropPlan.cropBounds.top;
        const topLeftAnchor = photoshop.constants?.AnchorPosition?.TOPLEFT;
        try {
          if (topLeftAnchor !== undefined) {
            await layer.scale(scaleXPercent, scaleYPercent, topLeftAnchor);
          } else {
            await layer.scale(scaleXPercent, scaleYPercent);
          }
        } catch {
          await selectLayerById(action, layer.id);
          await runAction(
            action,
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

        // 按缩放比例校准非透明区域的位置。
        try {
          const b = layer.bounds;
          const curLeft = Number(b.left);
          const curTop = Number(b.top);
          if (Number.isFinite(curLeft) && Number.isFinite(curTop)) {
            const dx = Math.round(cropPlan.cropBounds.left + offsetX * scaleXPercent / 100 - curLeft);
            const dy = Math.round(cropPlan.cropBounds.top + offsetY * scaleYPercent / 100 - curTop);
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

    // 所有新图层都写入成功后才隐藏原变体。
    for (const item of existingGroupRecord?.variations ?? []) {
      const oldLayer = findLayerById(targetGroup.layers, item.layerId);
      if (oldLayer) {
        visibility.set(oldLayer, oldLayer.visible);
        oldLayer.visible = false;
      }
    }

    // 选中最新激活的第 1 张变体像素图层并切回 RGB 通道，避免停留在图层组蒙版导致二次创建报错
    const primaryLayerId = newVariations[0]?.layerId ?? targetGroup.id;
    await selectLayerById(action, primaryLayerId);
    await selectRgbCompositeChannel(action);
  };

  const commandName = 'AI 创成式生成：写入无损变体图层';
  await core.executeAsModal(async (context: any) => {
    if (!(await ensureTargetDocumentActive(photoshop, doc))) {
      throw new Error('无法切回发起生成的原文档，已取消写入以防误写到其他文档。');
    }
    const host = context?.hostControl;
    const history = host?.suspendHistory && host?.resumeHistory
      ? await host.suspendHistory({ documentID: doc.id, name: commandName })
      : undefined;
    try {
      await writeLayers();
      if (history != null) await host.resumeHistory(history, true);
    } catch (error) {
      if (history != null) {
        let rolledBack = false;
        try {
          await host.resumeHistory(history, false);
          rolledBack = true;
        } catch {
          // 回滚失败时继续执行手动清理。
        }
        if (rolledBack) throw error;
      }
      // 不支持历史事务的宿主只清理本次新建的图层，绝不删除已有组。
      let failed = false;
      for (const [layer, visible] of visibility) {
        try { layer.visible = visible; } catch { failed = true; }
      }
      for (const layer of created.reverse()) {
        try { await layer.delete(); } catch { failed = true; }
      }
      if (failed) throw new Error(`${String(error)}。自动清理未完成，请检查图层面板。`);
      throw error;
    }
  }, { commandName });

  const allVariations = existingGroupRecord
    ? [...existingGroupRecord.variations, ...newVariations]
    : newVariations;

  return {
    id: existingGroupRecord?.id ?? `grp_${now}`,
    documentId: doc.id,
    groupLayerId,
    hasGroupMask: finalHasGroupMask,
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
  targetVariationId: string,
  expectedDocumentId?: number,
  groupLayerId?: number
): Promise<boolean> {
  if (!isInsidePhotoshop()) return true;
  const { photoshop } = getHostModules();
  const doc = findDocumentById(photoshop.app, expectedDocumentId);
  if (!doc) return false;
  const target = variations.find((v) => v.id === targetVariationId);
  if (!target) return false;
  let switched = false;
  await photoshop.core.executeAsModal(async () => {
    if (!(await ensureTargetDocumentActive(photoshop, doc))) return;
    const layers = groupLayerId === undefined ? doc.layers : findLayerById(doc.layers, groupLayerId)?.layers;
    const selected = findLayerById(layers, target.layerId);
    if (!selected) return;
    selected.visible = true;
    for (const item of variations) {
      if (item.id === targetVariationId) continue;
      const layer = findLayerById(layers, item.layerId);
      if (layer) layer.visible = false;
    }
    switched = true;
  }, { commandName: 'AI 创成式生成：切换变体' });
  return switched;
}

/** 在同一模态操作中验证原组和替补变体，再删除目标。 */
export async function deleteVariationInPS(
  layerId: number,
  expectedDocumentId?: number,
  groupLayerId?: number,
  replacementId?: number
): Promise<boolean> {
  if (!isInsidePhotoshop()) return true;
  const { photoshop } = getHostModules();
  const doc = findDocumentById(photoshop.app, expectedDocumentId);
  if (!doc) return false;
  let deleted = false;
  await photoshop.core.executeAsModal(async () => {
    if (!(await ensureTargetDocumentActive(photoshop, doc))) return;
    const layers = groupLayerId === undefined ? doc.layers : findLayerById(doc.layers, groupLayerId)?.layers;
    const target = findLayerById(layers, layerId);
    const replacement = replacementId === undefined ? null : findLayerById(layers, replacementId);
    if (!target || (replacementId !== undefined && !replacement)) return;
    const wasVisible = replacement?.visible;
    if (replacement) replacement.visible = true;
    try {
      await target.delete();
      deleted = true;
    } catch (error) {
      if (replacement) replacement.visible = wasVisible;
      throw error;
    }
  }, { commandName: 'AI 创成式生成：删除变体' });
  return deleted;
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

function findDocumentById(app: any, expectedDocId?: number): any | null {
  if (expectedDocId === undefined) {
    return null;
  }
  if (app?.activeDocument?.id === expectedDocId) {
    return app.activeDocument;
  }
  const docs = app?.documents;
  if (docs && typeof docs[Symbol.iterator] === 'function') {
    for (const d of docs) {
      if (d?.id === expectedDocId) return d;
    }
  }
  return null;
}

async function ensureTargetDocumentActive(photoshop: any, targetDoc: any): Promise<boolean> {
  const { app, action } = photoshop;
  if (app?.activeDocument?.id === targetDoc.id) return true;
  try {
    app.activeDocument = targetDoc;
    if (app?.activeDocument?.id === targetDoc.id) return true;
  } catch {
    // 尝试通过 batchPlay 切换文档
  }
  try {
    await runAction(
      action,
      [
        {
          _obj: 'select',
          _target: [{ _ref: 'document', _id: targetDoc.id }],
        },
      ],
      {}
    );
  } catch {
    return false;
  }
  return app?.activeDocument?.id === targetDoc.id;
}

// batchPlay 也可能正常返回带 _obj: "error" 的描述符。
async function runAction(action: any, commands: unknown[], options: object): Promise<void> {
  const responses = await action.batchPlay(commands, options);
  const failure = responses?.find((item: any) => item?._obj === 'error');
  if (failure) throw new Error(failure.message || 'Photoshop 操作失败');
}

async function selectLayerById(action: any, layerId: number): Promise<void> {
  await runAction(
    action,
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

/**
 * 显式将 Photoshop 当前活动通道切回 RGB 复合通道，避免停留在「图层蒙版/8」导致后续新建图层/写入像素报错
 */
async function selectRgbCompositeChannel(action: any): Promise<void> {
  try {
    await runAction(
      action,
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
}

/**
 * 从指定 AI 图层组的图层蒙版载入选区（用于点击「+」追加变体时自动恢复原选区）
 */
export async function restoreSelectionFromGroupMask(
  groupLayerId: number,
  expectedDocumentId?: number
): Promise<boolean> {
  if (!isInsidePhotoshop()) return false;
  const { photoshop } = getHostModules();
  const { app, core, action } = photoshop;
  const doc = findDocumentById(app, expectedDocumentId);
  if (!doc) return false;

  let restored = false;
  await core.executeAsModal(
    async () => {
      if (expectedDocumentId !== undefined && !(await ensureTargetDocumentActive(photoshop, doc))) {
        return;
      }
      const group = findLayerById(doc.layers, groupLayerId);
      if (!group) return;
      try {
        await runAction(
          action,
          [
            {
              _obj: 'set',
              _target: [{ _ref: 'channel', _property: 'selection' }],
              to: {
                _ref: [
                  { _ref: 'channel', _enum: 'channel', _value: 'mask' },
                  { _ref: 'layer', _id: groupLayerId },
                ],
              },
            },
          ],
          {}
        );
        await selectRgbCompositeChannel(action);
        restored = true;
      } catch {
        restored = false;
      }
    },
    { commandName: 'AI 创成式生成：恢复图层组选区' }
  );
  return restored;
}
