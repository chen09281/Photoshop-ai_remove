import LocalGenStudioCore
import SwiftUI

public struct MainWindowView: View {
    @Bindable var state: AppState

    public init(state: AppState) {
        self.state = state
    }

    public var body: some View {
        NavigationSplitView {
            VStack(spacing: 0) {
                // 品牌头
                HStack(spacing: 10) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 8)
                            .fill(
                                LinearGradient(
                                    colors: [Color.blue, Color.purple],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                )
                            )
                            .frame(width: 30, height: 30)
                        Image(systemName: "sparkles")
                            .foregroundStyle(.white)
                            .font(.system(size: 14, weight: .semibold))
                    }
                    VStack(alignment: .leading, spacing: 1) {
                        Text("LocalGen Studio")
                            .font(.headline)
                        Text("本地 AI 修图引擎")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                }
                .padding(.horizontal, 14)
                .padding(.top, 12)
                .padding(.bottom, 10)

                List(SidebarTab.allCases, selection: $state.selectedTab) { tab in
                    Label(tab.rawValue, systemImage: tab.systemImage)
                        .tag(tab)
                }
                .listStyle(.sidebar)

                Divider()

                // 底部 M4 16GB 统一内存实时卡片
                MemoryGaugeCard(
                    snapshot: state.memorySnapshot,
                    hasLoadedModel: state.loadedModelId != nil,
                    onRelease: {
                        Task { await state.unloadMemoryNow() }
                    }
                )
                .padding(12)
            }
            .navigationSplitViewColumnWidth(min: 215, ideal: 235, max: 270)
        } detail: {
            ZStack(alignment: .bottom) {
                Group {
                    switch state.selectedTab {
                    case .dashboard:
                        DashboardView(state: state)
                    case .apiHub:
                        APIConfigHubView(state: state)
                    case .models:
                        ModelLibraryView(state: state)
                    case .playground:
                        PlaygroundView(state: state)
                    case .logs:
                        LogsGalleryView(state: state)
                    case .settings:
                        SettingsView(state: state)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                if let toast = state.toastMessage {
                    HStack(spacing: 8) {
                        Image(systemName: toast.contains("失败") || toast.contains("错误") ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                            .foregroundStyle(toast.contains("失败") || toast.contains("错误") ? .orange : .green)
                        Text(toast.count > 140 ? String(toast.prefix(140)) + "..." : toast)
                            .font(.callout)
                            .lineLimit(3)
                            .multilineTextAlignment(.leading)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .frame(maxWidth: 460)
                    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.white.opacity(0.16), lineWidth: 1))
                    .shadow(radius: 10)
                    .padding(.bottom, 18)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .animation(.easeInOut(duration: 0.2), value: state.toastMessage)
        }
        .frame(minWidth: 920, minHeight: 620)
        .preferredColorScheme(.dark)
    }
}

struct MemoryGaugeCard: View {
    let snapshot: MemorySnapshot
    let hasLoadedModel: Bool
    let onRelease: () -> Void

    private var accentColor: Color {
        switch snapshot.pressure {
        case .safe: return .green
        case .warning: return .orange
        case .critical: return .red
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack {
                Image(systemName: "memorychip")
                    .foregroundStyle(accentColor)
                Text(snapshot.chipLabel.replacingOccurrences(of: "Apple ", with: ""))
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                Spacer()
                Text(String(format: "%.0f GB", snapshot.totalGB))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }

            ProgressView(value: min(1.0, max(0.0, snapshot.usageRatio)))
                .tint(accentColor)

            HStack {
                Text(String(format: "已用 %.1f / %.0f GB", snapshot.usedGB, snapshot.totalGB))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Spacer()
                Text(snapshot.pressure.rawValue)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(accentColor)
            }

            if hasLoadedModel {
                Button(action: onRelease) {
                    Label("立即释放显存", systemImage: "trash.slash")
                        .font(.caption2)
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }
        }
        .padding(10)
        .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Color.white.opacity(0.08), lineWidth: 1)
        )
    }
}
