/** 生成模式：对标 Photoshop 官方创成式工具 */
export type GenerationMode = 'inpaint' | 'outpaint' | 'remove' | 'img2img';

/** 矩形边界（像素坐标，右/下为开区间） */
export interface RectBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 文档尺寸 */
export interface ImageSize {
  width: number;
  height: number;
}

/** 上下文裁剪计算结果 */
export interface CropPlan {
  /** 原始选区边界 */
  selectionBounds: RectBounds;
  /** 扩展上下文后的实际画布裁剪边界 */
  cropBounds: RectBounds;
  /** 裁剪区域原始宽高 */
  cropWidth: number;
  cropHeight: number;
  /** 发送给 AI 模型的目标宽高（已做最大边长缩放与 8/64 对齐） */
  targetWidth: number;
  targetHeight: number;
  /** 缩放比例 (targetWidth / cropWidth) */
  scale: number;
}

/** 单张候选变体 */
export interface VariationItem {
  id: string;
  /** 对应的 Photoshop 图层 ID（在浏览器预览模式下为模拟 ID） */
  layerId: number;
  /** 缩略图 Data URL（用于在面板中快速预览与切换） */
  thumbnailDataUrl: string;
  /** 生成该变体所用的随机种子 */
  seed?: number;
  /** 创建时间戳 */
  createdAt: number;
}

/** 一组 AI 创成式生成记录（绑定一个 PS 图层组） */
export interface GenerationGroupRecord {
  id: string;
  /** 所属 Photoshop 文档 ID（防止跨文档误写或误删同 ID 图层） */
  documentId?: number;
  /** Photoshop 中的图层组 ID */
  groupLayerId: number;
  /** 该图层组是否成功绑定了原生 Photoshop 组蒙版（false 时追加变体需继续烘焙像素 Alpha） */
  hasGroupMask?: boolean;
  /** 组名称 */
  groupName: string;
  mode: GenerationMode;
  prompt: string;
  negativePrompt?: string;
  providerId: string;
  modelName: string;
  cropBounds: RectBounds;
  activeVariationId: string;
  variations: VariationItem[];
  createdAt: number;
}

/** 参考图 */
export interface ReferenceImage {
  id: string;
  name: string;
  dataUrl: string;
  pngBytes: Uint8Array;
}

/** 统一生图请求参数（传入 Provider 适配器） */
export interface GenerationInput {
  mode: GenerationMode;
  prompt: string;
  negativePrompt?: string;
  /** 包含周边上下文的原图 PNG 字节 */
  contextImagePng: Uint8Array;
  /** 将选区挖空为透明(alpha=0)后的上下文图 PNG（用于 gpt-image-1/2 等模型彻底清除原物体残留） */
  erasedContextPng?: Uint8Array;
  /** 选区蒙版 PNG 字节（白色=重绘区，黑色=保留区；img2img 模式下可省略） */
  maskImagePng?: Uint8Array;
  /** 带半透明洋红选区高亮提示的叠加图 PNG（用于多模态模型如 Nano Banana 理解选区） */
  highlightedOverlayPng?: Uint8Array;
  /** 可选参考图列表 */
  referenceImagesPng?: Uint8Array[];
  width: number;
  height: number;
  count: number;
  strength: number;
  seed?: number;
  signal?: AbortSignal;
  onProgress?: (progress: GenerationProgress) => void;
}

/** 进度回调 */
export interface GenerationProgress {
  /** 0 ~ 100 */
  percent: number;
  stage: string;
  detail?: string;
}

/** 单个生成结果图像 */
export interface GeneratedImageResult {
  pngBytes: Uint8Array;
  seed?: number;
  mimeType: string;
}

/** 生成参数配置（UI 面板可控） */
export interface GenerationParams {
  count: number;
  /** 上下文外扩比例 0.1 ~ 1.0 */
  contextPaddingRatio: number;
  /** 蒙版羽化半径 (px) */
  featherRadius: number;
  /** 重绘幅度 0.1 ~ 1.0 */
  strength: number;
  /** 发送给模型的最大边长限制 (512 ~ 2048) */
  maxDimension: number;
  /** 随机种子（-1 表示随机） */
  seed: number;
}
