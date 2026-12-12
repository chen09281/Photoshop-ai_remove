import type { GeneratedImageResult, GenerationInput } from '../types/generation';
import type {
  ComfyUIConfig,
  ComfyUINodeMapping,
  IImageProvider,
  ProviderHealthResult,
} from '../types/provider';
import { normalizeBaseUrl } from './utils';

/**
 * 内置标准 SDXL / Flux Inpaint 工作流模板（API JSON 格式）
 * 用户也可在设置页导入任意自定义 ComfyUI API Workflow JSON 并调整节点映射
 */
export function getBuiltinComfyWorkflow(
  preset: 'flux-fill-inpaint' | 'sdxl-inpaint',
  hasMask = true
): { workflow: Record<string, Record<string, unknown>>; mapping: ComfyUINodeMapping } {
  const isFlux = preset === 'flux-fill-inpaint';
  const workflow: Record<string, Record<string, unknown>> = {
    '4': {
      class_type: 'CheckpointLoaderSimple',
      inputs: {
        ckpt_name: isFlux ? 'flux1-fill-dev.safetensors' : 'sd_xl_base_1.0.safetensors',
      },
    },
    '6': {
      class_type: 'CLIPTextEncode',
      inputs: { text: '', clip: ['4', 1] },
    },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: isFlux ? 'blurry, low quality, artifact' : 'ugly, blurry, watermark, lowres',
        clip: ['4', 1],
      },
    },
    '12': {
      class_type: 'LoadImage',
      inputs: { image: 'ps_context.png' },
    },
    '17': hasMask
      ? {
          class_type: 'VAEEncodeForInpaint',
          inputs: {
            pixels: ['12', 0],
            vae: ['4', 2],
            mask: ['16', 0],
            grow_mask_by: isFlux ? 6 : 8,
          },
        }
      : {
          class_type: 'VAEEncode',
          inputs: {
            pixels: ['12', 0],
            vae: ['4', 2],
          },
        },
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed: 42,
        steps: isFlux ? 24 : 28,
        cfg: isFlux ? 3.5 : 7.0,
        sampler_name: isFlux ? 'euler' : 'dpmpp_2m',
        scheduler: isFlux ? 'simple' : 'karras',
        denoise: isFlux ? 0.9 : 0.85,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['17', 0],
      },
    },
    '8': {
      class_type: 'VAEDecode',
      inputs: { samples: ['3', 0], vae: ['4', 2] },
    },
    '9': {
      class_type: 'SaveImage',
      inputs: { filename_prefix: 'ps_ai_genfill', images: ['8', 0] },
    },
  };

  if (hasMask) {
    workflow['15'] = {
      class_type: 'LoadImage',
      inputs: { image: 'ps_mask.png' },
    };
    workflow['16'] = {
      class_type: 'ImageToMask',
      inputs: { image: ['15', 0], channel: 'red' },
    };
  }

  return {
    mapping: {
      imageNodeId: '12',
      maskNodeId: hasMask ? '15' : '',
      positivePromptNodeId: '6',
      negativePromptNodeId: '7',
      samplerNodeId: '3',
    },
    workflow,
  };
}

/**
 * 将原图文件名、蒙版文件名、提示词与采样参数注入 ComfyUI API Workflow JSON
 */
export function injectComfyWorkflowParams(
  workflowTemplate: Record<string, Record<string, unknown>>,
  mapping: ComfyUINodeMapping,
  params: {
    imageFilename: string;
    maskFilename?: string;
    prompt: string;
    negativePrompt?: string;
    seed: number;
    steps: number;
    cfg: number;
    denoise: number;
  }
): Record<string, Record<string, unknown>> {
  const cloned = JSON.parse(JSON.stringify(workflowTemplate)) as Record<
    string,
    { inputs?: Record<string, unknown> }
  >;

  const setInput = (nodeId: string, key: string, value: unknown) => {
    const id = nodeId.trim();
    if (!id || !cloned[id]?.inputs) return;
    cloned[id].inputs![key] = value;
  };

  setInput(mapping.imageNodeId, 'image', params.imageFilename);
  if (params.maskFilename && mapping.maskNodeId.trim()) {
    setInput(mapping.maskNodeId, 'image', params.maskFilename);
  }
  setInput(mapping.positivePromptNodeId, 'text', params.prompt);
  if (params.negativePrompt !== undefined && mapping.negativePromptNodeId.trim()) {
    setInput(mapping.negativePromptNodeId, 'text', params.negativePrompt);
  }

  const samplerId = mapping.samplerNodeId.trim();
  if (samplerId && cloned[samplerId]?.inputs) {
    cloned[samplerId].inputs!.seed = params.seed;
    if ('steps' in cloned[samplerId].inputs!) cloned[samplerId].inputs!.steps = params.steps;
    if ('cfg' in cloned[samplerId].inputs!) cloned[samplerId].inputs!.cfg = params.cfg;
    if ('denoise' in cloned[samplerId].inputs!) cloned[samplerId].inputs!.denoise = params.denoise;
  }

  return cloned;
}

export class ComfyUIProvider implements IImageProvider {
  readonly id = 'comfyui' as const;
  readonly displayName = '本地 ComfyUI';
  readonly isLocal = true;

  constructor(private readonly config: ComfyUIConfig) {}

  async testConnection(): Promise<ProviderHealthResult> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl || 'http://127.0.0.1:8188');
    const start = Date.now();
    try {
      const res = await fetch(`${baseUrl}/system_stats`);
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        return { ok: false, latencyMs, message: `ComfyUI 响应异常 (HTTP ${res.status})` };
      }
      return { ok: true, latencyMs, message: `已连接本地 ComfyUI (${latencyMs}ms)` };
    } catch (err) {
      return {
        ok: false,
        message: `无法连接 ComfyUI (${baseUrl}): ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async generate(input: GenerationInput): Promise<GeneratedImageResult[]> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl || 'http://127.0.0.1:8188');
    const clientId = `ps_uxp_${Date.now()}_${Math.floor(Math.random() * 1e5)}`;

    input.onProgress?.({ percent: 5, stage: '正在上传画布与蒙版至 ComfyUI' });

    const imageFilename = await this.uploadImage(
      baseUrl,
      input.contextImagePng,
      `ps_ctx_${Date.now()}.png`,
      input.signal
    );

    let maskFilename: string | undefined;
    if (input.maskImagePng) {
      maskFilename = await this.uploadImage(
        baseUrl,
        input.maskImagePng,
        `ps_mask_${Date.now()}.png`,
        input.signal
      );
    }

    // 准备基础工作流与节点映射
    let baseWorkflow: Record<string, Record<string, unknown>>;
    let mapping: ComfyUINodeMapping;

    if (this.config.workflowPreset === 'custom' && this.config.customWorkflowJson.trim()) {
      try {
        baseWorkflow = JSON.parse(this.config.customWorkflowJson);
      } catch {
        throw new Error('自定义 ComfyUI Workflow JSON 格式无效，请检查设置。');
      }
      mapping = this.config.nodeMapping;
    } else {
      const builtin = getBuiltinComfyWorkflow(
        this.config.workflowPreset === 'sdxl-inpaint' ? 'sdxl-inpaint' : 'flux-fill-inpaint',
        Boolean(maskFilename)
      );
      baseWorkflow = builtin.workflow;
      mapping = builtin.mapping;
    }

    const total = Math.max(1, Math.min(4, input.count));
    const results: GeneratedImageResult[] = [];

    for (let i = 0; i < total; i++) {
      if (input.signal?.aborted) {
        throw new Error('任务已取消');
      }

      const seed =
        typeof input.seed === 'number' && input.seed >= 0
          ? input.seed + i
          : Math.floor(Math.random() * 2_147_483_647);

      const promptText =
        input.mode === 'remove'
          ? 'clean natural background, seamless texture, high quality photography'
          : input.prompt.trim();

      const workflow = injectComfyWorkflowParams(baseWorkflow, mapping, {
        imageFilename,
        maskFilename,
        prompt: promptText,
        negativePrompt: input.negativePrompt ?? 'blurry, low quality, artifact, watermark',
        seed,
        steps: this.config.steps || 24,
        cfg: this.config.cfg || 5.0,
        denoise: input.strength,
      });

      const promptId = await this.queuePrompt(baseUrl, workflow, clientId, input.signal);

      input.onProgress?.({
        percent: Math.round(10 + (i / total) * 85),
        stage: `ComfyUI 正在推理第 ${i + 1}/${total} 张`,
      });

      const outputFile = await this.waitForCompletion(
        baseUrl,
        promptId,
        clientId,
        (stepPercent) => {
          const overall = Math.round(10 + ((i + stepPercent / 100) / total) * 85);
          input.onProgress?.({
            percent: overall,
            stage: `ComfyUI 采样中 (${i + 1}/${total})`,
            detail: `${stepPercent}%`,
          });
        },
        input.signal
      );

      const pngBytes = await this.downloadOutputImage(baseUrl, outputFile, input.signal);
      results.push({ pngBytes, seed, mimeType: 'image/png' });
    }

    input.onProgress?.({ percent: 100, stage: 'ComfyUI 生成完成' });
    return results;
  }

  private async uploadImage(
    baseUrl: string,
    pngBytes: Uint8Array,
    filename: string,
    signal?: AbortSignal
  ): Promise<string> {
    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(pngBytes)], { type: 'image/png' }), filename);
    form.append('overwrite', 'true');

    const res = await fetch(`${baseUrl}/upload/image`, {
      method: 'POST',
      body: form,
      signal,
    });
    if (!res.ok) {
      throw new Error(`上传图像至 ComfyUI 失败 (HTTP ${res.status})`);
    }
    const json = (await res.json()) as { name?: string };
    return json.name || filename;
  }

  private async queuePrompt(
    baseUrl: string,
    workflow: Record<string, Record<string, unknown>>,
    clientId: string,
    signal?: AbortSignal
  ): Promise<string> {
    const res = await fetch(`${baseUrl}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: clientId }),
      signal,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`ComfyUI 提交任务失败 (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }
    const json = (await res.json()) as { prompt_id?: string };
    if (!json.prompt_id) {
      throw new Error('ComfyUI 未返回有效 prompt_id');
    }
    return json.prompt_id;
  }

  private async waitForCompletion(
    baseUrl: string,
    promptId: string,
    clientId: string,
    onStepProgress: (percent: number) => void,
    signal?: AbortSignal
  ): Promise<{ filename: string; subfolder: string; type: string }> {
    // 尝试开启 WebSocket 监听实时采样进度（若环境不支持 WS 则静默降级为纯轮询）
    let ws: WebSocket | null = null;
    let wsExecutionError: string | null = null;
    try {
      if (typeof WebSocket !== 'undefined') {
        const wsUrl = baseUrl.replace(/^http/, 'ws') + `/ws?clientId=${encodeURIComponent(clientId)}`;
        ws = new WebSocket(wsUrl);
        ws.onmessage = (evt) => {
          try {
            if (typeof evt.data !== 'string') return;
            const msg = JSON.parse(evt.data);
            if (msg.type === 'progress' && msg.data?.max > 0) {
              const pct = Math.min(99, Math.round((msg.data.value / msg.data.max) * 100));
              onStepProgress(pct);
            } else if (
              msg.type === 'execution_error' &&
              (!msg.data?.prompt_id || msg.data.prompt_id === promptId)
            ) {
              const nodeInfo = msg.data?.node_type ? `[${msg.data.node_type}] ` : '';
              wsExecutionError = `${nodeInfo}${msg.data?.exception_message || '工作流节点执行失败'}`;
            }
          } catch {
            // 忽略非 JSON 二进制预览帧
          }
        };
      }
    } catch {
      ws = null;
    }

    try {
      const deadline = Date.now() + 5 * 60 * 1000; // 最长等待 5 分钟
      while (Date.now() < deadline) {
        if (signal?.aborted) {
          throw new Error('任务已取消');
        }
        if (wsExecutionError) {
          throw new Error(`ComfyUI 执行失败: ${wsExecutionError}`);
        }

        const histRes = await fetch(`${baseUrl}/history/${encodeURIComponent(promptId)}`, { signal });
        if (histRes.ok) {
          const histJson = (await histRes.json()) as Record<
            string,
            {
              status?: {
                status_str?: string;
                completed?: boolean;
                messages?: Array<[string, Record<string, unknown>?]>;
              };
              outputs?: Record<
                string,
                { images?: Array<{ filename: string; subfolder: string; type: string }> }
              >;
            }
          >;
          const record = histJson[promptId];
          if (record?.status) {
            const errMsgEntry = record.status.messages?.find(
              (m) => Array.isArray(m) && m[0] === 'execution_error'
            );
            if (record.status.status_str === 'error' || errMsgEntry) {
              const detail = (errMsgEntry?.[1] ?? {}) as Record<string, unknown>;
              const nodeType = typeof detail.node_type === 'string' ? `[${detail.node_type}] ` : '';
              const excMsg =
                typeof detail.exception_message === 'string'
                  ? detail.exception_message.trim()
                  : '工作流执行失败，请检查 ComfyUI 控制台日志';
              throw new Error(`ComfyUI 执行失败: ${nodeType}${excMsg}`);
            }
          }
          if (record?.outputs) {
            const images = Object.values(record.outputs).flatMap((node) => node.images ?? []);
            const saved = images.find((image) => image.type === 'output');
            if (saved) return saved;
            // 仅输出 PreviewImage 的自定义工作流也可以在完成后返回预览图。
            if (record.status?.completed !== false && images.length) return images[0];
          }
          if (record?.status?.completed) {
            throw new Error('ComfyUI 已完成执行，但未输出任何图像（请检查 SaveImage 节点）');
          }
        }
        await new Promise((r) => setTimeout(r, 800));
      }
      throw new Error('等待 ComfyUI 生成超时');
    } finally {
      try {
        ws?.close();
      } catch {
        // 忽略关闭异常
      }
    }
  }

  private async downloadOutputImage(
    baseUrl: string,
    file: { filename: string; subfolder: string; type: string },
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    const query = new URLSearchParams({
      filename: file.filename,
      subfolder: file.subfolder || '',
      type: file.type || 'output',
    });
    const res = await fetch(`${baseUrl}/view?${query.toString()}`, { signal });
    if (!res.ok) {
      throw new Error(`从 ComfyUI 下载结果图失败 (HTTP ${res.status})`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }
}
