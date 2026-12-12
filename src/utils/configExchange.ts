import type { AllProvidersConfig, ProviderKind } from '../types/provider';
import { DEFAULT_PROVIDERS_CONFIG } from '../store/useConfigStore';

export const PLUGIN_CONFIG_SCHEMA = 'ps-ai-genfill-config-v1';

export interface PluginConfigExchangeBundle {
  schema: typeof PLUGIN_CONFIG_SCHEMA;
  exportedAt: string;
  source: string;
  config: Partial<AllProvidersConfig>;
}

const VALID_PROVIDERS = new Set<ProviderKind>([
  'nano-banana',
  'openai-image',
  'localgen-studio',
  'comfyui',
  'sd-webui',
]);

const SENSITIVE_HEADER_PATTERN = /(auth|api[-_]?key|token|secret|cookie|bearer|credential|pass)/i;

function pickNonEmptyString(incoming: unknown, fallback: string): string {
  if (typeof incoming !== 'string') return fallback;
  const trimmed = incoming.trim();
  return trimmed ? trimmed : fallback;
}

function pickOptionalString(incoming: unknown, fallback: string): string {
  if (typeof incoming !== 'string') return fallback;
  return incoming.trim();
}

function pickFiniteNumber(incoming: unknown, fallback: number): number {
  if (typeof incoming === 'number' && Number.isFinite(incoming)) return incoming;
  return fallback;
}

/**
 * 判断 URL 是否指向本机回环地址（用于防止远程同步时被 127.0.0.1 覆盖）
 */
export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/**
 * 脱敏自定义请求头 JSON，移除或清空 Authorization / x-api-key / token / cookie 等敏感凭证
 */
export function redactSensitiveHeadersJson(rawJson: string): string {
  const trimmed = (rawJson || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return '';
    }
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (SENSITIVE_HEADER_PATTERN.test(k)) {
        continue;
      }
      clean[k] = v;
    }
    return Object.keys(clean).length > 0 ? JSON.stringify(clean) : '';
  } catch {
    // 无法安全解析的自定义头在脱敏导出时直接清空，避免泄露密钥
    return '';
  }
}

/**
 * 序列化当前插件全部引擎配置为可导入/分享的 JSON 文本
 */
export function serializePluginConfig(
  config: AllProvidersConfig,
  options?: { includeApiKeys?: boolean; source?: string }
): string {
  const includeKeys = options?.includeApiKeys ?? true;
  const cloned: AllProvidersConfig = JSON.parse(JSON.stringify(config));
  if (!includeKeys) {
    cloned.nanoBanana.apiKey = '';
    cloned.nanoBanana.customHeadersJson = redactSensitiveHeadersJson(
      cloned.nanoBanana.customHeadersJson
    );
    cloned.openaiImage.apiKey = '';
    cloned.openaiImage.customHeadersJson = redactSensitiveHeadersJson(
      cloned.openaiImage.customHeadersJson
    );
    cloned.localgenStudio.apiKey = '';
    cloned.localgenStudio.customHeadersJson = redactSensitiveHeadersJson(
      cloned.localgenStudio.customHeadersJson
    );
  }

  const bundle: PluginConfigExchangeBundle = {
    schema: PLUGIN_CONFIG_SCHEMA,
    exportedAt: new Date().toISOString(),
    source: options?.source || 'PS AI Generative Fill Plugin',
    config: cloned,
  };
  return JSON.stringify(bundle, null, 2);
}

/** 桌面首页复制的是三行连接信息，配置中心复制的是完整 JSON。 */
export function normalizeClipboardConfig(text: string): string {
  const match = /^Base URL:[ \t]*(https?:\/\/\S+)\r?\nAPI Key:[ \t]*(\S*)\r?\nModel ID:[ \t]*(.+)$/i.exec(text.trim());
  if (!match) return text;
  const [, baseUrl, apiKey, model] = match;
  return JSON.stringify({ activeProvider: 'localgen-studio', localgenStudio: { baseUrl, apiKey, model } });
}

/**
 * 解析来自 LocalGen Studio 桌面端或导出文件的配置 JSON，并与当前配置做无损安全合并：
 * - 若导入包中某个引擎的 apiKey 为空，保留插件里原本已填好的 apiKey（不误删旧配置）
 * - 完整恢复 ComfyUI（自定义工作流、节点映射、steps/cfg）与 SD WebUI（checkpoint/sampler/steps/cfg/blur）
 * - 若从远程（局域网/隧道）同步且服务端返回 127.0.0.1，自动保留原远程地址不被覆盖
 */
export function parseAndMergePluginConfig(
  rawText: string,
  current: AllProvidersConfig,
  options?: { syncedFromUrl?: string }
): { merged: AllProvidersConfig; summary: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('配置内容不是有效的 JSON 格式');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('配置格式无效：根节点必须是 JSON 对象');
  }

  const root = parsed as Record<string, unknown>;
  const incoming =
    root.config && typeof root.config === 'object'
      ? (root.config as Record<string, unknown>)
      : root;

  const hasKnownSection =
    'nanoBanana' in incoming ||
    'openaiImage' in incoming ||
    'localgenStudio' in incoming ||
    'comfyui' in incoming ||
    'sdWebui' in incoming;

  if (!hasKnownSection) {
    throw new Error('未在 JSON 中找到可识别的插件 API 配置字段（nanoBanana / openaiImage / localgenStudio）');
  }

  const base: AllProvidersConfig = JSON.parse(JSON.stringify(current || DEFAULT_PROVIDERS_CONFIG));
  const updatedLabels: string[] = [];

  if (typeof incoming.activeProvider === 'string' && VALID_PROVIDERS.has(incoming.activeProvider as ProviderKind)) {
    base.activeProvider = incoming.activeProvider as ProviderKind;
  }

  if (incoming.nanoBanana && typeof incoming.nanoBanana === 'object') {
    const src = incoming.nanoBanana as Record<string, unknown>;
    const protocol = src.protocol;
    base.nanoBanana = {
      ...base.nanoBanana,
      enabled: typeof src.enabled === 'boolean' ? src.enabled : base.nanoBanana.enabled,
      baseUrl: pickNonEmptyString(src.baseUrl, base.nanoBanana.baseUrl),
      apiKey: pickNonEmptyString(src.apiKey, base.nanoBanana.apiKey),
      model: pickNonEmptyString(src.model, base.nanoBanana.model),
      protocol:
        protocol === 'gemini-native' ||
        protocol === 'evolink-async' ||
        protocol === 'openai-chat-compat'
          ? protocol
          : base.nanoBanana.protocol,
      customHeadersJson:
        typeof src.customHeadersJson === 'string' && src.customHeadersJson.trim()
          ? src.customHeadersJson.trim()
          : base.nanoBanana.customHeadersJson,
    };
    updatedLabels.push('Nano Banana');
  }

  if (incoming.openaiImage && typeof incoming.openaiImage === 'object') {
    const src = incoming.openaiImage as Record<string, unknown>;
    const quality = src.quality;
    base.openaiImage = {
      ...base.openaiImage,
      enabled: typeof src.enabled === 'boolean' ? src.enabled : base.openaiImage.enabled,
      baseUrl: pickNonEmptyString(src.baseUrl, base.openaiImage.baseUrl),
      apiKey: pickNonEmptyString(src.apiKey, base.openaiImage.apiKey),
      model: pickNonEmptyString(src.model, base.openaiImage.model),
      quality:
        quality === 'auto' || quality === 'low' || quality === 'medium' || quality === 'high'
          ? quality
          : base.openaiImage.quality,
      customHeadersJson:
        typeof src.customHeadersJson === 'string' && src.customHeadersJson.trim()
          ? src.customHeadersJson.trim()
          : base.openaiImage.customHeadersJson,
    };
    updatedLabels.push('Image2 / OpenAI');
  }

  if (incoming.localgenStudio && typeof incoming.localgenStudio === 'object') {
    const src = incoming.localgenStudio as Record<string, unknown>;
    const incomingUrl = pickNonEmptyString(src.baseUrl, base.localgenStudio.baseUrl);
    const syncedOrigin = options?.syncedFromUrl?.trim();
    // 仅在通过远程地址自动同步（传入了非回环 syncedFromUrl）时防止被 127.0.0.1 覆盖；
    // 手动导入本地配置文件时尊重文件中的 baseUrl，允许切回 127.0.0.1
    const keepRemoteBase = Boolean(
      syncedOrigin && !isLoopbackUrl(syncedOrigin) && isLoopbackUrl(incomingUrl)
    );

    base.localgenStudio = {
      ...base.localgenStudio,
      enabled: typeof src.enabled === 'boolean' ? src.enabled : base.localgenStudio.enabled,
      baseUrl: keepRemoteBase && syncedOrigin ? syncedOrigin : incomingUrl,
      apiKey: pickNonEmptyString(src.apiKey, base.localgenStudio.apiKey),
      model: pickNonEmptyString(src.model, base.localgenStudio.model),
      quality: src.quality === 'auto' || src.quality === 'low' || src.quality === 'medium' || src.quality === 'high'
        ? src.quality : base.localgenStudio.quality,
      customHeadersJson: pickOptionalString(src.customHeadersJson, base.localgenStudio.customHeadersJson),
    };
    updatedLabels.push('LocalGen Studio');
  }

  if (incoming.comfyui && typeof incoming.comfyui === 'object') {
    const src = incoming.comfyui as Record<string, unknown>;
    const preset = src.workflowPreset;
    const nm =
      src.nodeMapping && typeof src.nodeMapping === 'object'
        ? (src.nodeMapping as Record<string, unknown>)
        : undefined;
    base.comfyui = {
      ...base.comfyui,
      enabled: typeof src.enabled === 'boolean' ? src.enabled : base.comfyui.enabled,
      baseUrl: pickNonEmptyString(src.baseUrl, base.comfyui.baseUrl),
      workflowPreset:
        preset === 'flux-fill-inpaint' || preset === 'sdxl-inpaint' || preset === 'custom'
          ? preset
          : base.comfyui.workflowPreset,
      customWorkflowJson:
        typeof src.customWorkflowJson === 'string'
          ? src.customWorkflowJson
          : base.comfyui.customWorkflowJson,
      nodeMapping: nm
        ? {
            imageNodeId: pickOptionalString(nm.imageNodeId, base.comfyui.nodeMapping.imageNodeId),
            maskNodeId: pickOptionalString(nm.maskNodeId, base.comfyui.nodeMapping.maskNodeId),
            positivePromptNodeId: pickOptionalString(
              nm.positivePromptNodeId,
              base.comfyui.nodeMapping.positivePromptNodeId
            ),
            negativePromptNodeId: pickOptionalString(
              nm.negativePromptNodeId,
              base.comfyui.nodeMapping.negativePromptNodeId
            ),
            samplerNodeId: pickOptionalString(
              nm.samplerNodeId,
              base.comfyui.nodeMapping.samplerNodeId
            ),
          }
        : base.comfyui.nodeMapping,
      steps: pickFiniteNumber(src.steps, base.comfyui.steps),
      cfg: pickFiniteNumber(src.cfg, base.comfyui.cfg),
    };
    updatedLabels.push('ComfyUI');
  }

  if (incoming.sdWebui && typeof incoming.sdWebui === 'object') {
    const src = incoming.sdWebui as Record<string, unknown>;
    const fill = src.inpaintingFill;
    base.sdWebui = {
      ...base.sdWebui,
      enabled: typeof src.enabled === 'boolean' ? src.enabled : base.sdWebui.enabled,
      baseUrl: pickNonEmptyString(src.baseUrl, base.sdWebui.baseUrl),
      checkpoint:
        typeof src.checkpoint === 'string' ? src.checkpoint.trim() : base.sdWebui.checkpoint,
      samplerName: pickNonEmptyString(src.samplerName, base.sdWebui.samplerName),
      steps: pickFiniteNumber(src.steps, base.sdWebui.steps),
      cfgScale: pickFiniteNumber(src.cfgScale, base.sdWebui.cfgScale),
      inpaintingFill:
        fill === 0 || fill === 1 || fill === 2 || fill === 3
          ? fill
          : base.sdWebui.inpaintingFill,
      maskBlur: pickFiniteNumber(src.maskBlur, base.sdWebui.maskBlur),
    };
    updatedLabels.push('SD WebUI');
  }

  return {
    merged: base,
    summary: `已合并 ${updatedLabels.join('、')} 配置（未填写的旧 Key 已自动保留）`,
  };
}
