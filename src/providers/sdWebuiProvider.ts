import { base64ToUint8, uint8ToBase64 } from '../imaging/pngCodec';
import type { GeneratedImageResult, GenerationInput } from '../types/generation';
import type {
  IImageProvider,
  ProviderHealthResult,
  SDWebUIConfig,
} from '../types/provider';
import { normalizeBaseUrl } from './utils';

/**
 * 本地 Stable Diffusion WebUI (AUTOMATIC1111 / Forge) 适配器
 * 通过 /sdapi/v1/img2img 实现局部重绘、扩图与全图编辑，并轮询 /sdapi/v1/progress
 */
export class SDWebUIProvider implements IImageProvider {
  readonly id = 'sd-webui' as const;
  readonly displayName = '本地 SD WebUI / Forge';
  readonly isLocal = true;

  constructor(private readonly config: SDWebUIConfig) {}

  async testConnection(): Promise<ProviderHealthResult> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl || 'http://127.0.0.1:7860');
    const start = Date.now();
    try {
      const res = await fetch(`${baseUrl}/sdapi/v1/sd-models`);
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        return {
          ok: false,
          latencyMs,
          message: `SD WebUI 响应异常 (HTTP ${res.status})，请确认已开启 --api 启动参数`,
        };
      }
      const models = (await res.json()) as Array<{ title?: string; model_name?: string }>;
      const availableModels = models
        .map((m) => m.title || m.model_name || '')
        .filter(Boolean);

      return {
        ok: true,
        latencyMs,
        availableModels,
        message: `已连接 SD WebUI，检测到 ${availableModels.length} 个本地模型 (${latencyMs}ms)`,
      };
    } catch (err) {
      return {
        ok: false,
        message: `无法连接 SD WebUI (${baseUrl}): ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async generate(input: GenerationInput): Promise<GeneratedImageResult[]> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl || 'http://127.0.0.1:7860');
    const batchSize = Math.max(1, Math.min(4, input.count));

    const prompt =
      input.mode === 'remove'
        ? 'clean natural background, seamless texture, photorealistic'
        : input.prompt.trim();

    const payload: Record<string, unknown> = {
      init_images: [`data:image/png;base64,${uint8ToBase64(input.contextImagePng)}`],
      prompt,
      negative_prompt:
        input.negativePrompt ?? 'ugly, blurry, watermark, lowres, bad anatomy, artifacts',
      width: input.width,
      height: input.height,
      batch_size: batchSize,
      n_iter: 1,
      steps: this.config.steps || 25,
      cfg_scale: this.config.cfgScale || 7,
      sampler_name: this.config.samplerName || 'DPM++ 2M Karras',
      denoising_strength: input.strength,
      seed: typeof input.seed === 'number' && input.seed >= 0 ? input.seed : -1,
      override_settings: this.config.checkpoint.trim()
        ? { sd_model_checkpoint: this.config.checkpoint.trim() }
        : undefined,
    };

    if (input.maskImagePng) {
      payload.mask = `data:image/png;base64,${uint8ToBase64(input.maskImagePng)}`;
      payload.mask_blur = this.config.maskBlur ?? 8;
      payload.inpainting_fill = this.config.inpaintingFill ?? 1;
      payload.inpaint_full_res = false;
      payload.inpainting_mask_invert = 0; // 0 = 重绘白色区域
    }

    input.onProgress?.({
      percent: 10,
      stage: '已提交至本地 SD WebUI',
      detail: `批量生成 ${batchSize} 张`,
    });

    // 开启后台进度轮询
    let polling = true;
    const pollLoop = (async () => {
      while (polling && !input.signal?.aborted) {
        await new Promise((r) => setTimeout(r, 700));
        if (!polling) break;
        try {
          const progRes = await fetch(`${baseUrl}/sdapi/v1/progress?skip_current_image=true`);
          if (progRes.ok) {
            const prog = (await progRes.json()) as { progress?: number };
            if (typeof prog.progress === 'number' && prog.progress > 0) {
              input.onProgress?.({
                percent: Math.min(95, Math.round(10 + prog.progress * 85)),
                stage: 'SD WebUI 正在采样推理',
                detail: `${Math.round(prog.progress * 100)}%`,
              });
            }
          }
        } catch {
          // 轮询失败不影响主请求
        }
      }
    })();

    try {
      const res = await fetch(`${baseUrl}/sdapi/v1/img2img`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: input.signal,
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`SD WebUI 接口错误 (HTTP ${res.status}): ${text.slice(0, 220)}`);
      }

      const json = (await res.json()) as {
        images?: string[];
        info?: string;
      };

      const images = json.images ?? [];
      if (images.length === 0) {
        throw new Error('SD WebUI 未返回有效图像');
      }

      let baseSeed: number | undefined;
      if (json.info) {
        try {
          const parsedInfo = JSON.parse(json.info) as { seed?: number };
          baseSeed = parsedInfo.seed;
        } catch {
          // 忽略 info 解析异常
        }
      }

      input.onProgress?.({ percent: 100, stage: 'SD WebUI 生成完成' });

      return images.slice(0, batchSize).map((b64, idx) => ({
        pngBytes: base64ToUint8(b64),
        mimeType: 'image/png',
        seed: baseSeed !== undefined ? baseSeed + idx : undefined,
      }));
    } finally {
      polling = false;
      void pollLoop;
    }
  }
}
