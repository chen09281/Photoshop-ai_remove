import jpeg from 'jpeg-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeImageToRgba, encodeRgbaToPng } from '../src/imaging/pngCodec';
import { deleteVariationInPS, writeVariationsToPhotoshop } from '../src/ps/layerManager';
import type { CropPlan } from '../src/types/generation';

const cropPlan: CropPlan = {
  selectionBounds: { left: 0, top: 0, right: 4, bottom: 4 },
  cropBounds: { left: 0, top: 0, right: 4, bottom: 4 },
  cropWidth: 4,
  cropHeight: 4,
  targetWidth: 4,
  targetHeight: 4,
  scale: 1,
};

function makeSolidPng(r: number, g: number, b: number): Uint8Array {
  const rgba = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < 16; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return encodeRgbaToPng(rgba, 4, 4);
}

function createMockDoc(id: number, title: string) {
  let nextLayerId = 10;
  const layers: Array<{
    id: number;
    name: string;
    visible: boolean;
    parent: unknown;
    deleted?: boolean;
    layers?: unknown[];
    move: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  }> = [];

  return {
    id,
    title,
    width: 4,
    height: 4,
    layers,
    createLayerGroup: vi.fn(async ({ name }: { name: string }) => {
      const grp: {
        id: number;
        name: string;
        visible: boolean;
        parent: unknown;
        deleted?: boolean;
        layers: unknown[];
        move: ReturnType<typeof vi.fn>;
        delete: ReturnType<typeof vi.fn>;
      } = {
        id: nextLayerId++,
        name,
        visible: true,
        parent: null,
        layers: [] as unknown[],
        move: vi.fn(async () => {}),
        delete: vi.fn(async () => {
          grp.deleted = true;
        }),
      };
      layers.unshift(grp);
      return grp;
    }),
    createPixelLayer: vi.fn(async ({ name }: { name: string }) => {
      const layer: {
        id: number;
        name: string;
        visible: boolean;
        parent: unknown;
        deleted?: boolean;
        move: ReturnType<typeof vi.fn>;
        delete: ReturnType<typeof vi.fn>;
      } = {
        id: nextLayerId++,
        name,
        visible: true,
        parent: null,
        move: vi.fn(async () => {}),
        delete: vi.fn(async () => {
          layer.deleted = true;
        }),
      };
      layers.unshift(layer);
      return layer;
    }),
  };
}

describe('layerManager document & mask safety', () => {
  const origRequire = (globalThis as Record<string, unknown>).require;
  const hostState: {
    activeDocument: ReturnType<typeof createMockDoc> | null;
    documents: Array<ReturnType<typeof createMockDoc>>;
    batchPlayCalls: unknown[][];
    putMaskCalls: Array<{ documentID: number; layerID: number }>;
  } = {
    activeDocument: null,
    documents: [],
    batchPlayCalls: [],
    putMaskCalls: [],
  };

  const mockPhotoshop = {
    app: {
      get activeDocument() {
        return hostState.activeDocument;
      },
      set activeDocument(doc: ReturnType<typeof createMockDoc> | null) {
        hostState.activeDocument = doc;
      },
      get documents() {
        return hostState.documents;
      },
    },
    core: {
      executeAsModal: async (fn: () => Promise<void>) => {
        await fn();
      },
    },
    action: {
      batchPlay: vi.fn(async (commands: unknown[]) => {
        hostState.batchPlayCalls.push(commands);
        return [];
      }),
    },
    imaging: {
      createImageDataFromBuffer: vi.fn(async (buf: Uint8Array) => ({
        data: buf,
        dispose: vi.fn(),
      })),
      putLayerMask: vi.fn(async (opts: { documentID: number; layerID: number }) => {
        hostState.putMaskCalls.push({ documentID: opts.documentID, layerID: opts.layerID });
      }),
      putPixels: vi.fn(async (_opts: { imageData: { data: Uint8Array } }) => {}),
    },
  };

  (globalThis as Record<string, unknown>).require = (id: string) => {
    if (id === 'photoshop') return mockPhotoshop;
    if (id === 'uxp') return {};
    return {};
  };

  afterEach(() => {
    hostState.batchPlayCalls = [];
    hostState.putMaskCalls = [];
  });

  it('writes back to source document A even if user switched to document B during generation', async () => {
    const docA = createMockDoc(101, 'DocA.psd');
    const docB = createMockDoc(202, 'DocB.psd');
    hostState.activeDocument = docB;
    hostState.documents = [docA, docB];

    const mask = new Uint8Array(16).fill(255);
    const saved = await writeVariationsToPhotoshop({
      documentId: docA.id,
      mode: 'inpaint',
      prompt: 'test',
      providerId: 'localgen-studio',
      modelName: 'lama-cleaner',
      cropPlan,
      contextRgbaOriginal: new Uint8Array(64),
      maskGrayOriginal: mask,
      results: [{ pngBytes: makeSolidPng(120, 180, 220), mimeType: 'image/png' }],
    });

    expect(saved.documentId).toBe(docA.id);
    expect(docA.createLayerGroup).toHaveBeenCalledTimes(1);
    expect(docB.createLayerGroup).not.toHaveBeenCalled();
    expect(hostState.putMaskCalls).toHaveLength(1);
    expect(hostState.putMaskCalls[0].documentID).toBe(docA.id);

    // 确认绝未使用依赖回写时刻活动选区的 revealSelection
    const serializedCalls = JSON.stringify(hostState.batchPlayCalls);
    expect(serializedCalls).not.toContain('revealSelection');
  });

  it('aborts write instead of writing to active document B when source document A was closed', async () => {
    const docB = createMockDoc(202, 'DocB.psd');
    hostState.activeDocument = docB;
    hostState.documents = [docB];

    await expect(
      writeVariationsToPhotoshop({
        documentId: 101,
        mode: 'inpaint',
        prompt: 'test',
        providerId: 'localgen-studio',
        modelName: 'lama-cleaner',
        cropPlan,
        contextRgbaOriginal: new Uint8Array(64),
        results: [{ pngBytes: makeSolidPng(10, 20, 30), mimeType: 'image/png' }],
      })
    ).rejects.toThrow('原文档已关闭');
    expect(docB.createLayerGroup).not.toHaveBeenCalled();
  });

  it('does not delete same layerId in document B when deleting a variation belonging to closed document A', async () => {
    const docB = createMockDoc(202, 'DocB.psd');
    const layerInB = await docB.createPixelLayer({ name: 'Important Layer In B' });
    hostState.activeDocument = docB;
    hostState.documents = [docB];

    await deleteVariationInPS(layerInB.id, 101);
    expect(layerInB.delete).not.toHaveBeenCalled();
    void origRequire;
  });

  it('removes empty black mask and falls back to layer alpha when putLayerMask fails (Bug 04)', async () => {
    const docA = createMockDoc(101, 'DocA.psd');
    hostState.activeDocument = docA;
    hostState.documents = [docA];
    const putPixelsBuffers: Uint8Array[] = [];

    mockPhotoshop.imaging.putLayerMask.mockRejectedValueOnce(new Error('putLayerMask unsupported'));
    mockPhotoshop.imaging.putPixels.mockImplementationOnce(
      async (opts: { imageData: { data: Uint8Array } }) => {
        putPixelsBuffers.push(new Uint8Array(opts.imageData.data));
      }
    );

    const mask = new Uint8Array(16).fill(0);
    mask[0] = 255;
    mask[1] = 255;

    const saved = await writeVariationsToPhotoshop({
      documentId: docA.id,
      mode: 'inpaint',
      prompt: 'test',
      providerId: 'localgen-studio',
      modelName: 'lama-cleaner',
      cropPlan,
      contextRgbaOriginal: new Uint8Array(64),
      maskGrayOriginal: mask,
      featherRadius: 0,
      results: [{ pngBytes: makeSolidPng(200, 100, 50), mimeType: 'image/png' }],
    });

    expect(saved.hasGroupMask).toBe(false);
    // 确认失败后发出了删除黑色组蒙版的命令
    const serialized = JSON.stringify(hostState.batchPlayCalls);
    expect(serialized).toContain('"_obj":"delete"');
    // 确认像素 Alpha 通道兜底生效：前 2 个像素不透明，其余透明
    expect(putPixelsBuffers[0][3]).toBe(255);
    expect(putPixelsBuffers[0][4 * 2 + 3]).toBe(0);
  });

  it('preserves alpha masking when appending variations to a group without native group mask (Bug 05)', async () => {
    const docA = createMockDoc(101, 'DocA.psd');
    const existingGroup = await docA.createLayerGroup({ name: 'AI 局部重绘' });
    hostState.activeDocument = docA;
    hostState.documents = [docA];
    const putPixelsBuffers: Uint8Array[] = [];

    mockPhotoshop.imaging.putPixels.mockImplementationOnce(
      async (opts: { imageData: { data: Uint8Array } }) => {
        putPixelsBuffers.push(new Uint8Array(opts.imageData.data));
      }
    );

    const mask = new Uint8Array(16).fill(0);
    mask[0] = 255;
    await writeVariationsToPhotoshop({
      documentId: docA.id,
      mode: 'inpaint',
      prompt: 'append',
      providerId: 'localgen-studio',
      modelName: 'lama-cleaner',
      cropPlan,
      contextRgbaOriginal: new Uint8Array(64),
      maskGrayOriginal: mask,
      results: [{ pngBytes: makeSolidPng(80, 120, 160), mimeType: 'image/png' }],
      existingGroupRecord: {
        id: 'grp_1',
        documentId: docA.id,
        groupLayerId: existingGroup.id,
        hasGroupMask: false,
        groupName: 'AI 局部重绘',
        mode: 'inpaint',
        prompt: 'first',
        providerId: 'localgen-studio',
        modelName: 'lama-cleaner',
        cropBounds: cropPlan.cropBounds,
        activeVariationId: 'var_0',
        variations: [],
        createdAt: Date.now(),
      },
    });

    expect(putPixelsBuffers[0][3]).toBe(255);
    expect(putPixelsBuffers[0][4 * 1 + 3]).toBe(0);
  });

  it('decodes real JPEG image bytes returned by Gemini/OpenAI without error (Bug 06)', async () => {
    const rawRgba = new Uint8Array(4 * 4 * 4).fill(200);
    const encodedJpeg = jpeg.encode({ data: rawRgba, width: 4, height: 4 }, 90);
    const jpegBytes = new Uint8Array(encodedJpeg.data);

    const decoded = decodeImageToRgba(jpegBytes);
    expect(decoded.width).toBe(4);
    expect(decoded.height).toBe(4);
    expect(decoded.rgba.length).toBe(64);
  });
});
