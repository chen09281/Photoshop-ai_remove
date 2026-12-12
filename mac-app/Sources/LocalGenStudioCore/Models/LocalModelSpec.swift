import Foundation

/// 针对 Apple Silicon M4 16GB 统一内存的适配安全等级
public enum MemoryFitTier: String, Codable, Sendable {
    case ultraLight = "极速共存"     // < 1 GB，与 PS 2026 共存完全零压力
    case comfortable = "流畅适配"    // 4 ~ 7 GB，M4 16GB 流畅运行
    case heavy = "高内存预警"        // > 9 GB，建议关闭浏览器等后台应用
}

/// 推理引擎后端类型
public enum ModelBackendKind: String, Codable, Sendable {
    case lama = "LaMa 消除"
    case diffusersMPS = "Diffusers MPS"
    case mlx = "Apple MLX 4-bit"
}

/// 本地模型规格定义
public struct LocalModelSpec: Identifiable, Codable, Equatable, Sendable {
    public let id: String
    public let displayName: String
    public let subtitle: String
    public let backend: ModelBackendKind
    public let repoId: String
    public let memoryGB: Double
    public let estimatedSeconds: String
    public let fitTier: MemoryFitTier
    public let supportsInpaint: Bool
    public let supportsGenerate: Bool
    public let description: String

    public init(
        id: String,
        displayName: String,
        subtitle: String,
        backend: ModelBackendKind,
        repoId: String,
        memoryGB: Double,
        estimatedSeconds: String,
        fitTier: MemoryFitTier,
        supportsInpaint: Bool,
        supportsGenerate: Bool,
        description: String
    ) {
        self.id = id
        self.displayName = displayName
        self.subtitle = subtitle
        self.backend = backend
        self.repoId = repoId
        self.memoryGB = memoryGB
        self.estimatedSeconds = estimatedSeconds
        self.fitTier = fitTier
        self.supportsInpaint = supportsInpaint
        self.supportsGenerate = supportsGenerate
        self.description = description
    }

    public static let catalog: [LocalModelSpec] = [
        LocalModelSpec(
            id: "lama-cleaner",
            displayName: "LaMa 极速物体消除",
            subtitle: "Metal MPS · 专用无痕去杂物",
            backend: .lama,
            repoId: "Sanster/PowerPaint-V1-stable-diffusion-inpainting",
            memoryGB: 0.4,
            estimatedSeconds: "0.5~1.2 秒/张",
            fitTier: .ultraLight,
            supportsInpaint: true,
            supportsGenerate: false,
            description: "专为局部清除杂物/水印/路人优化的超轻量模型，仅占约 400 MB 内存，与 Photoshop 2026 同时运行丝滑无感。"
        ),
        LocalModelSpec(
            id: "sdxl-inpaint",
            displayName: "SDXL Inpainting",
            subtitle: "Diffusers MPS · fp16 写实重绘",
            backend: .diffusersMPS,
            repoId: "diffusers/stable-diffusion-xl-1.0-inpainting-0.1",
            memoryGB: 5.6,
            estimatedSeconds: "6~12 秒/张",
            fitTier: .comfortable,
            supportsInpaint: true,
            supportsGenerate: true,
            description: "官方 SDXL 局部重绘模型，支持自然替换物体、补全背景与扩图，在 M4 16GB 上平衡了画质与内存占用。"
        ),
        LocalModelSpec(
            id: "realvisxl-inpaint",
            displayName: "RealVisXL V4 Inpaint",
            subtitle: "Diffusers MPS · 商业人像/摄影级",
            backend: .diffusersMPS,
            repoId: "OzzyGT/RealVisXL_V4.0_inpainting",
            memoryGB: 5.8,
            estimatedSeconds: "7~14 秒/张",
            fitTier: .comfortable,
            supportsInpaint: true,
            supportsGenerate: true,
            description: "摄影写实风格增强版 SDXL Inpaint，皮肤质感、真实光影与商业修图表现优异。"
        ),
        LocalModelSpec(
            id: "flux-schnell-mlx",
            displayName: "FLUX.1-Schnell 4-bit",
            subtitle: "Apple MLX 原生 4-bit · 4 步极速文生图",
            backend: .mlx,
            repoId: "black-forest-labs/FLUX.1-schnell",
            memoryGB: 6.4,
            estimatedSeconds: "8~15 秒/张",
            fitTier: .comfortable,
            supportsInpaint: false,
            supportsGenerate: true,
            description: "基于 Apple Silicon 原生 MLX 框架的 4-bit 量化 FLUX 文生图模型（4 步出图，不支持基于原图的局部重绘；PS 局部修图请选用 RealVisXL V4 Inpaint 或 SDXL Inpainting）。"
        ),
        LocalModelSpec(
            id: "qwen-image-edit-4bit",
            displayName: "Qwen-Image-Edit 4-bit",
            subtitle: "Diffusers 4-bit · 中文语义修图（高内存）",
            backend: .diffusersMPS,
            repoId: "ovedrive/qwen-image-edit-4bit",
            memoryGB: 10.5,
            estimatedSeconds: "2~4 分钟/张",
            fitTier: .heavy,
            supportsInpaint: true,
            supportsGenerate: true,
            description: "中文指令修图与改字能力极强，但在 16GB Mac 上占用接近内存上限，使用时建议先关闭多余浏览器标签页。"
        )
    ]
}
