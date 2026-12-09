import AppKit
import LocalGenStudioCore
import SwiftUI

/// 常驻 macOS 顶部菜单栏的极简快捷控制弹窗（MenuBarExtra）
public struct MenuBarPopoverView: View {
    @Bindable var state: AppState
    @Environment(\.openWindow) private var openWindow

    public init(state: AppState) {
        self.state = state
    }

    private var memColor: Color {
        switch state.memorySnapshot.pressure {
        case .safe: return .green
        case .warning: return .orange
        case .critical: return .red
        }
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // 顶部状态与总开关
            HStack {
                Circle()
                    .fill(state.isServerRunning ? Color.green : Color.red)
                    .frame(width: 8, height: 8)
                Text(state.isServerRunning ? "LocalGen API · 运行中" : "LocalGen API · 已停止")
                    .font(.headline)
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
                .controlSize(.small)
            }

            Divider()

            // 当前模型快捷切换
            VStack(alignment: .leading, spacing: 4) {
                Text("当前默认模型")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Picker("", selection: $state.activeModelId) {
                    ForEach(state.models) { m in
                        Text("\(m.displayName) (\(String(format: "%.1fGB", m.memoryGB)))")
                            .tag(m.id)
                    }
                }
                .labelsHidden()
            }

            // M4 16GB 内存条
            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text("M4 统一内存：\(String(format: "%.1f / %.0f GB", state.memorySnapshot.usedGB, state.memorySnapshot.totalGB))")
                        .font(.caption)
                    Spacer()
                    Text(state.memorySnapshot.pressure.rawValue)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(memColor)
                }
                ProgressView(value: min(1.0, max(0.0, state.memorySnapshot.usageRatio)))
                    .tint(memColor)

                Button {
                    Task { await state.unloadMemoryNow() }
                } label: {
                    Label("立即释放显存（保护 Photoshop）", systemImage: "trash.slash")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(state.loadedModelId == nil)
            }

            Divider()

            // 快捷操作
            VStack(spacing: 6) {
                Button {
                    state.copyBaseURLOnly()
                } label: {
                    Label("复制 API 地址 (\(state.apiBaseURL))", systemImage: "doc.on.doc")
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)

                HStack(spacing: 8) {
                    Button {
                        openWindow(id: "main")
                        NSApp.activate(ignoringOtherApps: true)
                    } label: {
                        Text("打开主窗口")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)

                    Button(role: .destructive) {
                        state.shutdownAll()
                        NSApp.terminate(nil)
                    } label: {
                        Text("退出服务")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            }
        }
        .padding(14)
        .frame(width: 290)
        .preferredColorScheme(.dark)
    }
}
