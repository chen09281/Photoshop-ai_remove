import { grayscaleMaskToOpenAIEditMaskPng } from '../imaging/maskProcessor';
import { base64ToUint8, decodePngToRgba, imageMimeType } from '../imaging/pngCodec';
import type { GeneratedImageResult, GenerationInput } from '../types/generation';
import type {
  IImageProvider,
  OpenAIImageConfig,
  ProviderHealthResult,
  ProviderKind,
} from '../types/provider';
import { extractAndSortModels, normalizeBaseUrl, parseCustomHeaders } from './utils';

/**
 * Image2 / OpenAI Images 兼容适配器
 * 同时复用为 LocalGen Studio (Mac 本地 App) 适配器，支持标准 /v1/images/edits 与 /v1/models
 */
export class OpenAIImageProvider implements IImageProvider {
  readonly id: ProviderKind;
  readonly displayName: string;
  readonly isLocal: boolean;

  constructor(
    private readonly config: OpenAIImageConfig,
    meta?: { id?: ProviderKind; displayName?: string; isLocal?: boolean }
  ) {
    this.id = meta?.id ?? 'openai-image';
    this.displayName = meta?.displayName ?? 'Image2 / OpenAI 兼容';
    this.isLocal = meta?.isLocal ?? false;
  }

  async testConnection(): Promise<ProviderHealthResult> {
    const cleanKey = this.config.apiKey.replace(/\s+/g, '');
    if (!cleanKey) {
      return { ok: false, message: '请先填写 API Key' };
    }
    const start = Date.now();
    const baseUrl = normalizeBaseUrl(this.config.baseUrl || 'https://api.openai.com');

    try {
      const res = await fetch(`${baseUrl}/v1/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cleanKey}`,
          ...parseCustomHeaders(this.config.customHeadersJson),
        },
      });
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        const err = await res.text();
        return {
          ok: false,
          latencyMs,
          message: `连接失败 (HTTP ${res.status}): ${err.slice(0, 140)}`,
        };
      }
      let availableModels: string[] = [];
      try {
        const json = await res.json();
        availableModels = extractAndSortModels(json);
      } catch {
        // 忽略非 JSON 响应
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
      throw new Error('Image2 / OpenAI 兼容引擎尚未配置 API Key');
    }

    const baseUrl = normalizeBaseUrl(this.config.baseUrl || 'https://api.openai.com');
    const url = `${baseUrl}/v1/images/edits`;
    const model = this.config.model.trim() || 'gpt-image-1';
    const count = Math.max(1, Math.min(4, input.count));

    input.onProgress?.({
      percent: 15,
      stage: `正在调用 ${model} 图像编辑接口`,
      detail: `请求 ${count} 张变体`,
    });

    const form = new FormData();
    form.append('model', model);
    form.append('n', String(count));
    if (this.config.quality && this.config.quality !== 'auto') {
      form.append('quality', this.config.quality);
    }

    // 按选区比例指定标准尺寸，避免云端生成冗余超高分辨率拖慢推理与下载
    const ratio = input.height > 0 ? input.width / input.height : 1;
    const sizeStr =
      ratio > 1.2 ? '1536x1024' : ratio < 0.82 ? '1024x1536' : '1024x1024';
    form.append('size', sizeStr);

    const isRemoval = input.mode === 'remove' || (input.mode === 'inpaint' && !input.prompt.trim());
    const negPrompt = input.negativePrompt?.trim();
    const basePrompt = isRemoval
      ? 'Inpaint and fill ONLY the transparent erased hole seamlessly with clean continuous surrounding background texture, surface, lighting, and natural grain. Do NOT draw back any removed object or dark shape. Keep all non-transparent pixels 100% identical.'
      : input.maskImagePng
        ? `Inpaint and fill ONLY the transparent erased region according to this description: "${input.prompt.trim()}". Blend lighting, shadows, and perspective naturally with the surrounding image while keeping all non-transparent pixels 100% identical.`
        : input.prompt.trim() || 'Enhance and blend naturally with the surrounding image.';
    const effectivePrompt =
      !this.isLocal && negPrompt ? `${basePrompt} Avoid: ${negPrompt}.` : basePrompt;
    form.append('prompt', effectivePrompt);

    // 透传本地引擎支持的高级参数（重绘强度、随机种子、负向提示词）
    if (this.isLocal) {
      const lama = model === 'lama-cleaner';
      const qwen = model.startsWith('qwen-image-edit');
      if ((lama || qwen) && input.referenceImagesPng?.length) {
        throw new Error('当前本地模型不支持参考图，请移除参考图或切换至 SDXL / RealVisXL Inpaint。');
      }
      if (!lama && !qwen && Number.isFinite(input.strength)) {
        form.append('strength', String(input.strength));
      }
      if (!lama && typeof input.seed === 'number' && Number.isFinite(input.seed) && input.seed >= 0) {
        form.append('seed', String(Math.floor(input.seed)));
      }
      if (!lama && negPrompt) {
        form.append('negative_prompt', negPrompt);
      }
    }

    // 对局部重绘/智能移除：发送已将选区挖空为透明的图像，防止 gpt-image-1/2 被原物体视觉先验牵引
    const sourcePng =
      input.erasedContextPng && (isRemoval || input.mode === 'inpaint' || input.mode === 'outpaint')
        ? input.erasedContextPng
        : input.contextImagePng;
    const imgBlob = new Blob([new Uint8Array(sourcePng)], { type: 'image/png' });
    const refs = input.referenceImagesPng ?? [];
    const multiImage = !this.isLocal && refs.length > 0;
    form.append(multiImage ? 'image[]' : 'image', imgBlob, 'context.png');
    refs.forEach((refBytes, idx) => {
      const type = imageMimeType(refBytes);
      const extension = type === 'image/jpeg' ? 'jpg' : type.slice(6);
      const refBlob = new Blob([new Uint8Array(refBytes)], { type });
      form.append(multiImage ? 'image[]' : 'reference_images', refBlob, 'reference_' + (idx + 1) + '.' + extension);
    });

    // 若存在蒙版，转为 OpenAI 规范的透明通道蒙版（alpha=0 为重绘区）
    if (input.maskImagePng) {
      const decoded = decodePngToRgba(input.maskImagePng);
      const gray = new Uint8Array(decoded.width * decoded.height);
      for (let i = 0; i < gray.length; i++) {
        gray[i] = decoded.rgba[i * 4];
      }
      const openAiMaskPng = grayscaleMaskToOpenAIEditMaskPng(
        gray,
        decoded.width,
        decoded.height
      );
      const maskBlob = new Blob([new Uint8Array(openAiMaskPng)], { type: 'image/png' });
      form.append('mask', maskBlob, 'mask.png');
    }

    const startedAt = Date.now();
    const timer = setInterval(() => {
      const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
      input.onProgress?.({
        percent: Math.min(72, 18 + elapsedSec * 2),
        stage: `等待 ${model} 云端生成中...`,
        detail: `已等待 ${elapsedSec}s`,
      });
    }, 1000);

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cleanKey}`,
          ...parseCustomHeaders(this.config.customHeadersJson),
        },
        body: form,
        signal: input.signal,
      });
    } finally {
      clearInterval(timer);
    }

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Image2 / OpenAI 接口错误 (HTTP ${res.status}): ${errText.slice(0, 240)}`);
    }

    input.onProgress?.({ percent: 75, stage: '正在解析返回图像' });

    const json = (await res.json()) as {
      data?: Array<{ b64_json?: string; url?: string; seed?: number }>;
    };

    const items = json.data ?? [];
    if (items.length === 0) {
      throw new Error('接口未返回任何图像结果');
    }

    const results: GeneratedImageResult[] = [];
    for (const item of items) {
      if (item.b64_json) {
        results.push({
          pngBytes: base64ToUint8(item.b64_json),
          mimeType: 'image/png',
          seed: item.seed,
        });
      } else if (item.url) {
        const imgRes = await fetch(item.url, { signal: input.signal });
        if (!imgRes.ok) {
          throw new Error(`下载生成结果失败 (HTTP ${imgRes.status})`);
        }
        results.push({
          pngBytes: new Uint8Array(await imgRes.arrayBuffer()),
          seed: item.seed,
          mimeType: imgRes.headers.get('content-type') || 'image/png',
        });
      }
    }

    input.onProgress?.({ percent: 100, stage: '生成完成' });
    return results;
  }
}
