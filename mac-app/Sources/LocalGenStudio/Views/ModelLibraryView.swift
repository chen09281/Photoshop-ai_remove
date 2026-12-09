import LocalGenStudioCore
import SwiftUI

public struct ModelLibraryView: View {
    @Bindable var state: AppState
    @State private var includeMLX = false

    public init(state: AppState) {
        self.state = state
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("本地模型库 (Apple Silicon M4 优化)")
                            .font(.title2.weight(.semibold))
                        Text("所有模型首次加载时将自动下载到本机缓存，支持通过国内镜像源加速。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()

                    if state.loadedModelId != nil {
                        Button {
                            Task { await state.unloadMemoryNow() }
                        } label: {
                            Label("卸载当前模型释放显存", systemImage: "trash.slash")
                        }
                        .buttonStyle(.bordered)
                    }
                }

                // 独立推理环境管理卡片
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Label("独立 Apple Silicon 推理运行环境", systemImage: "terminal")
                            .font(.headline)
                        Spacer()
                        statusBadge
                    }

                    HStack(spacing: 12) {
                        Toggle("启用国内镜像加速 (清华 PyPI + hf-mirror)", isOn: $state.useChinaMirror)
                            .font(.caption)
                        Toggle("额外安装 Apple MLX (mflux)", isOn: $includeMLX)
                            .font(.caption)
                        Spacer()
                        Button {
                            Task { await state.installLocalRuntime(includeMLX: includeMLX) }
                        } label: {
                            Text(state.workerManager.isVenvInstalled ? "更新 / 补全依赖" : "一键初始化引擎")
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(state.isModelBusy)
                    }

                    if !state.runtimeLogLines.isEmpty {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 2) {
                                ForEach(Array(state.runtimeLogLines.suffix(12).enumerated()), id: \.offset) { _, line in
                                    Text(line)
                                        .font(.system(size: 10, design: .monospaced))
                                        .foregroundStyle(.secondary)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }
                            .padding(8)
                        }
                        .frame(height: 84)
                        .background(Color.black.opacity(0.35), in: RoundedRectangle(cornerRadius: 8))
                    }
                }
                .padding(14)
                .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.white.opacity(0.08), lineWidth: 1))

                // 全部模型列表
                VStack(spacing: 10) {
                    ForEach(state.models) { spec in
                        modelRow(spec)
                    }
                }
            }
            .padding(20)
        }
    }

    @ViewBuilder
    private var statusBadge: some View {
        switch state.runtimeState {
        case .notInstalled:
            Text("未初始化")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.orange)
        case .installing:
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text("正在安装...")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.blue)
            }
        case .ready:
            Text("已就绪")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.green)
        case .running:
            Text("推理服务运行中")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.green)
        case .failed(let err):
            Text("错误: \(err)")
                .font(.caption)
                .foregroundStyle(.red)
                .lineLimit(1)
        }
    }

    private func modelRow(_ spec: LocalModelSpec) -> some View {
        let isLoaded = state.loadedModelId == spec.id
        let isActive = state.activeModelId == spec.id
        let tierColor: Color = spec.fitTier == .ultraLight ? .green : (spec.fitTier == .comfortable ? .blue : .orange)

        return HStack(alignment: .center, spacing: 14) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 8) {
                    Text(spec.displayName)
                        .font(.headline)
                    Text(spec.fitTier.rawValue)
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(tierColor.opacity(0.2), in: Capsule())
                        .foregroundStyle(tierColor)
                    Text(spec.backend.rawValue)
                        .font(.caption2)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.white.opacity(0.08), in: Capsule())
                        .foregroundStyle(.secondary)
                }

                Text(spec.description)
                    .font(.caption)
                    .foregroundStyle(.secondary)

                HStack(spacing: 14) {
                    Label("ID: \(spec.id)", systemImage: "tag")
                    Label(String(format: "内存占用 ≈ %.1f GB", spec.memoryGB), systemImage: "memorychip")
                    Label("预计 \(spec.estimatedSeconds)", systemImage: "timer")
                }
                .font(.caption2)
                .foregroundStyle(.secondary)
            }

            Spacer()

            VStack(alignment: .trailing, spacing: 6) {
                if isLoaded {
                    Label("已加载到显存", systemImage: "checkmark.circle.fill")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.green)
                }
                Button {
                    Task { await state.loadModel(spec) }
                } label: {
                    Text(isLoaded ? "重新加载" : (isActive ? "加载模型" : "设为默认并加载"))
                        .frame(minWidth: 112)
                }
                .buttonStyle(.borderedProminent)
                .tint(isLoaded ? .green : .blue)
                .disabled(state.isModelBusy)
            }
        }
        .padding(14)
        .background(Color.white.opacity(isActive ? 0.08 : 0.04), in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(isActive ? Color.blue.opacity(0.6) : Color.white.opacity(0.08), lineWidth: 1)
        )
    }
}
