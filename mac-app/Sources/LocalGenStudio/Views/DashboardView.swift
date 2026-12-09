import AppKit
import LocalGenStudioCore
import SwiftUI

public struct DashboardView: View {
    @Bindable var state: AppState

    public init(state: AppState) {
        self.state = state
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                // 1. 顶部 API 状态主卡
                apiHeroCard

                // 2. 运行环境未安装提示（首次启动引导）
                if case .notInstalled = state.runtimeState {
                    runtimeSetupBanner
                } else if case .installing(let msg) = state.runtimeState {
                    HStack(spacing: 10) {
                        ProgressView()
                            .controlSize(.small)
                        Text(msg)
                            .font(.callout)
                            .lineLimit(2)
                        Spacer()
                    }
                    .padding(14)
                    .background(Color.blue.opacity(0.14), in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.blue.opacity(0.35), lineWidth: 1))
                }

                // 3. M4 16GB 精选模型卡
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("本地模型（针对 M4 16GB 优化）")
                            .font(.title3.weight(.semibold))
                        Spacer()
                        Button("查看全部模型") {
                            state.selectedTab = .models
                        }
                        .buttonStyle(.link)
                    }

                    LazyVGrid(
                        columns: [
                            GridItem(.flexible(), spacing: 12),
                            GridItem(.flexible(), spacing: 12),
                            GridItem(.flexible(), spacing: 12)
                        ],
                        spacing: 12
                    ) {
                        ForEach(state.models.prefix(3)) { model in
                            DashboardModelCard(
                                spec: model,
                                isLoaded: state.loadedModelId == model.id,
                                isActive: state.activeModelId == model.id,
                                isBusy: state.isModelBusy,
                                onSelectAndLoad: {
                                    Task { await state.loadModel(model) }
                                }
                            )
                        }
                    }
                }

                // 4. 最近来自 Photoshop 的 API 调用记录
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("最近来自 Photoshop 的 API 调用")
                            .font(.title3.weight(.semibold))
                        Spacer()
                        if !state.logs.isEmpty {
                            Button("查看完整日志") {
                                state.selectedTab = .logs
                            }
                            .buttonStyle(.link)
                        }
                    }

                    if state.logs.isEmpty {
                        VStack(spacing: 8) {
                            Image(systemName: "antenna.radiowaves.left.and.right")
                                .font(.system(size: 26))
                                .foregroundStyle(.secondary)
                            Text("暂未收到 API 请求")
                                .font(.callout.weight(.medium))
                            Text("在 Photoshop 2026 插件的「设置 → Image2 / OpenAI 兼容」中填入 \(state.apiBaseURL) 与 Key，点击「获取模型」即可直连。")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 28)
                        .background(Color.white.opacity(0.04), in: RoundedRectangle(cornerRadius: 12))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12)
                                .stroke(Color.white.opacity(0.07), lineWidth: 1)
                        )
                    } else {
                        VStack(spacing: 8) {
                            ForEach(state.logs.prefix(6)) { log in
                                APILogRow(entry: log)
                            }
                        }
                    }
                }
            }
            .padding(20)
        }
        .background(Color(nsColor: .windowBackgroundColor))
    }

    private var apiHeroCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center) {
                HStack(spacing: 8) {
                    Circle()
                        .fill(state.isServerRunning ? Color.green : Color.red)
                        .frame(width: 10, height: 10)
                    Text(state.isServerRunning ? "OpenAI 兼容 API 服务运行中" : "API 服务已停止")
                        .font(.title3.weight(.semibold))
                }

                Spacer()

                Toggle(
                    "",
                    isOn: Binding(
                        get: { state.isServerRunning },
                        set: { _ in state.toggleAPIServer() }
                    )
                )
                .toggleStyle(.switch)
                .labelsHidden()
            }

            HStack(spacing: 10) {
                HStack(spacing: 6) {
                    Image(systemName: "network")
                        .foregroundStyle(.blue)
                    Text("\(state.apiBaseURL)/v1")
                        .font(.system(.callout, design: .monospaced))
                        .textSelection(.enabled)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(Color.black.opacity(0.32), in: RoundedRectangle(cornerRadius: 7))

                Button {
                    state.installBundledPSPlugin()
                } label: {
                    Label(
                        state.isPSPluginInstalled ? "更新 PS 插件" : "一键安装 PS 插件",
                        systemImage: state.isPSPluginInstalled ? "checkmark.seal.fill" : "square.and.arrow.down"
                    )
                }
                .buttonStyle(.borderedProminent)
                .tint(state.isPSPluginInstalled ? .green : .blue)

                Button {
                    state.copyPSPluginConfig()
                } label: {
                    Label("复制配置", systemImage: "doc.on.doc")
                }
                .buttonStyle(.bordered)

                Button {
                    state.toggleTunnel()
                } label: {
                    Label(
                        state.isTunnelRunning ? "关闭外网隧道" : "开启外网隧道",
                        systemImage: state.isTunnelRunning ? "icloud.slash" : "globe"
                    )
                }
                .buttonStyle(.bordered)

                Spacer()
            }

            if let tunnelURL = state.tunnelURL {
                HStack(spacing: 8) {
                    Image(systemName: "checkmark.seal.fill")
                        .foregroundStyle(.green)
                    Text("公网隧道地址：\(tunnelURL)")
                        .font(.system(.caption, design: .monospaced))
                        .textSelection(.enabled)
                    Button("复制") { state.copyBaseURLOnly() }
                        .buttonStyle(.link)
                        .font(.caption)
                }
            }

            if let err = state.serverError ?? state.tunnelError {
                Text(err)
                    .font(.caption)
                    .foregroundStyle(.red)
            }
        }
        .padding(16)
        .background(
            LinearGradient(
                colors: [Color.blue.opacity(0.14), Color.purple.opacity(0.08)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            ),
            in: RoundedRectangle(cornerRadius: 14)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .stroke(Color.white.opacity(0.12), lineWidth: 1)
        )
    }

    private var runtimeSetupBanner: some View {
        HStack(spacing: 12) {
            Image(systemName: "cpu")
                .font(.title2)
                .foregroundStyle(.blue)
            VStack(alignment: .leading, spacing: 3) {
                Text("首次使用：请先一键初始化 Apple Silicon 本地推理环境")
                    .font(.callout.weight(.semibold))
                Text("将使用本机 uv + Python 3.12 自动创建隔离环境（含 LaMa 0.4GB 极速消除与 Diffusers Metal MPS），不污染系统。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Button("一键初始化引擎") {
                Task { await state.installLocalRuntime(includeMLX: false) }
            }
            .buttonStyle(.borderedProminent)
            .disabled(state.isModelBusy)
        }
        .padding(14)
        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(Color.orange.opacity(0.35), lineWidth: 1)
        )
    }
}

struct DashboardModelCard: View {
    let spec: LocalModelSpec
    let isLoaded: Bool
    let isActive: Bool
    let isBusy: Bool
    let onSelectAndLoad: () -> Void

    private var tierColor: Color {
        switch spec.fitTier {
        case .ultraLight: return .green
        case .comfortable: return .blue
        case .heavy: return .orange
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(spec.fitTier.rawValue)
                    .font(.caption2.weight(.semibold))
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(tierColor.opacity(0.2), in: Capsule())
                    .foregroundStyle(tierColor)

                Spacer()

                if isLoaded {
                    Label("已加载", systemImage: "checkmark.circle.fill")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.green)
                }
            }

            Text(spec.displayName)
                .font(.headline)
                .lineLimit(1)

            Text(spec.subtitle)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)

            HStack(spacing: 8) {
                Label(String(format: "%.1f GB", spec.memoryGB), systemImage: "memorychip")
                Label(spec.estimatedSeconds, systemImage: "timer")
            }
            .font(.caption2)
            .foregroundStyle(.secondary)

            Spacer(minLength: 4)

            Button(action: onSelectAndLoad) {
                Text(isLoaded ? "当前激活" : (isActive ? "加载到显存" : "切换并加载"))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(isLoaded ? .green : .blue)
            .controlSize(.small)
            .disabled(isBusy)
        }
        .padding(12)
        .frame(maxWidth: .infinity, minHeight: 148, alignment: .topLeading)
        .background(Color.white.opacity(isActive ? 0.08 : 0.04), in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(isActive ? Color.blue.opacity(0.6) : Color.white.opacity(0.08), lineWidth: 1)
        )
    }
}

struct APILogRow: View {
    let entry: APILogEntry

    var body: some View {
        HStack(spacing: 12) {
            HStack(spacing: 4) {
                thumbnail(entry.inputImageData)
                Image(systemName: "arrow.right")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                thumbnail(entry.outputImageData)
            }

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(entry.endpoint)
                        .font(.system(.caption, design: .monospaced).weight(.semibold))
                    Text("· \(entry.modelId)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text(entry.errorMessage ?? entry.prompt)
                    .font(.caption)
                    .foregroundStyle(entry.isSuccess ? Color.primary : Color.red)
                    .lineLimit(1)
            }

            Spacer()

            VStack(alignment: .trailing, spacing: 3) {
                Text("\(entry.statusCode) \(entry.isSuccess ? "OK" : "ERR")")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(entry.isSuccess ? .green : .red)
                Text(String(format: "%.2fs", entry.durationSeconds))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(10)
        .background(Color.white.opacity(0.04), in: RoundedRectangle(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Color.white.opacity(0.07), lineWidth: 1)
        )
    }

    @ViewBuilder
    private func thumbnail(_ data: Data?) -> some View {
        if let data, let img = NSImage(data: data) {
            Image(nsImage: img)
                .resizable()
                .scaledToFill()
                .frame(width: 38, height: 38)
                .clipShape(RoundedRectangle(cornerRadius: 6))
        } else {
            RoundedRectangle(cornerRadius: 6)
                .fill(Color.white.opacity(0.06))
                .frame(width: 38, height: 38)
                .overlay(
                    Image(systemName: "photo")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                )
        }
    }
}
