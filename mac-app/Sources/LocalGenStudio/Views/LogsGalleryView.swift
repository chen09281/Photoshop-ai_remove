import AppKit
import LocalGenStudioCore
import SwiftUI

public struct LogsGalleryView: View {
    @Bindable var state: AppState
    @State private var selectedEntry: APILogEntry? = nil

    public init(state: AppState) {
        self.state = state
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("API 调用日志与生成画廊")
                        .font(.title2.weight(.semibold))
                    Text("记录来自 Photoshop 2026 插件或本地测试台的每次调用与前后对比图像。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if !state.logs.isEmpty {
                    Button("清空记录") {
                        state.logs.removeAll()
                        selectedEntry = nil
                    }
                    .buttonStyle(.bordered)
                }
            }

            if state.logs.isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: "photo.stack")
                        .font(.system(size: 36))
                        .foregroundStyle(.secondary)
                    Text("暂无生成记录")
                        .font(.headline)
                    Text("从 Photoshop 发起生成或在「本地修图测试台」测试后，历史记录会自动出现在这里。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                HSplitView {
                    ScrollView {
                        VStack(spacing: 8) {
                            ForEach(state.logs) { entry in
                                APILogRow(entry: entry)
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 10)
                                            .stroke(
                                                selectedEntry?.id == entry.id ? Color.blue : Color.clear,
                                                lineWidth: 2
                                            )
                                    )
                                    .onTapGesture {
                                        selectedEntry = entry
                                    }
                            }
                        }
                        .padding(.trailing, 8)
                    }
                    .frame(minWidth: 340)

                    // 右侧详情预览
                    VStack(alignment: .leading, spacing: 12) {
                        if let entry = selectedEntry ?? state.logs.first {
                            HStack {
                                Text("\(entry.endpoint) · \(entry.modelId)")
                                    .font(.headline)
                                Spacer()
                                if let outData = entry.outputImageData {
                                    Button {
                                        saveImageToDisk(outData)
                                    } label: {
                                        Label("导出 PNG", systemImage: "square.and.arrow.down")
                                    }
                                    .buttonStyle(.borderedProminent)
                                    .controlSize(.small)
                                }
                            }

                            Text("提示词：\(entry.prompt)")
                                .font(.caption)
                                .foregroundStyle(.secondary)

                            if let err = entry.errorMessage {
                                Text("错误信息：\(err)")
                                    .font(.caption)
                                    .foregroundStyle(.red)
                            }

                            HStack(spacing: 10) {
                                imagePane(title: "原图输入", data: entry.inputImageData)
                                imagePane(title: "AI 输出", data: entry.outputImageData)
                            }
                        }
                    }
                    .padding(.leading, 10)
                    .frame(minWidth: 320, maxHeight: .infinity, alignment: .top)
                }
            }
        }
        .padding(20)
    }

    @ViewBuilder
    private func imagePane(title: String, data: Data?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.caption2)
                .foregroundStyle(.secondary)
            ZStack {
                RoundedRectangle(cornerRadius: 8)
                    .fill(Color.black.opacity(0.3))
                if let data, let img = NSImage(data: data) {
                    Image(nsImage: img)
                        .resizable()
                        .scaledToFit()
                } else {
                    Text("无图像")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 8))
        }
    }

    private func saveImageToDisk(_ data: Data) {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.png]
        panel.nameFieldStringValue = "localgen_output.png"
        if panel.runModal() == .OK, let url = panel.url {
            try? data.write(to: url)
            state.showToast("已导出图像至 \(url.lastPathComponent)")
        }
    }
}
