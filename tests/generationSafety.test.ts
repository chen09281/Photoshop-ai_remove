import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeImageToRgba, encodeRgbaToPng, uint8ToBase64 } from '../src/imaging/pngCodec';
import { grayscaleMaskToOpenAIEditMaskPng } from '../src/imaging/maskProcessor';
import { captureCanvasForGeneration } from '../src/ps/canvasBridge';
import { useAppStore as store } from '../src/store/useAppStore';
import { useConfigStore } from '../src/store/useConfigStore';
import type { GenerationGroupRecord } from '../src/types/generation';

const { ps } = vi.hoisted(() => ({ ps: { app: {}, imaging: {}, core: {}, action: {} } }));
vi.mock('../src/ps/uxpRuntime', () => ({
  isInsidePhotoshop: () => true,
  getHostModules: () => ({ photoshop: ps }),
}));

const bytes = (n: number) => new Uint8Array(n).fill(255);
const png = encodeRgbaToPng(bytes(64 * 64 * 4), 64, 64);
const data = { data: [{ b64_json: uint8ToBase64(png), seed: 0 }] };
const plan = { left: 0, top: 0, right: 64, bottom: 64 };
const options = { ...store.getState().params, maxDimension: 64 };
const makeLayer = (id: number) => ({ id, visible: true, move: vi.fn(), delete: vi.fn() });

function setup() {
  const original = makeLayer(11);
  const added = makeLayer(12);
  const folder = { ...makeLayer(10), layers: [original] };
  const doc = {
    id: 1, width: 64, height: 64, layers: [folder],
    createPixelLayer: vi.fn(async () => added),
    createLayerGroup: vi.fn(async () => folder),
    selection: { bounds: undefined as typeof plan | undefined },
  };
  const app = { activeDocument: doc, documents: [doc] };
  const action = { batchPlay: vi.fn(async () => [{}]) };
  const dispose = vi.fn();
  const imaging = {
    getPixels: vi.fn(async ({ targetSize: { width, height } }) => ({
      imageData: { width, height, components: 4, getData: () => bytes(width * height * 4), dispose() {} },
    })),
    getSelection: vi.fn(async () => ({
      sourceBounds: doc.selection.bounds,
      imageData: { width: 2, height: 2, getData: () => bytes(4), dispose() {} },
    })),
    createImageDataFromBuffer: () => ({ dispose }),
    putPixels: vi.fn(async () => {}),
  };
  const core = { executeAsModal: async (fn: () => Promise<void>) => fn() };
  Object.assign(ps, { app, action, imaging, core });
  const group: GenerationGroupRecord = {
    id: 'g', documentId: 1, groupLayerId: 10, groupName: 'AI', mode: 'img2img',
    prompt: 'test', providerId: 'localgen-studio', modelName: 'sdxl-inpaint', createdAt: 1,
    cropBounds: plan, activeVariationId: 'v',
    variations: [{ id: 'v', layerId: 11, thumbnailDataUrl: '', createdAt: 1 }],
  };
  const fetch = vi.fn(async () => ({ ok: true, json: async () => data }));
  vi.stubGlobal('fetch', fetch);
  useConfigStore.getState().setActiveProvider('localgen-studio');
  useConfigStore.getState().updateLocalGenStudio({ model: 'sdxl-inpaint' });
  store.setState({
    groups: [group], activeGroupId: 'g', prompt: 'test', mode: 'img2img', params: options,
    isGenerating: false, activeRunId: null, abortController: null, errorMessage: null,
  });
  return { original, added, doc, imaging, dispose, fetch, group, action, app };
}

describe('generation safety', () => {
  let env: ReturnType<typeof setup>;
  beforeEach(() => { env = setup(); });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps a 2px selection editable and applies the entire feather range', async () => {
    env.doc.width = 1920;
    env.doc.height = 1080;
    env.doc.selection.bounds = { left: 500, top: 500, right: 502, bottom: 502 };
    const areas = [];
    for (const featherRadius of [0, 8, 12, 40]) {
      const captured = await captureCanvasForGeneration('remove', {
        ...options, maxDimension: 1024, featherRadius,
      });
      const mask = captured.maskGrayOriginal!;
      const { targetWidth: w, targetHeight: h } = captured.cropPlan;
      const edits = decodeImageToRgba(grayscaleMaskToOpenAIEditMaskPng(mask, w, h)).rgba;
      const erased = decodeImageToRgba(captured.erasedContextPng!).rgba;
      const alpha = (pixels: Uint8Array) => pixels.filter((_, i) => i % 4 === 3);
      expect(alpha(edits)).toEqual(alpha(erased));
      expect(alpha(edits).filter((x) => x === 0).length).toBeGreaterThan(0);
      areas.push(mask.filter(Boolean).length);
    }
    expect(areas[0]).toBe(4);
    expect(new Set(areas).size).toBe(4);
  });

  it('does not capture a different document after the initial selection lookup', async () => {
    env.action.batchPlay.mockImplementationOnce(async () => {
      env.app.activeDocument = { ...env.doc, id: 2 };
      return [{}];
    });
    await store.getState().runGeneration();
    expect(env.fetch).not.toHaveBeenCalled();
    expect(store.getState().errorMessage).toContain('文档已切换');
  });

  it('refuses a missing selection instead of sending the entire document', async () => {
    await expect(captureCanvasForGeneration('remove', options)).rejects.toThrow('选区');
    expect(env.imaging.getPixels).not.toHaveBeenCalled();
  });

  it('commits the new variant even if stop is clicked during putPixels', async () => {
    env.imaging.putPixels.mockImplementationOnce(async () => {
      store.getState().cancelGeneration();
      expect(store.getState().isGenerating).toBe(true);
    });
    await store.getState().runGeneration(true);
    const state = store.getState();
    expect(state.isGenerating).toBe(false);
    expect(state.groups[0].variations).toHaveLength(2);
    expect(state.groups[0].variations[1].seed).toBe(0);
    expect(env.original.visible).toBe(false);
  });

  it('cannot delete the last variant while appending', async () => {
    env.fetch.mockImplementationOnce(async () => {
      await store.getState().deleteVariation('g', 'v');
      return { ok: true, json: async () => data };
    });
    await store.getState().runGeneration(true);
    expect(env.original.delete).not.toHaveBeenCalled();
    expect(store.getState().groups[0].variations).toHaveLength(2);
  });

  it('removes the failed append and disposes its buffer, preserving the original', async () => {
    env.imaging.putPixels.mockRejectedValueOnce(new Error('write failed'));
    await store.getState().runGeneration(true);
    expect(env.dispose).toHaveBeenCalledOnce();
    expect(env.added.delete).toHaveBeenCalledOnce();
    expect(env.original.visible).toBe(true);
    expect(store.getState().groups[0].variations).toHaveLength(1);
    expect(store.getState().errorMessage).toContain('write failed');
  });

  it('rolls back the Photoshop history transaction on failure', async () => {
    const resumeHistory = vi.fn();
    ps.core = {
      executeAsModal: async (fn: (context: unknown) => Promise<void>) =>
        fn({ hostControl: { suspendHistory: () => 20, resumeHistory } }),
    };
    env.imaging.putPixels.mockRejectedValueOnce(new Error('write failed'));
    await store.getState().runGeneration();
    expect(resumeHistory).toHaveBeenCalledWith(20, false);
    expect(env.added.delete).not.toHaveBeenCalled();
  });

  it('keeps legacy history without a source document read-only', async () => {
    store.setState({ groups: [{ ...env.group, documentId: undefined }] });
    await store.getState().deleteVariation('g', 'v');
    await store.getState().runGeneration(true);
    expect(env.original.delete).not.toHaveBeenCalled();
    expect(env.fetch).not.toHaveBeenCalled();
    expect(store.getState().groups).toHaveLength(1);
  });

  it('leaves existing layers visible if the chosen variant is missing', async () => {
    env.group.variations.push({ id: 'missing', layerId: 99, thumbnailDataUrl: '', createdAt: 1 });
    await store.getState().selectVariation('g', 'missing');
    expect(env.original.visible).toBe(true);
    expect(store.getState().groups[0].activeVariationId).toBe('v');
    expect(store.getState().errorMessage).toContain('未切换');
  });
});
