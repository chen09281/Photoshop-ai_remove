import type { GeneratedImageResult, GenerationInput } from './generation';

export type ProviderKind =
  | 'nano-banana'
  | 'openai-image'
  | 'localgen-studio'
  | 'comfyui'
  | 'sd-webui';

export interface ProviderHealthResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
  availableModels?: string[];
}

/** Nano Banana / Google Gemini Image 配置 */
export interface NanoBananaConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 支持原生 Gemini 接口、EvoLink 异步 /v1/images/generations，或 OpenAI Chat 兼容中转格式 */
  protocol: 'gemini-native' | 'evolink-async' | 'openai-chat-compat';
  customHeadersJson: string;
}

/** Image2 / OpenAI Images 兼容接口配置 */
export interface OpenAIImageConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  quality: 'auto' | 'low' | 'medium' | 'high';
  customHeadersJson: string;
}

/** ComfyUI 节点映射配置 */
export interface ComfyUINodeMapping {
  /** 原图 LoadImage 节点 ID */
  imageNodeId: string;
  /** 蒙版 LoadImage 节点 ID（可选，留空表示与原图同节点或纯图生图） */
  maskNodeId: string;
  /** 正向提示词 CLIPTextEncode 节点 ID */
  positivePromptNodeId: string;
  /** 负向提示词 CLIPTextEncode 节点 ID（可选） */
  negativePromptNodeId: string;
  /** KSampler 节点 ID（用于注入 seed、denoise） */
  samplerNodeId: string;
}

/** 本地 ComfyUI 配置 */
export interface ComfyUIConfig {
  enabled: boolean;
  baseUrl: string;
  /** 内置预设或自定义导入 */
  workflowPreset: 'flux-fill-inpaint' | 'sdxl-inpaint' | 'custom';
  /** 自定义导入的 ComfyUI API JSON 字符串 */
  customWorkflowJson: string;
  nodeMapping: ComfyUINodeMapping;
  steps: number;
  cfg: number;
}

/** 本地 SD WebUI (A1111 / Forge) 配置 */
export interface SDWebUIConfig {
  enabled: boolean;
  baseUrl: string;
  checkpoint: string;
  samplerName: string;
  steps: number;
  cfgScale: number;
  inpaintingFill: 0 | 1 | 2 | 3; // 0: fill, 1: original, 2: latent noise, 3: latent nothing
  maskBlur: number;
}

/** 全部引擎的聚合配置 */
export interface AllProvidersConfig {
  activeProvider: ProviderKind;
  nanoBanana: NanoBananaConfig;
  openaiImage: OpenAIImageConfig;
  localgenStudio: OpenAIImageConfig;
  comfyui: ComfyUIConfig;
  sdWebui: SDWebUIConfig;
}

/** 统一 AI 图像生成适配器接口 */
export interface IImageProvider {
  readonly id: ProviderKind;
  readonly displayName: string;
  readonly isLocal: boolean;

  /** 连通性测试 */
  testConnection(): Promise<ProviderHealthResult>;

  /** 执行生成/编辑任务 */
  generate(input: GenerationInput): Promise<GeneratedImageResult[]>;
}
