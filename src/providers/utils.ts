export function normalizeBaseUrl(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '');
}

export function parseCustomHeaders(rawJson: string): Record<string, string> {
  if (!rawJson || !rawJson.trim()) return {};
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && k.trim()) {
          out[k.trim()] = v;
        }
      }
      return out;
    }
  } catch {
    // 忽略非法 JSON，避免阻塞正常请求
  }
  return {};
}

const IMAGE_MODEL_KEYWORDS = [
  'banana',
  'image',
  'imagen',
  'flux',
  'dall-e',
  'midjourney',
  'mj',
  'seedream',
  'jimeng',
  'kolors',
  'ideogram',
  'recraft',
  'sdxl',
  'stable-diffusion',
  'kontext',
  'qwen-image',
];

function isLikelyImageModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return IMAGE_MODEL_KEYWORDS.some((kw) => lower.includes(kw));
}

/**
 * 兼容解析 OpenAI (/v1/models) 与 Gemini (/v1beta/models) 返回的模型列表，
 * 去重并自动将图像生成/编辑类模型置顶排序。
 */
export function extractAndSortModels(payload: unknown): string[] {
  const ids = new Set<string>();

  const collectFromArray = (arr: unknown[]) => {
    for (const item of arr) {
      if (typeof item === 'string' && item.trim()) {
        ids.add(item.trim().replace(/^models\//, ''));
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const raw =
          (typeof obj.id === 'string' && obj.id) ||
          (typeof obj.name === 'string' && obj.name) ||
          (typeof obj.model === 'string' && obj.model) ||
          '';
        if (raw.trim()) {
          ids.add(raw.trim().replace(/^models\//, ''));
        }
      }
    }
  };

  if (Array.isArray(payload)) {
    collectFromArray(payload);
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.data)) collectFromArray(obj.data);
    if (Array.isArray(obj.models)) collectFromArray(obj.models);
  }

  return Array.from(ids).sort((a, b) => {
    const aImg = isLikelyImageModel(a) ? 0 : 1;
    const bImg = isLikelyImageModel(b) ? 0 : 1;
    if (aImg !== bImg) return aImg - bImg;
    return a.localeCompare(b);
  });
}
