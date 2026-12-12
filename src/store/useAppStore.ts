import { create } from 'zustand';
import {
  captureCanvasForGeneration,
  getDocumentSnapshot,
  type DocumentSnapshot,
} from '../ps/canvasBridge';
import {
  deleteVariationInPS,
  restoreSelectionFromGroupMask,
  switchActiveVariationInPS,
  writeVariationsToPhotoshop,
} from '../ps/layerManager';
import { createProvider } from '../providers/registry';
import type {
  GenerationGroupRecord,
  GenerationMode,
  GenerationParams,
  GenerationProgress,
  ReferenceImage,
} from '../types/generation';
import { useConfigStore } from './useConfigStore';

const HISTORY_STORAGE_KEY = 'ps_ai_genfill_history_v1';
let generationRunSeq = 0;

function loadHistory(): GenerationGroupRecord[] {
  try {
    const raw = globalThis.localStorage?.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveHistory(groups: GenerationGroupRecord[]): void {
  try {
    // 最多保留最近 12 组，避免缩略图占用过多 localStorage
    globalThis.localStorage?.setItem(HISTORY_STORAGE_KEY, JSON.stringify(groups.slice(0, 12)));
  } catch {
    // 忽略配额限制
  }
}

interface AppStoreState {
  docSnapshot: DocumentSnapshot;
  mode: GenerationMode;
  prompt: string;
  negativePrompt: string;
  references: ReferenceImage[];
  params: GenerationParams;
  isGenerating: boolean;
  isChangingVariation: boolean;
  activeRunId: number | null;
  progress: GenerationProgress | null;
  errorMessage: string | null;
  groups: GenerationGroupRecord[];
  activeGroupId: string | null;
  abortController: AbortController | null;

  refreshDocument: () => Promise<void>;
  setMode: (mode: GenerationMode) => void;
  setPrompt: (prompt: string) => void;
  setNegativePrompt: (neg: string) => void;
  addReference: (ref: ReferenceImage) => void;
  removeReference: (id: string) => void;
  updateParams: (patch: Partial<GenerationParams>) => void;
  clearError: () => void;

  runGeneration: (appendToActiveGroup?: boolean) => Promise<void>;
  cancelGeneration: () => void;
  selectVariation: (groupId: string, variationId: string) => Promise<void>;
  deleteVariation: (groupId: string, variationId: string) => Promise<void>;
  selectGroup: (groupId: string) => void;
}

export const useAppStore = create<AppStoreState>((set, get) => ({
  docSnapshot: {
    hasDocument: false,
    width: 0,
    height: 0,
    hasSelection: false,
    suggestedMode: 'inpaint',
  },
  mode: 'inpaint',
  prompt: '',
  negativePrompt: '',
  references: [],
  params: {
    count: 1,
    contextPaddingRatio: 0.4,
    featherRadius: 12,
    strength: 0.85,
    maxDimension: 1024,
    seed: -1,
  },
  isGenerating: false,
  isChangingVariation: false,
  activeRunId: null,
  progress: null,
  errorMessage: null,
  groups: loadHistory(),
  activeGroupId: loadHistory()[0]?.id ?? null,
  abortController: null,

  refreshDocument: async () => {
    const snap = await getDocumentSnapshot();
    set((state) => {
      // 如果用户在 PS 图层面板选中了某个历史 AI 生成组，自动同步面板显示该组变体
      let nextActiveGroupId = state.activeGroupId;
      if (!state.isGenerating && !state.isChangingVariation && snap.activeLayerId) {
        const matched = state.groups.find(
          (g) =>
            g.documentId !== undefined && g.documentId === snap.documentId &&
            (g.groupLayerId === snap.activeLayerId ||
              g.variations.some((v) => v.layerId === snap.activeLayerId))
        );
        if (matched) {
          nextActiveGroupId = matched.id;
        }
      }

      return {
        docSnapshot: snap,
        activeGroupId: nextActiveGroupId,
      };
    });
  },

  setMode: (mode) => set({ mode }),
  setPrompt: (prompt) => set({ prompt }),
  setNegativePrompt: (negativePrompt) => set({ negativePrompt }),
  addReference: (ref) =>
    set((state) => ({ references: [...state.references.slice(-3), ref] })),
  removeReference: (id) =>
    set((state) => ({ references: state.references.filter((r) => r.id !== id) })),
  updateParams: (patch) =>
    set((state) => ({ params: { ...state.params, ...patch } })),
  clearError: () => set({ errorMessage: null }),

  runGeneration: async (appendToActiveGroup = false) => {
    const initialState = get();
    if (initialState.isGenerating || initialState.isChangingVariation) return;

    if (initialState.mode === 'img2img' && !initialState.prompt.trim()) {
      set({ errorMessage: '全图编辑模式下请输入修图提示词。' });
      return;
    }

    // 同步立即抢占生成锁并分配唯一 runId，杜绝快速连点重复提交与取消后竞态覆盖
    const runId = ++generationRunSeq;
    const controller = new AbortController();
    set({
      isGenerating: true,
      activeRunId: runId,
      errorMessage: null,
      abortController: controller,
      progress: { percent: 5, stage: '正在读取 Photoshop 画布与选区' },
    });

    const isStillCurrent = () => get().activeRunId === runId && !controller.signal.aborted;

    try {
      const state = get();
      const { config } = useConfigStore.getState();
      const provider = createProvider(config.activeProvider, config);

      // 点击生成前强制向 Photoshop 实时刷新一次选区状态，避免使用过期缓存
      let latestSnap = await getDocumentSnapshot();
      if (!isStillCurrent()) return;
      set({ docSnapshot: latestSnap });

      const sourceId = latestSnap.documentId;
      if (sourceId === undefined) throw new Error('请先在 Photoshop 中打开一张图像文档。');
      const existingGroup = appendToActiveGroup
        ? state.groups.find((g) => g.id === state.activeGroupId)
        : undefined;
      if (appendToActiveGroup && existingGroup?.documentId !== sourceId) {
        throw new Error('无法匹配原文档，请切回原文档或重新生成一组变体。');
      }

      // 若用户点击「+ 追加变体」且当前画布选区已被清除，自动从该图层组的蒙版恢复原选区
      if (
        existingGroup?.hasGroupMask &&
        state.mode !== 'img2img' &&
        !latestSnap.hasSelection
      ) {
        const ok = await restoreSelectionFromGroupMask(existingGroup.groupLayerId, sourceId);
        if (!isStillCurrent()) return;
        if (ok) {
          latestSnap = await getDocumentSnapshot();
          if (!isStillCurrent()) return;
          set({ docSnapshot: latestSnap });
        }
      }

      if (
        (state.mode === 'inpaint' || state.mode === 'remove') &&
        latestSnap.hasDocument &&
        !latestSnap.hasSelection
      ) {
        if (get().activeRunId === runId) {
          set({
            isGenerating: false,
            activeRunId: null,
            progress: null,
            abortController: null,
            errorMessage:
              '局部重绘 / 智能移除需要先在画布上框选区域（若要编辑整张图，请切换到「全图编辑」）。',
          });
        }
        return;
      }

      // 局部重绘留空提示词时，默认执行「清除/智能移除」
      const effectiveRequestedMode =
        state.mode === 'inpaint' && !state.prompt.trim() ? 'remove' : state.mode;

      // 1. 从 PS 截取上下文原图与选区蒙版
      const captured = await captureCanvasForGeneration(effectiveRequestedMode, state.params, sourceId);
      if (!isStillCurrent()) return;

      // 2. 调用当前选中的云端或本地引擎
      const results = await provider.generate({
        mode: captured.detectedMode,
        prompt: state.prompt,
        negativePrompt: state.negativePrompt || undefined,
        contextImagePng: captured.contextImagePng,
        erasedContextPng: captured.erasedContextPng,
        maskImagePng: captured.maskImagePng,
        highlightedOverlayPng: captured.highlightedOverlayPng,
        referenceImagesPng: state.references.map((r) => r.pngBytes),
        width: captured.cropPlan.targetWidth,
        height: captured.cropPlan.targetHeight,
        count: state.params.count,
        strength: state.params.strength,
        seed: state.params.seed >= 0 ? state.params.seed : undefined,
        signal: controller.signal,
        onProgress: (p) => {
          if (isStillCurrent()) set({ progress: p });
        },
      });
      if (!isStillCurrent()) return;

      // 写入是不可中断的提交阶段，保留运行锁直到历史保存完毕。
      set({
        abortController: null,
        progress: { percent: 96, stage: '正在回填无损变体图层至画布' },
      });

      const modelName =
        config.activeProvider === 'nano-banana'
          ? config.nanoBanana.model
          : config.activeProvider === 'openai-image'
            ? config.openaiImage.model
            : config.activeProvider === 'localgen-studio'
              ? config.localgenStudio.model
              : config.activeProvider === 'comfyui'
                ? config.comfyui.workflowPreset
                : config.sdWebui.checkpoint || 'SD WebUI';

      const savedGroup = await writeVariationsToPhotoshop({
        documentId: captured.documentId,
        mode: captured.detectedMode,
        prompt: state.prompt,
        negativePrompt: state.negativePrompt || undefined,
        providerId: config.activeProvider,
        modelName,
        cropPlan: captured.cropPlan,
        contextRgbaOriginal: captured.contextRgbaOriginal,
        maskGrayOriginal: captured.maskGrayOriginal,
        featherRadius: state.params.featherRadius,
        results,
        existingGroupRecord: existingGroup,
      });

      if (get().activeRunId !== runId) return;

      set((prev) => {
        const nextGroups = existingGroup
          ? prev.groups.map((g) => (g.id === savedGroup.id ? savedGroup : g))
          : [savedGroup, ...prev.groups];
        saveHistory(nextGroups);
        return {
          groups: nextGroups,
          activeGroupId: savedGroup.id,
          isGenerating: false,
          activeRunId: null,
          progress: null,
          abortController: null,
        };
      });

      await get().refreshDocument();
    } catch (err) {
      // 若已被取消或已被新任务取代，绝不清理新任务的运行状态和停止按钮
      if (get().activeRunId !== runId) return;
      const msg = err instanceof Error ? err.message : String(err);
      set({
        isGenerating: false,
        activeRunId: null,
        progress: null,
        abortController: null,
        errorMessage: controller.signal.aborted || (err instanceof Error && err.name === 'AbortError') ? '已取消生成任务' : msg,
      });
    }
  },

  cancelGeneration: () => {
    const ctrl = get().abortController;
    if (!ctrl) return;
    ctrl.abort();
    set({ isGenerating: false, activeRunId: null, progress: null, abortController: null });
  },

  selectVariation: async (groupId, variationId) => {
    const state = get();
    if (state.isGenerating || state.isChangingVariation) return;
    const group = state.groups.find((g) => g.id === groupId);
    if (!group) return;
    set({ isChangingVariation: true, errorMessage: null });
    try {
      const ok = await switchActiveVariationInPS(
        group.variations, variationId, group.documentId, group.groupLayerId
      );
      if (!ok) throw new Error('无法定位原文档或变体图层，未切换变体。');
      const groups = state.groups.map((g) =>
        g.id === groupId ? { ...g, activeVariationId: variationId } : g
      );
      saveHistory(groups);
      set({ groups, activeGroupId: groupId });
    } catch (err) {
      set({ errorMessage: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ isChangingVariation: false });
    }
  },

  deleteVariation: async (groupId, variationId) => {
    const state = get();
    if (state.isGenerating || state.isChangingVariation) return;
    const group = state.groups.find((g) => g.id === groupId);
    const target = group?.variations.find((v) => v.id === variationId);
    if (!group || !target) return;
    const remaining = group.variations.filter((v) => v.id !== variationId);
    const replacement = group.activeVariationId === variationId ? remaining[0] : undefined;
    set({ isChangingVariation: true, errorMessage: null });
    try {
      const ok = await deleteVariationInPS(
        target.layerId, group.documentId, group.groupLayerId, replacement?.layerId
      );
      if (!ok) throw new Error('无法定位原文档或变体图层，未执行删除。');
      const groups = remaining.length
        ? state.groups.map((g) => g.id === groupId
          ? { ...g, variations: remaining, activeVariationId: replacement?.id ?? g.activeVariationId }
          : g)
        : state.groups.filter((g) => g.id !== groupId);
      saveHistory(groups);
      set({ groups, activeGroupId: remaining.length ? state.activeGroupId : groups[0]?.id ?? null });
    } catch (err) {
      set({ errorMessage: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ isChangingVariation: false });
    }
  },

  selectGroup: (groupId) => {
    if (!get().isGenerating && !get().isChangingVariation) set({ activeGroupId: groupId });
  },
}));
