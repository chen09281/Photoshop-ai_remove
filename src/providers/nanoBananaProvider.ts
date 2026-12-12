import { base64ToUint8, uint8ToBase64, imageMimeType, pngBytesToDataUrl } from '../imaging/pngCodec';
import type { GeneratedImageResult, GenerationInput, GenerationMode } from '../types/generation';
import type {
  IImageProvider,
  NanoBananaConfig,
  ProviderHealthResult,
} from '../types/provider';
import { extractAndSortModels, normalizeBaseUrl, parseCustomHeaders } from './utils';

function buildNanoBananaInstruction(
  mode: GenerationMode,
  prompt: string,
  hasMask: boolean,
  hasReferences: boolean
): string {
  const refNote = hasReferences
    ? ' Reference image(s) are also provided—match their visual style, material, or subject as appropriate.'
    : '';

  if (mode === 'remove' || (mode === 'inpaint' && !prompt.trim())) {
    return (
      'You are an expert Photoshop retouching AI. Edit ONLY the region highlighted in translucent magenta in the second image (corresponding to the white area of the mask). ' +
      'Seamlessly remove the object inside that region and reconstruct the background naturally with consistent lighting, texture, perspective, and grain. ' +
      'Keep every pixel outside the highlighted region completely unchanged. Return ONLY the edited image.'
    );
  }

  if (mode === 'outpaint') {
    return (
      `You are an expert Photoshop Generative Expand AI. Extend and fill the highlighted/transparent region seamlessly based on the surrounding image context. ` +
      (prompt.trim() ? `User instruction: ${prompt.trim()}. ` : '') +
      'Match lighting, color grading, lens blur, and perspective seamlessly. Keep existing image areas untouched. Return ONLY the final image.' +
      refNote
    );
  }

  if (hasMask) {
    return (
      'You are an expert Photoshop Generative Fill AI. ' +
      'Image 1 is the original image crop. Image 2 shows the target edit region highlighted in translucent magenta. ' +
      `Edit ONLY inside that highlighted region according to this instruction: "${prompt.trim()}". ` +
      'Keep everything outside the highlighted region 100% identical to Image 1 (same pixels, lighting, framing). ' +
      'Ensure seamless edges, realistic shadows, and matching color temperature. Return ONLY the edited image.' +
      refNote
    );
  }

  return (
    `You are an expert Photoshop AI photo editor. Edit the provided image according to this instruction: "${prompt.trim()}". ` +
    'Preserve original composition unless asked to change it, and produce photorealistic high-resolution output. Return ONLY the edited image.' +
    refNote
  );
}

function computeNearestAspectRatio(width: number, height: number): string {
  const candidates: Array<{ label: string; ratio: number }> = [
    { label: '1:1', ratio: 1 },
    { label: '4:3', ratio: 4 / 3 },
    { label: '3:4', ratio: 3 / 4 },
    { label: '16:9', ratio: 16 / 9 },
    { label: '9:16', ratio: 9 / 16 },
    { label: '3:2', ratio: 3 / 2 },
    { label: '2:3', ratio: 2 / 3 },
  ];
  const target = height > 0 ? width / height : 1;
  let best = candidates[0];
  let minDiff = Math.abs(target - best.ratio);
  for (const c of candidates.slice(1)) {
    const diff = Math.abs(target - c.ratio);
    if (diff < minDiff) {
      minDiff = diff;
      best = c;
    }
  }
  return best.label;
}

export class NanoBananaProvider implements IImageProvider {
  readonly id = 'nano-banana' as const;
  readonly displayName = 'Nano Banana (Gemini Image)';
  readonly isLocal = false;

  constructor(private readonly config: NanoBananaConfig) {}

  async testConnection(): Promise<ProviderHealthResult> {
    const cleanKey = this.config.apiKey.replace(/\s+/g, '');
    if (!cleanKey) {
      return { ok: false, message: '请先填写 API Key' };
    }
    const start = Date.now();
    const baseUrl = normalizeBaseUrl(
      this.config.baseUrl || 'https://generativelanguage.googleapis.com'
    );
    const customHeaders = parseCustomHeaders(this.config.customHeadersJson);

    try {
      const url =
        this.config.protocol === 'gemini-native'
          ? `${baseUrl}/v1beta/models?key=${encodeURIComponent(cleanKey)}`
          : `${baseUrl}/v1/models`;

      const headers: Record<string, string> = { ...customHeaders };
      if (this.config.protocol !== 'gemini-native') {
        headers.Authorization = `Bearer ${cleanKey}`;
      }

      const res = await fetch(url, { method: 'GET', headers });
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        const text = await res.text();
        return {
          ok: false,
          latencyMs,
          message: `连接失败 (HTTP ${res.status}): ${text.slice(0, 140)}`,
        };
      }
      let availableModels: string[] = [];
      try {
        const json = await res.json();
        availableModels = extractAndSortModels(json);
      } catch {
        // 部分中转站可能返回非标准 JSON，不影响连通状态
      }
      return {
        ok: true,
        latencyMs,
        availableModels,
        message:
          availableModels.length > 0
            ? `连接成功，获取到 ${availableModels.length} 个可用模型 (${latencyMs}ms)`
            : `连接成功 (${latencyMs}ms)`,
      };
    } catch (err) {
      return {
        ok: false,
        message: `网络请求异常: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async generate(input: GenerationInput): Promise<GeneratedImageResult[]> {
    const cleanKey = this.config.apiKey.replace(/\s+/g, '');
    if (!cleanKey) {
      throw new Error('Nano Banana 尚未配置 API Key，请先前往设置面板填写。');
    }

    const total = Math.max(1, Math.min(4, input.count));
    const results: GeneratedImageResult[] = [];

    input.onProgress?.({
      percent: 10,
      stage: '正在请求 Nano Banana 引擎',
      detail: `并发生成 ${total} 张候选变体`,
    });

    const tasks = Array.from({ length: total }, (_, idx) =>
      this.generateSingle(input, idx).then((img) => {
        results.push(img);
        const done = results.length;
        input.onProgress?.({
          percent: Math.round(15 + (done / total) * 80),
          stage: `已完成 ${done}/${total} 张变体`,
        });
        return img;
      })
    );

    const settled = await Promise.all(tasks);
    input.onProgress?.({ percent: 100, stage: '生成完成' });
    return settled;
  }

  private async generateSingle(
    input: GenerationInput,
    variationIndex: number
  ): Promise<GeneratedImageResult> {
    const isEvoLinkHost = this.config.baseUrl.toLowerCase().includes('evolink.ai');
    if (
      this.config.protocol === 'evolink-async' ||
      (this.config.protocol === 'openai-chat-compat' && isEvoLinkHost)
    ) {
      return this.generateViaEvoLinkAsync(input, variationIndex);
    }
    if (this.config.protocol === 'openai-chat-compat') {
      return this.generateViaOpenAIChatCompat(input, variationIndex);
    }
    return this.generateViaGeminiNative(input, variationIndex);
  }

  /**
   * 适配 EvoLink.AI 及同类异步 /v1/images/generations 协议：
   * 1. 通过 files-api.evolink.ai/api/v1/files/upload/base64 上传画布与选区图拿到公网 URL
   * 2. POST {baseUrl}/v1/images/generations 提交任务
   * 3. 若返回异步任务 id 则轮询 GET {baseUrl}/v1/tasks/{id}，若同步返回 data[] 则直接解析
   */
  private async generateViaEvoLinkAsync(
    input: GenerationInput,
    variationIndex: number
  ): Promise<GeneratedImageResult> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl || 'https://api.evolink.ai');
    const apiKey = this.config.apiKey.replace(/\s+/g, '');
    const customHeaders = parseCustomHeaders(this.config.customHeadersJson);
    const model = this.config.model.trim() || 'gemini-nano-banana-3';

    const instruction = buildNanoBananaInstruction(
      input.mode,
      input.prompt,
      Boolean(input.maskImagePng),
      Boolean(input.referenceImagesPng?.length)
    );

    // 1. 准备并上传图片：移除模式下优先发送选区挖空图，彻底消除原物体视觉残留
    const isRemoval = input.mode === 'remove' || (input.mode === 'inpaint' && !input.prompt.trim());
    const primaryPng = isRemoval && input.erasedContextPng ? input.erasedContextPng : input.contextImagePng;
    const imagesToUpload: Uint8Array[] = [primaryPng];
    if (input.highlightedOverlayPng) {
      imagesToUpload.push(input.highlightedOverlayPng);
    } else if (input.maskImagePng) {
      imagesToUpload.push(input.maskImagePng);
    }
    for (const ref of input.referenceImagesPng ?? []) {
      imagesToUpload.push(ref);
    }

    input.onProgress?.({
      percent: 15,
      stage: `正在上传画布图像 (${imagesToUpload.length} 张)`,
    });

    const imageUrls: string[] = [];
    for (const png of imagesToUpload) {
      const uploadedUrl = await this.uploadToEvoLinkFiles(png, apiKey, customHeaders, input.signal);
      imageUrls.push(uploadedUrl);
    }

    // 2. 提交生成任务
    const aspectRatio = computeNearestAspectRatio(input.width, input.height);
    const requestedSeed = typeof input.seed === 'number' && Number.isSafeInteger(input.seed) && input.seed >= 0
      ? input.seed + variationIndex
      : undefined;
    const payload: Record<string, unknown> = {
      model,
      ...(requestedSeed !== undefined ? { seed: requestedSeed } : {}),
      prompt: instruction,
      image_urls: imageUrls,
      size: aspectRatio,
      n: 1,
    };

    const res = await fetch(`${baseUrl}/v1/images/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...customHeaders,
      },
      body: JSON.stringify(payload),
      signal: input.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`EvoLink 图像接口错误 (HTTP ${res.status}): ${errText.slice(0, 240)}`);
    }

    const json = (await res.json()) as {
      id?: string;
      task_id?: string;
      status?: string;
      results?: string[];
      seed?: number;
      data?: Array<{ url?: string; b64_json?: string; seed?: number }>;
    };

    // 异步服务可能忽略 seed，只展示服务端确认的值。
    const seed = json.data?.[0]?.seed ?? json.seed;

    // 情况 A：同步返回 data[]
    if (json.data && json.data.length > 0) {
      const first = json.data[0];
      if (first.b64_json) {
        return { pngBytes: base64ToUint8(first.b64_json), mimeType: 'image/png', seed };
      }
      if (first.url) {
        return this.resolveImageUrlOrDataUrl(first.url, seed, input.signal);
      }
    }

    // 情况 B：同步直接返回 results[]
    if (json.results && json.results.length > 0) {
      return this.resolveImageUrlOrDataUrl(json.results[0], seed, input.signal);
    }

    // 情况 C：异步任务 -> 轮询 /v1/tasks/{taskId}
    const taskId = json.id || json.task_id;
    if (!taskId) {
      throw new Error('EvoLink 接口未返回有效的任务 ID 或图像结果');
    }

    const deadline = Date.now() + 4 * 60 * 1000;
    while (Date.now() < deadline) {
      if (input.signal?.aborted) {
        throw new Error('任务已取消');
      }

      const pollRes = await fetch(`${baseUrl}/v1/tasks/${encodeURIComponent(taskId)}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          ...customHeaders,
        },
        signal: input.signal,
      });

      if (pollRes.ok) {
        const task = (await pollRes.json()) as {
          status?: string;
          progress?: number;
          seed?: number;
          results?: string[];
          error?: { message?: string } | string;
        };

        if (typeof task.progress === 'number') {
          input.onProgress?.({
            percent: Math.min(92, Math.max(25, Math.round(task.progress))),
            stage: `云端生成中 (${task.status ?? 'processing'})`,
            detail: `${Math.round(task.progress)}%`,
          });
        }

        if (task.status === 'completed' || task.status === 'succeeded') {
          const resultUrl = task.results?.[0];
          if (!resultUrl) {
            throw new Error('云端任务已完成但未返回图像地址');
          }
          return this.resolveImageUrlOrDataUrl(resultUrl, task.seed ?? seed, input.signal);
        }

        if (task.status === 'failed' || task.status === 'error') {
          const errMsg =
            typeof task.error === 'string'
              ? task.error
              : task.error?.message || '云端生成任务失败';
          throw new Error(`EvoLink 任务失败: ${errMsg}`);
        }
      }

      await new Promise((r) => setTimeout(r, 1500));
    }

    throw new Error('等待 EvoLink 云端生成超时');
  }

  private async uploadToEvoLinkFiles(
    pngBytes: Uint8Array,
    apiKey: string,
    customHeaders: Record<string, string>,
    signal?: AbortSignal
  ): Promise<string> {
    const res = await fetch('https://files-api.evolink.ai/api/v1/files/upload/base64', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...customHeaders,
      },
      body: JSON.stringify({
        base64_data: pngBytesToDataUrl(pngBytes, imageMimeType(pngBytes)),
      }),
      signal,
    });

    if (!res.ok) {
      const err = await res.text();
      throw new Error(`上传图像至 EvoLink 文件服务失败 (HTTP ${res.status}): ${err.slice(0, 180)}`);
    }

    const json = (await res.json()) as {
      data?: { file_url?: string; download_url?: string };
      file_url?: string;
    };
    const fileUrl = json.data?.file_url || json.data?.download_url || json.file_url;
    if (!fileUrl) {
      throw new Error('EvoLink 文件上传成功但未返回 file_url');
    }
    return fileUrl;
  }

  private async generateViaGeminiNative(
    input: GenerationInput,
    variationIndex: number
  ): Promise<GeneratedImageResult> {
    const baseUrl = normalizeBaseUrl(
      this.config.baseUrl || 'https://generativelanguage.googleapis.com'
    );
    const model = this.config.model.trim() || 'gemini-2.5-flash-image';
    const cleanKey = this.config.apiKey.replace(/\s+/g, '');
    const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cleanKey)}`;

    const instruction = buildNanoBananaInstruction(
      input.mode,
      input.prompt,
      Boolean(input.maskImagePng),
      Boolean(input.referenceImagesPng?.length)
    );

    const parts: Array<Record<string, unknown>> = [
      { text: instruction },
      {
        inlineData: {
          mimeType: 'image/png',
          data: uint8ToBase64(input.contextImagePng),
        },
      },
    ];

    if (input.highlightedOverlayPng) {
      parts.push({
        inlineData: {
          mimeType: 'image/png',
          data: uint8ToBase64(input.highlightedOverlayPng),
        },
      });
    } else if (input.maskImagePng) {
      parts.push({
        inlineData: {
          mimeType: 'image/png',
          data: uint8ToBase64(input.maskImagePng),
        },
      });
    }

    for (const refPng of input.referenceImagesPng ?? []) {
      parts.push({
        inlineData: {
          mimeType: imageMimeType(refPng),
          data: uint8ToBase64(refPng),
        },
      });
    }

    const seed =
      typeof input.seed === 'number' && input.seed >= 0
        ? input.seed + variationIndex
        : undefined;

    const body: Record<string, unknown> = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
        ...(seed !== undefined ? { seed } : {}),
      },
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...parseCustomHeaders(this.config.customHeadersJson),
      },
      body: JSON.stringify(body),
      signal: input.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Nano Banana 接口错误 (HTTP ${res.status}): ${errText.slice(0, 240)}`);
    }

    const json = (await res.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            inlineData?: { data?: string; mimeType?: string };
            inline_data?: { data?: string; mime_type?: string };
            text?: string;
          }>;
        };
      }>;
    };

    const responseParts = json.candidates?.[0]?.content?.parts ?? [];
    for (const part of responseParts) {
      const data = part.inlineData?.data ?? part.inline_data?.data;
      const mimeType = part.inlineData?.mimeType ?? part.inline_data?.mime_type ?? 'image/png';
      if (data) {
        return {
          pngBytes: base64ToUint8(data),
          mimeType,
          seed,
        };
      }
    }

    const fallbackText = responseParts.map((p) => p.text).filter(Boolean).join(' ');
    throw new Error(
      `Nano Banana 未返回图像数据${fallbackText ? `，模型回复：${fallbackText.slice(0, 160)}` : ''}`
    );
  }

  /**
   * 兼容第三方中转站的 OpenAI Chat Completions 多模态生图格式
   */
  private async generateViaOpenAIChatCompat(
    input: GenerationInput,
    variationIndex: number
  ): Promise<GeneratedImageResult> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl);
    if (!baseUrl) {
      throw new Error('OpenAI 中转模式下请填写 Base URL');
    }
    const model = this.config.model.trim() || 'nano-banana';
    const url = `${baseUrl}/v1/chat/completions`;

    const instruction = buildNanoBananaInstruction(
      input.mode,
      input.prompt,
      Boolean(input.maskImagePng),
      Boolean(input.referenceImagesPng?.length)
    );

    const content: Array<Record<string, unknown>> = [
      { type: 'text', text: instruction },
      {
        type: 'image_url',
        image_url: {
          url: `data:image/png;base64,${uint8ToBase64(input.contextImagePng)}`,
        },
      },
    ];

    if (input.highlightedOverlayPng) {
      content.push({
        type: 'image_url',
        image_url: {
          url: `data:image/png;base64,${uint8ToBase64(input.highlightedOverlayPng)}`,
        },
      });
    }

    for (const refPng of input.referenceImagesPng ?? []) {
      content.push({
        type: 'image_url',
        image_url: {
          url: pngBytesToDataUrl(refPng, imageMimeType(refPng)),
        },
      });
    }

    const seed =
      typeof input.seed === 'number' && input.seed >= 0
        ? input.seed + variationIndex
        : undefined;

    const cleanKey = this.config.apiKey.replace(/\s+/g, '');
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cleanKey}`,
        ...parseCustomHeaders(this.config.customHeadersJson),
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content }],
        ...(seed !== undefined ? { seed } : {}),
      }),
      signal: input.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`中转站接口错误 (HTTP ${res.status}): ${errText.slice(0, 240)}`);
    }

    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | Array<{ type?: string; image_url?: { url?: string } }>;
        };
      }>;
    };

    const msgContent = json.choices?.[0]?.message?.content;

    // 情况 1：结构化数组返回
    if (Array.isArray(msgContent)) {
      for (const item of msgContent) {
        const imgUrl = item.image_url?.url;
        if (imgUrl) {
          return this.resolveImageUrlOrDataUrl(imgUrl, seed, input.signal);
        }
      }
    }

    // 情况 2：Markdown 图片或 Data URL 字符串返回
    if (typeof msgContent === 'string') {
      const dataUrlMatch = msgContent.match(/data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+/);
      if (dataUrlMatch) {
        return {
          pngBytes: base64ToUint8(dataUrlMatch[0]),
          mimeType: 'image/png',
          seed,
        };
      }
      const mdUrlMatch = msgContent.match(/!\[[^\]]*\]\((https?:\/\/[^)]+)\)/);
      if (mdUrlMatch?.[1]) {
        return this.resolveImageUrlOrDataUrl(mdUrlMatch[1], seed, input.signal);
      }
    }

    throw new Error('中转站响应中未提取到有效图像数据');
  }

  private async resolveImageUrlOrDataUrl(
    url: string,
    seed: number | undefined,
    signal?: AbortSignal
  ): Promise<GeneratedImageResult> {
    if (url.startsWith('data:image/')) {
      return { pngBytes: base64ToUint8(url), mimeType: 'image/png', seed };
    }
    const imgRes = await fetch(url, { signal });
    if (!imgRes.ok) {
      throw new Error(`下载生成结果失败 (HTTP ${imgRes.status})`);
    }
    const buf = new Uint8Array(await imgRes.arrayBuffer());
    return {
      pngBytes: buf,
      mimeType: imgRes.headers.get('content-type') || 'image/png',
      seed,
    };
  }
}
