import AppKit
import LocalGenStudioCore
import SwiftUI
import UniformTypeIdentifiers

/// 内置本地修图对比测试台（画笔涂抹选区 + 实时前后对比）
public struct PlaygroundView: View {
    @Bindable var state: AppState

    @State private var inputImage: NSImage? = nil
    @State private var outputImage: NSImage? = nil
    @State private var strokes: [[CGPoint]] = []
    @State private var currentStroke: [CGPoint] = []
    @State private var brushSize: CGFloat = 28
    @State private var prompt: String = ""
    @State private var isRunning = false
    @State private var lastDuration: Double? = nil
    @State private var errorMsg: String? = nil

    public init(state: AppState) {
        self.state = state
    }

    public var body: some View {
        VStack(spacing: 14) {
            // 顶部栏
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("本地修图测试台 & 内存守护")
                        .font(.title2.weight(.semibold))
                    Text("直接载入图片并用红色画笔涂抹待清除/重绘区域，测试本机推理效果与耗时。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()

                Toggle("空闲 \(state.autoUnloadMinutes) 分钟自动卸载显存", isOn: $state.autoUnloadEnabled)
                    .toggleStyle(.switch)
                    .font(.caption)
            }

            // 工具控制条
            HStack(spacing: 12) {
                Button {
                    pickImage()
                } label: {
                    Label("打开测试图片", systemImage: "photo.badge.plus")
                }
                .buttonStyle(.bordered)

                HStack(spacing: 6) {
                    Text("画笔大小 \(Int(brushSize))px")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Slider(value: $brushSize, in: 10...72)
                        .frame(width: 110)
                }

                Button("清空涂抹") {
                    strokes.removeAll()
                    currentStroke.removeAll()
                }
                .buttonStyle(.bordered)
                .disabled(strokes.isEmpty)

                Spacer()

                Picker("模型", selection: $state.activeModelId) {
                    ForEach(state.models) { m in
                        Text("\(m.displayName) (\(String(format: "%.1fGB", m.memoryGB)))")
                            .tag(m.id)
                    }
                }
                .frame(width: 240)
            }

            // 左右分屏对比画布
            HStack(spacing: 14) {
                // 左侧输入与画笔涂抹区
                VStack(alignment: .leading, spacing: 6) {
                    Text("原图与涂抹选区（鼠标拖动涂抹红色区域）")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)

                    GeometryReader { geo in
                        ZStack {
                            RoundedRectangle(cornerRadius: 10)
                                .fill(Color.black.opacity(0.35))

                            if let img = inputImage {
                                Image(nsImage: img)
                                    .resizable()
                                    .scaledToFit()
                                    .frame(width: geo.size.width, height: geo.size.height)

                                Canvas { ctx, _ in
                                    for stroke in strokes + (currentStroke.isEmpty ? [] : [currentStroke]) {
                                        guard stroke.count > 1 else { continue }
                                        var path = Path()
                                        path.addLines(stroke)
                                        ctx.stroke(
                                            path,
                                            with: .color(Color.red.opacity(0.55)),
                                            style: StrokeStyle(lineWidth: brushSize, lineCap: .round, lineJoin: .round)
                                        )
                                    }
                                }
                                .gesture(
                                    DragGesture(minimumDistance: 0)
                                        .onChanged { value in
                                            currentStroke.append(value.location)
                                        }
                                        .onEnded { _ in
                                            if !currentStroke.isEmpty {
                                                strokes.append(currentStroke)
                                                currentStroke = []
                                            }
                                        }
                                )
                            } else {
                                VStack(spacing: 8) {
                                    Image(systemName: "photo.on.rectangle")
                                        .font(.largeTitle)
                                        .foregroundStyle(.secondary)
                                    Text("点击上方「打开测试图片」开始本地修图测试")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.white.opacity(0.1), lineWidth: 1))
                        .onAppear {
                            self.canvasSize = geo.size
                        }
                        .onChange(of: geo.size) { _, newSize in
                            self.canvasSize = newSize
                        }
                    }
                }

                // 右侧结果预览区
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("生成结果")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                        Spacer()
                        if let sec = lastDuration {
                            Text("\(state.activeModelSpec.displayName) · 耗时 \(String(format: "%.2fs", sec))")
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 2)
                                .background(Color.green.opacity(0.2), in: Capsule())
                                .foregroundStyle(.green)
                        }
                    }

                    ZStack {
                        RoundedRectangle(cornerRadius: 10)
                            .fill(Color.black.opacity(0.35))

                        if isRunning {
                            VStack(spacing: 10) {
                                ProgressView()
                                Text("Apple Silicon GPU 推理中...")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        } else if let out = outputImage {
                            Image(nsImage: out)
                                .resizable()
                                .scaledToFit()
                        } else {
                            Text("运行后将在此处显示无痕修图结果")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.white.opacity(0.1), lineWidth: 1))
                }
            }

            if let err = errorMsg {
                Text(err)
                    .font(.caption)
                    .foregroundStyle(.red)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            // 底部提示词与运行按钮
            HStack(spacing: 10) {
                TextField("留空默认智能清除涂抹物体；或输入要替换生成的内容...", text: $prompt)
                    .textFieldStyle(.roundedBorder)

                Button {
                    Task { await runLocalTest() }
                } label: {
                    Label(isRunning ? "推理中..." : "运行测试", systemImage: "play.fill")
                        .frame(minWidth: 100)
                }
                .buttonStyle(.borderedProminent)
                .disabled(inputImage == nil || isRunning)

                Text("POST /v1/images/edits")
                    .font(.system(.caption2, design: .monospaced))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 6))
                    .foregroundStyle(.secondary)
            }
        }
        .padding(20)
    }

    @State private var canvasSize: CGSize = CGSize(width: 360, height: 320)

    private func pickImage() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.png, .jpeg, .webP]
        panel.allowsMultipleSelection = false
        if panel.runModal() == .OK, let url = panel.url, let img = NSImage(contentsOf: url) {
            inputImage = img
            outputImage = nil
            strokes.removeAll()
            currentStroke.removeAll()
            errorMsg = nil
        }
    }

    private func runLocalTest() async {
        guard let img = inputImage, let pngData = encodeNSImageToPNG(img) else { return }
        isRunning = true
        errorMsg = nil
        let started = Date()

        do {
            let maskData = renderOpenAIMaskPNG(for: img, canvasSize: canvasSize, strokes: strokes, brushWidth: brushSize)
            let req = ImageEditRequestPayload(
                modelId: state.activeModelId,
                prompt: prompt,
                imageData: pngData,
                maskData: maskData,
                count: 1,
                quality: "auto",
                size: "1024x1024"
            )
            let results = try await state.handleImageEdit(req)
            let elapsed = Date().timeIntervalSince(started)
            if let first = results.first, let outImg = NSImage(data: first) {
                outputImage = outImg
                lastDuration = elapsed
                await state.recordLog(
                    APILogEntry(
                        endpoint: "本地测试台",
                        modelId: state.activeModelId,
                        prompt: prompt.isEmpty ? "(清除涂抹区)" : prompt,
                        statusCode: 200,
                        durationSeconds: elapsed,
                        inputImageData: pngData,
                        outputImageData: first
                    )
                )
            }
        } catch {
            errorMsg = error.localizedDescription
        }
        isRunning = false
    }

    private func encodeNSImageToPNG(_ image: NSImage) -> Data? {
        guard let tiff = image.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff) else { return nil }
        return rep.representation(using: .png, properties: [:])
    }

    /// 将画布上的笔刷路径渲染成 OpenAI 透明通道蒙版（涂抹区 alpha=0，保留区 alpha=255）
    private func renderOpenAIMaskPNG(
        for image: NSImage,
        canvasSize: CGSize,
        strokes: [[CGPoint]],
        brushWidth: CGFloat
    ) -> Data? {
        guard !strokes.isEmpty,
              let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            return nil
        }
        let imgW = CGFloat(cgImage.width)
        let imgH = CGFloat(cgImage.height)
        guard canvasSize.width > 0, canvasSize.height > 0 else { return nil }

        // 计算 scaledToFit 的实际渲染区域
        let scale = min(canvasSize.width / imgW, canvasSize.height / imgH)
        let drawW = imgW * scale
        let drawH = imgH * scale
        let offsetX = (canvasSize.width - drawW) / 2
        let offsetY = (canvasSize.height - drawH) / 2

        let w = Int(imgW)
        let h = Int(imgH)
        guard let ctx = CGContext(
            data: nil,
            width: w,
            height: h,
            bitsPerComponent: 8,
            bytesPerRow: w * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        // 先全填充不透明黑色（保留区 alpha=255）
        ctx.setFillColor(CGColor(red: 0, green: 0, blue: 0, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))

        // 用 clear 模式把涂抹区域挖成透明（alpha=0 = 重绘区）
        ctx.setBlendMode(.clear)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        ctx.setLineWidth(brushWidth / scale)

        for stroke in strokes where stroke.count > 1 {
            ctx.beginPath()
            for (idx, pt) in stroke.enumerated() {
                let ix = (pt.x - offsetX) / scale
                let iy = imgH - (pt.y - offsetY) / scale // CoreGraphics Y 轴翻转
                if idx == 0 {
                    ctx.move(to: CGPoint(x: ix, y: iy))
                } else {
                    ctx.addLine(to: CGPoint(x: ix, y: iy))
                }
            }
            ctx.strokePath()
        }

        guard let outCG = ctx.makeImage() else { return nil }
        let rep = NSBitmapImageRep(cgImage: outCG)
        return rep.representation(using: .png, properties: [:])
    }
}
