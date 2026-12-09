import SwiftUI

public struct SettingsView: View {
    @Bindable var state: AppState
    @State private var portInput: String = ""

    public init(state: AppState) {
        self.state = state
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("偏好设置")
                    .font(.title2.weight(.semibold))

                // API 网关设置
                GroupBox {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack {
                            Text("本地监听端口")
                                .frame(width: 150, alignment: .leading)
                            TextField("8788", text: $portInput)
                                .textFieldStyle(.roundedBorder)
                                .frame(width: 110)
                            Button("应用并重启服务") {
                                if let p = UInt16(portInput.trimmingCharacters(in: .whitespaces)), p >= 1024 {
                                    state.apiPort = p
                                    state.restartAPIServer()
                                    state.showToast("API 服务已切换至端口 \(p)")
                                }
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                            Spacer()
                        }

                        HStack {
                            Text("API Key（留空免密）")
                                .frame(width: 150, alignment: .leading)
                            TextField("sk-localgen-m4", text: $state.apiKey)
                                .textFieldStyle(.roundedBorder)
                                .frame(maxWidth: 280)
                            Spacer()
                        }

                        Toggle("允许局域网设备访问 (0.0.0.0)", isOn: $state.allowLAN)
                            .onChange(of: state.allowLAN) { _, _ in
                                state.restartAPIServer()
                            }
                    }
                    .padding(8)
                } label: {
                    Label("OpenAI 兼容 API 网关", systemImage: "network")
                        .font(.headline)
                }

                // M4 16GB 统一内存守护
                GroupBox {
                    VStack(alignment: .leading, spacing: 12) {
                        Toggle("启用空闲自动释放显存（保护 Photoshop 流畅）", isOn: $state.autoUnloadEnabled)

                        HStack {
                            Text("空闲等待时间")
                                .frame(width: 150, alignment: .leading)
                            Picker("", selection: $state.autoUnloadMinutes) {
                                Text("3 分钟").tag(3)
                                Text("5 分钟（推荐）").tag(5)
                                Text("10 分钟").tag(10)
                                Text("30 分钟").tag(30)
                            }
                            .labelsHidden()
                            .frame(width: 160)
                            Spacer()
                        }

                        Toggle("使用国内镜像源下载模型与依赖（清华 PyPI + hf-mirror）", isOn: $state.useChinaMirror)
                    }
                    .padding(8)
                } label: {
                    Label("Apple Silicon 16GB 内存守护", systemImage: "memorychip")
                        .font(.headline)
                }

                // Photoshop 对接快速指南
                GroupBox {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("1. 打开 Photoshop 2026 中的「AI 创成式生成」插件 → 点击右上角「设置」。")
                        Text("2. 找到「Image2 / OpenAI Images 兼容」卡片：")
                        Text("   • Base URL 填写：\(state.apiBaseURL)")
                            .font(.system(.caption, design: .monospaced))
                        Text("   • API Key 填写：\(state.apiKey.isEmpty ? "(留空或任意字符)" : state.apiKey)")
                            .font(.system(.caption, design: .monospaced))
                        Text("3. 点击「获取模型」选中 lama-cleaner（极速消除）或 sdxl-inpaint，点击保存即可离线免费修图！")
                        Button("一键复制以上配置") {
                            state.copyPSPluginConfig()
                        }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                        .padding(.top, 4)
                    }
                    .font(.caption)
                    .padding(8)
                } label: {
                    Label("Photoshop 2026 插件直连指南", systemImage: "sparkles")
                        .font(.headline)
                }
            }
            .padding(20)
        }
        .onAppear {
            portInput = "\(state.apiPort)"
        }
    }
}
