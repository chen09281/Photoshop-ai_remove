import { describe, expect, it, vi } from 'vitest';
import { encodeRgbaToPng, uint8ToBase64 } from '../src/imaging/pngCodec';
import {
  ComfyUIProvider,
  getBuiltinComfyWorkflow,
  injectComfyWorkflowParams,
} from '../src/providers/comfyuiProvider';
import { NanoBananaProvider } from '../src/providers/nanoBananaProvider';
import { OpenAIImageProvider } from '../src/providers/openaiImageProvider';
import { SDWebUIProvider } from '../src/providers/sdWebuiProvider';
import { extractAndSortModels } from '../src/providers/utils';
import { DEFAULT_PROVIDERS_CONFIG } from '../src/store/useConfigStore';

function makeDummyPng(): Uint8Array {
  const rgba = new Uint8Array(8 * 8 * 4).fill(200);
  return encodeRgbaToPng(rgba, 8, 8);
}

describe('ComfyUI Workflow 节点注入', () => {
  it('正确注入原图、蒙版、提示词与采样器参数且不污染模板', () => {
    const { workflow, mapping } = getBuiltinComfyWorkflow('flux-fill-inpaint');
    const injected = injectComfyWorkflowParams(workflow, mapping, {
      imageFilename: 'ctx_01.png',
      maskFilename: 'mask_01.png',
      prompt: 'vintage brass lamp',
      negativePrompt: 'lowres',
      seed: 12345,
      steps: 30,
      cfg: 4.5,
      denoise: 0.78,
    });

    expect((injected['12'].inputs as Record<string, unknown>).image).toBe('ctx_01.png');
    expect((injected['15'].inputs as Record<string, unknown>).image).toBe('mask_01.png');
    expect((injected['6'].inputs as Record<string, unknown>).text).toBe('vintage brass lamp');
    expect((injected['3'].inputs as Record<string, unknown>).seed).toBe(12345);
    expect((injected['3'].inputs as Record<string, unknown>).denoise).toBe(0.78);
    // 确认原模板未被原地篡改
    expect((workflow['12'].inputs as Record<string, unknown>).image).toBe('ps_context.png');
  });
});

describe('云端与本地 Provider 协议解析 (Mock Fetch)', () => {
  it('NanoBananaProvider 原生 Gemini 协议正确解析 inlineData 图像', async () => {
    const dummyPng = makeDummyPng();
    const dummyB64 = uint8ToBase64(dummyPng);

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { mimeType: 'image/png', data: dummyB64 } }],
            },
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new NanoBananaProvider({
      ...DEFAULT_PROVIDERS_CONFIG.nanoBanana,
      apiKey: 'test-key',
    });

    const results = await provider.generate({
      mode: 'inpaint',
      prompt: 'add a brass lamp',
      contextImagePng: dummyPng,
      maskImagePng: dummyPng,
      highlightedOverlayPng: dummyPng,
      width: 8,
      height: 8,
      count: 2,
      strength: 0.85,
    });

    expect(results).toHaveLength(2);
    expect(results[0].pngBytes.length).toBe(dummyPng.length);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it('OpenAIImageProvider 正确调用 /v1/images/edits 并解析 b64_json', async () => {
    const dummyPng = makeDummyPng();
    const dummyB64 = uint8ToBase64(dummyPng);

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{ b64_json: dummyB64 }, { b64_json: dummyB64 }],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIImageProvider({
      ...DEFAULT_PROVIDERS_CONFIG.openaiImage,
      apiKey: 'sk-test',
    });

    const results = await provider.generate({
      mode: 'inpaint',
      prompt: 'replace with wood table',
      contextImagePng: dummyPng,
      maskImagePng: dummyPng,
      width: 8,
      height: 8,
      count: 2,
      strength: 0.8,
    });

    expect(results).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/images/edits',
      expect.objectContaining({ method: 'POST' })
    );
    vi.unstubAllGlobals();
  });

  it('SDWebUIProvider 正确调用 /sdapi/v1/img2img 并返回多张结果', async () => {
    const dummyPng = makeDummyPng();
    const dummyB64 = uint8ToBase64(dummyPng);

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/sdapi/v1/img2img')) {
        return {
          ok: true,
          json: async () => ({
            images: [dummyB64, dummyB64],
            info: JSON.stringify({ seed: 777 }),
          }),
        };
      }
      return { ok: true, json: async () => ({ progress: 0.5 }) };
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new SDWebUIProvider(DEFAULT_PROVIDERS_CONFIG.sdWebui);
    const results = await provider.generate({
      mode: 'inpaint',
      prompt: 'golden hour sunlight',
      contextImagePng: dummyPng,
      maskImagePng: dummyPng,
      width: 8,
      height: 8,
      count: 2,
      strength: 0.75,
    });

    expect(results).toHaveLength(2);
    expect(results[0].seed).toBe(777);
    expect(results[1].seed).toBe(778);
    vi.unstubAllGlobals();
  });

  it('extractAndSortModels 兼容 OpenAI 与 Gemini 模型格式并将图像模型置顶', () => {
    const openaiList = extractAndSortModels({
      data: [{ id: 'gpt-4o' }, { id: 'nano-banana-pro' }, { id: 'gpt-image-1' }],
    });
    expect(openaiList[0]).toBe('gpt-image-1');
    expect(openaiList[1]).toBe('nano-banana-pro');
    expect(openaiList[2]).toBe('gpt-4o');

    const geminiList = extractAndSortModels({
      models: [{ name: 'models/gemini-2.5-pro' }, { name: 'models/gemini-2.5-flash-image' }],
    });
    expect(geminiList[0]).toBe('gemini-2.5-flash-image');
    expect(geminiList[1]).toBe('gemini-2.5-pro');
  });

  it('NanoBananaProvider 完整支持 EvoLink 文件上传 + 异步任务提交 + 轮询完成', async () => {
    const dummyPng = makeDummyPng();
    let capturedPrompt = '';

    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('files-api.evolink.ai')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: { file_url: 'https://files.evolink.ai/tmp/uploaded.png' },
          }),
        };
      }
      if (url.includes('/v1/images/generations')) {
        const parsed = JSON.parse(String(init?.body || '{}'));
        capturedPrompt = parsed.prompt;
        expect(parsed.seed).toBe(0);
        return {
          ok: true,
          json: async () => ({ id: 'task-123', status: 'processing' }),
        };
      }
      if (url.includes('/v1/tasks/task-123')) {
        return {
          ok: true,
          json: async () => ({
            id: 'task-123',
            status: 'completed',
            progress: 100,
            results: ['https://cdn.evolink.ai/out/result.png'],
          }),
        };
      }
      if (url.includes('cdn.evolink.ai')) {
        return {
          ok: true,
          headers: new Headers({ 'content-type': 'image/png' }),
          arrayBuffer: async () => dummyPng.buffer,
        };
      }
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new NanoBananaProvider({
      ...DEFAULT_PROVIDERS_CONFIG.nanoBanana,
      baseUrl: 'https://api.evolink.ai',
      apiKey: 'sk-mock',
      model: 'gemini-nano-banana-3',
      protocol: 'evolink-async',
    });

    // 局部重绘 + 空提示词 -> 自动按清除指令执行
    const results = await provider.generate({
      mode: 'inpaint',
      prompt: '',
      contextImagePng: dummyPng,
      highlightedOverlayPng: dummyPng,
      width: 512,
      height: 512,
      count: 1,
      seed: 0,
      strength: 0.85,
    });

    expect(results).toHaveLength(1);
    expect(results[0].seed).toBeUndefined();
    expect(capturedPrompt.toLowerCase()).toContain('remove the object');
    vi.unstubAllGlobals();
  });

  it('getBuiltinComfyWorkflow 无选区全图编辑时不引用 ps_mask.png 且使用 VAEEncode', () => {
    for (const preset of ['flux-fill-inpaint', 'sdxl-inpaint'] as const) {
      const { workflow, mapping } = getBuiltinComfyWorkflow(preset, false);
      expect(mapping.maskNodeId).toBe('');
      expect(JSON.stringify(workflow)).not.toContain('ps_mask.png');
      expect((workflow['17'] as { class_type: string }).class_type).toBe('VAEEncode');
    }
  });

  it('OpenAIImageProvider 发送多参考图与本地高级参数 (Bug 09)', async () => {
    const dummyPng = makeDummyPng();
    const dummyB64 = uint8ToBase64(dummyPng);
    let capturedCloudForm: FormData | null = null;
    let capturedLocalForm: FormData | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (String(url).includes('cloud.example')) {
          capturedCloudForm = init?.body as FormData;
        } else {
          capturedLocalForm = init?.body as FormData;
        }
        return { ok: true, json: async () => ({ data: [{ b64_json: dummyB64 }] }) };
      })
    );

    const cloudProvider = new OpenAIImageProvider({
      ...DEFAULT_PROVIDERS_CONFIG.openaiImage,
      baseUrl: 'https://cloud.example',
      apiKey: 'sk-cloud',
      model: 'gpt-image-2',
    });
    await cloudProvider.generate({
      mode: 'img2img',
      prompt: 'studio light',
      negativePrompt: 'blurry',
      contextImagePng: dummyPng,
      referenceImagesPng: [
        new Uint8Array([255, 216, 255, 224]),
        new TextEncoder().encode('RIFF0000WEBP'),
      ],
      width: 512,
      height: 512,
      count: 1,
      strength: 0.7,
    });
    expect(capturedCloudForm).not.toBeNull();
    const files = capturedCloudForm!.getAll('image[]') as File[];
    expect(files.map((f) => [f.name, f.type])).toEqual([
      ['context.png', 'image/png'],
      ['reference_1.jpg', 'image/jpeg'],
      ['reference_2.webp', 'image/webp'],
    ]);
    expect(String(capturedCloudForm!.get('prompt'))).toContain('Avoid: blurry');

    const localProvider = new OpenAIImageProvider(
      {
        ...DEFAULT_PROVIDERS_CONFIG.localgenStudio,
        baseUrl: 'http://127.0.0.1:8788',
        apiKey: 'sk-localgen-m4',
        model: 'realvisxl-inpaint',
      },
      { id: 'localgen-studio', displayName: 'LocalGen Studio', isLocal: true }
    );
    await localProvider.generate({
      mode: 'img2img',
      prompt: 'cinematic',
      negativePrompt: 'watermark',
      contextImagePng: dummyPng,
      referenceImagesPng: [dummyPng],
      width: 512,
      height: 512,
      count: 1,
      strength: 0.65,
      seed: 12345,
    });
    expect(capturedLocalForm).not.toBeNull();
    expect(capturedLocalForm!.get('strength')).toBe('0.65');
    expect(capturedLocalForm!.get('seed')).toBe('12345');
    expect(capturedLocalForm!.get('negative_prompt')).toBe('watermark');
    expect(capturedLocalForm!.getAll('reference_images')).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it('ComfyUI downloads the saved result even if a preview node comes first', async () => {
    const png = makeDummyPng();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/upload/image')) return { ok: true, json: async () => ({ name: 'a.png' }) };
      if (url.endsWith('/prompt')) return { ok: true, json: async () => ({ prompt_id: 'p' }) };
      if (url.includes('/history/')) return {
        ok: true,
        json: async () => ({ p: { status: { completed: true }, outputs: {
          1: { images: [{ type: 'temp', filename: 'preview.png' }] },
          2: { images: [{ type: 'output', filename: 'saved.png' }] },
        } } }),
      };
      return { ok: true, arrayBuffer: async () => png.buffer };
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await new ComfyUIProvider(DEFAULT_PROVIDERS_CONFIG.comfyui).generate({
        mode: 'img2img', prompt: 'test', contextImagePng: png, width: 64, height: 64, count: 1, strength: 0.8,
      });
      expect(fetchMock.mock.calls.at(-1)?.[0]).toContain('filename=saved.png');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ComfyUIProvider 遇到 execution_error 时立即失败报错不傻等超时 (Bug 10)', async () => {
    const dummyPng = makeDummyPng();
    let historyCalls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        const u = String(url);
        if (u.includes('/upload/image')) {
          return { ok: true, json: async () => ({ name: 'ps_ctx.png' }) };
        }
        if (u.includes('/prompt')) {
          return { ok: true, json: async () => ({ prompt_id: 'pid-err-1' }) };
        }
        if (u.includes('/history/pid-err-1')) {
          historyCalls++;
          return {
            ok: true,
            json: async () => ({
              'pid-err-1': {
                status: {
                  status_str: 'error',
                  completed: false,
                  messages: [
                    [
                      'execution_error',
                      { node_type: 'CheckpointLoaderSimple', exception_message: 'Model file missing' },
                    ],
                  ],
                },
                outputs: {},
              },
            }),
          };
        }
        return { ok: false, status: 404, text: async () => 'not found' };
      })
    );

    const provider = new ComfyUIProvider(DEFAULT_PROVIDERS_CONFIG.comfyui);
    await expect(
      provider.generate({
        mode: 'img2img',
        prompt: 'test',
        contextImagePng: dummyPng,
        width: 512,
        height: 512,
        count: 1,
        strength: 0.8,
      })
    ).rejects.toThrow('Model file missing');
    expect(historyCalls).toBe(1);
    vi.unstubAllGlobals();
  });
});
