import LocalGenStudioCore
import SwiftUI

public struct APIConfigHubView: View {
    @Bindable var state: AppState

    @State private var includeAPIKeys = true
    @State private var showOpenAIKey = false
    @State private var showNanoKey = false
    @State private var showAdvancedLocal = false

    @State private var testingOpenAI = false
    @State private var openaiStatus: (ok: Bool, message: String)? = nil
    @State private var openaiModels: [String] = []

    @State private var testingNano = false
    @State private var nanoStatus: (ok: Bool, message: String)? = nil
    @State private var nanoModels: [String] = []

    public init(state: AppState) {
        self.state = state
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                headerSection
                exportActionCard
                activeProviderCard
                openaiCard
                nanoBananaCard
                localGenAutoCard
                thirdPartyLocalSection
            }
            .padding(24)
        }
        .background(Color(nsColor: .windowBackgroundColor))
    }

    private var headerSection: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("PS 插件 API 配置中心")
                .font(.title2.bold())
            Text("在桌面端统一管理云端中转站（Image2 / OpenAI / Nano Banana）与本机引擎，一键导出为 Photoshop 插件可用的配置文件，或在 PS 插件内直接一键同步。")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
    }

    private var exportActionCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("一键导出 / 同步到 Photoshop 插件", systemImage: "square.and.arrow.up.on.square")
                    .font(.headline)
                Spacer()
                Toggle("导出时包含 API Key", isOn: $includeAPIKeys)
                    .toggleStyle(.checkbox)
                    .font(.caption)
            }

            HStack(spacing: 10) {
                Button {
                    state.exportPluginConfigToFile(includeAPIKeys: includeAPIKeys)
                } label: {
                    Label("一键导出插件配置 (.json)", systemImage: "arrow.down.doc.fill")
                }
                .buttonStyle(.borderedProminent)

                Button {
                    state.copyPluginConfigBundle(includeAPIKeys: includeAPIKeys)
                } label: {
                    Label("复制配置码", systemImage: "doc.on.clipboard")
                }
                .buttonStyle(.bordered)

                Button {
                    state.importPluginConfigFromFile()
                } label: {
                    Label("导入已有 JSON", systemImage: "tray.and.arrow.down")
                }
                .buttonStyle(.bordered)
            }

            Text("提示：保持 LocalGen Studio 运行时，打开 PS 插件「设置」页点击「从 App 一键同步」即可免文件瞬间同步全部配置；分享给他人时可取消勾选「包含 API Key」。")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(16)
        .background(Color.accentColor.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.accentColor.opacity(0.28), lineWidth: 1))
    }

    private var activeProviderCard: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text("插件默认激活引擎")
                    .font(.headline)
                Text("导出或同步到 PS 插件后默认选中的修图引擎")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Picker("", selection: $state.pluginProfile.activeProvider) {
                Text("LocalGen Studio (本机引擎)").tag("localgen-studio")
                Text("Image2 / OpenAI 兼容").tag("openai-image")
                Text("Nano Banana (Gemini)").tag("nano-banana")
                Text("本地 ComfyUI").tag("comfyui")
                Text("本地 SD WebUI").tag("sd-webui")
            }
            .frame(width: 240)
        }
        .padding(16)
        .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 12))
    }

    private var openaiCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Image2 / OpenAI 兼容（含国内中转站）", systemImage: "cloud.fill")
                    .font(.headline)
                Spacer()
                Button {
                    Task {
                        testingOpenAI = true
                        let res = await state.fetchRemoteModels(
                            baseUrl: state.pluginProfile.openaiBaseUrl,
                            apiKey: state.pluginProfile.openaiApiKey,
                            isGeminiNative: false
                        )
                        openaiStatus = (res.ok, res.message)
                        openaiModels = res.models
                        testingOpenAI = false
                    }
                } label: {
                    if testingOpenAI {
                        ProgressView().controlSize(.small)
                    } else {
                        Text("测试并获取模型")
                    }
                }
                .buttonStyle(.bordered)
                .disabled(testingOpenAI)
            }

            labeledField("Base URL", text: $state.pluginProfile.openaiBaseUrl, placeholder: "https://api.openai.com 或中转站地址")
            secretField("API Key", text: $state.pluginProfile.openaiApiKey, isVisible: $showOpenAIKey, placeholder: "sk-...")

            HStack(spacing: 12) {
                labeledField("模型名称 (Model ID)", text: $state.pluginProfile.openaiModel, placeholder: "gpt-image-1 / gpt-image-2")
                VStack(alignment: .leading, spacing: 4) {
                    Text("默认画质")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Picker("", selection: $state.pluginProfile.openaiQuality) {
                        Text("auto").tag("auto")
                        Text("low").tag("low")
                        Text("medium").tag("medium")
                        Text("high").tag("high")
                    }
                    .labelsHidden()
                    .frame(width: 110)
                }
            }

            if !openaiModels.isEmpty {
                HStack {
                    Text("快速选用模型：")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Picker("", selection: $state.pluginProfile.openaiModel) {
                        ForEach(openaiModels.prefix(60), id: \.self) { model in
                            Text(model).tag(model)
                        }
                    }
                    .labelsHidden()
                }
            }

            if let status = openaiStatus {
                Text(status.message)
                    .font(.caption)
                    .foregroundStyle(status.ok ? .green : .orange)
            }
        }
        .padding(16)
        .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 12))
    }

    private var nanoBananaCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Nano Banana (Gemini Image)", systemImage: "sparkles")
                    .font(.headline)
                Spacer()
                Button {
                    Task {
                        testingNano = true
                        let res = await state.fetchRemoteModels(
                            baseUrl: state.pluginProfile.nanoBaseUrl,
                            apiKey: state.pluginProfile.nanoApiKey,
                            isGeminiNative: state.pluginProfile.nanoProtocol == "gemini-native"
                        )
                        nanoStatus = (res.ok, res.message)
                        nanoModels = res.models
                        testingNano = false
                    }
                } label: {
                    if testingNano {
                        ProgressView().controlSize(.small)
                    } else {
                        Text("测试并获取模型")
                    }
                }
                .buttonStyle(.bordered)
                .disabled(testingNano)
            }

            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("协议模式")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Picker("", selection: $state.pluginProfile.nanoProtocol) {
                        Text("Google Gemini 原生").tag("gemini-native")
                        Text("EvoLink / 异步图像接口").tag("evolink-async")
                        Text("第三方中转 (OpenAI Chat)").tag("openai-chat-compat")
                    }
                    .labelsHidden()
                }
                labeledField("模型名称 (Model ID)", text: $state.pluginProfile.nanoModel, placeholder: "gemini-2.5-flash-image")
            }

            labeledField("Base URL", text: $state.pluginProfile.nanoBaseUrl, placeholder: "https://generativelanguage.googleapis.com")
            secretField("API Key", text: $state.pluginProfile.nanoApiKey, isVisible: $showNanoKey, placeholder: "AIza... 或 sk-...")

            if !nanoModels.isEmpty {
                HStack {
                    Text("快速选用模型：")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Picker("", selection: $state.pluginProfile.nanoModel) {
                        ForEach(nanoModels.prefix(60), id: \.self) { model in
                            Text(model).tag(model)
                        }
                    }
                    .labelsHidden()
                }
            }

            if let status = nanoStatus {
                Text(status.message)
                    .font(.caption)
                    .foregroundStyle(status.ok ? .green : .orange)
            }
        }
        .padding(16)
        .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 12))
    }

    private var localGenAutoCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("LocalGen Studio (本机引擎 · 自动联动)", systemImage: "desktopcomputer")
                    .font(.headline)
                Spacer()
                Text("导出时自动写入")
                    .font(.caption2)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color.green.opacity(0.18), in: Capsule())
                    .foregroundStyle(.green)
            }
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 4) {
                GridRow {
                    Text("Base URL").foregroundStyle(.secondary)
                    Text(state.apiBaseURL).font(.system(.callout, design: .monospaced))
                }
                GridRow {
                    Text("API Key").foregroundStyle(.secondary)
                    Text(state.apiKey).font(.system(.callout, design: .monospaced))
                }
                GridRow {
                    Text("当前模型").foregroundStyle(.secondary)
                    Text(state.loadedModelId ?? state.activeModelId).font(.system(.callout, design: .monospaced))
                }
            }
            .font(.callout)
        }
        .padding(16)
        .background(.quaternary.opacity(0.25), in: RoundedRectangle(cornerRadius: 12))
    }

    private var thirdPartyLocalSection: some View {
        DisclosureGroup("其他本地引擎地址（ComfyUI / SD WebUI，可选）", isExpanded: $showAdvancedLocal) {
            VStack(alignment: .leading, spacing: 10) {
                labeledField("ComfyUI Base URL", text: $state.pluginProfile.comfyuiBaseUrl, placeholder: "http://127.0.0.1:8188")
                labeledField("SD WebUI Base URL", text: $state.pluginProfile.sdWebuiBaseUrl, placeholder: "http://127.0.0.1:7860")
            }
            .padding(.top, 8)
        }
        .padding(14)
        .background(.quaternary.opacity(0.22), in: RoundedRectangle(cornerRadius: 12))
    }

    private func labeledField(_ label: String, text: Binding<String>, placeholder: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.caption)
                .foregroundStyle(.secondary)
            TextField(placeholder, text: text)
                .textFieldStyle(.roundedBorder)
        }
    }

    private func secretField(_ label: String, text: Binding<String>, isVisible: Binding<Bool>, placeholder: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.caption)
                .foregroundStyle(.secondary)
            HStack(spacing: 8) {
                if isVisible.wrappedValue {
                    TextField(placeholder, text: text)
                        .textFieldStyle(.roundedBorder)
                } else {
                    SecureField(placeholder, text: text)
                        .textFieldStyle(.roundedBorder)
                }
                Button(isVisible.wrappedValue ? "隐藏" : "显示") {
                    isVisible.wrappedValue.toggle()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }
        }
    }
}
