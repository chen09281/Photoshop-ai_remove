import Foundation

/// 可选的 Cloudflare Tunnel (cloudflared) 外网穿透管理器
public final class TunnelManager: @unchecked Sendable {
    private var process: Process?
    private let fm = FileManager.default

    public var isRunning: Bool {
        process?.isRunning == true
    }

    private func findCloudflared() -> String? {
        let candidates = [
            "/opt/homebrew/bin/cloudflared",
            "/usr/local/bin/cloudflared",
            NSHomeDirectory() + "/.local/bin/cloudflared"
        ]
        return candidates.first(where: { fm.isExecutableFile(atPath: $0) })
    }

    public func start(
        localPort: UInt16,
        onURLFound: @escaping @Sendable (String) -> Void,
        onError: @escaping @Sendable (String) -> Void
    ) {
        stop()
        guard let bin = findCloudflared() else {
            onError("本机未安装 cloudflared，请在终端执行 `brew install cloudflared` 后再开启外网隧道。")
            return
        }

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: bin)
        proc.arguments = ["tunnel", "--url", "http://127.0.0.1:\(localPort)"]

        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = pipe

        let regex = try? NSRegularExpression(pattern: #"https://[-a-z0-9]+\.trycloudflare\.com"#)
        pipe.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            guard !data.isEmpty, let text = String(data: data, encoding: .utf8) else { return }
            if let regex,
               let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
               let range = Range(match.range, in: text) {
                onURLFound(String(text[range]))
            }
        }

        do {
            try proc.run()
            self.process = proc
        } catch {
            onError("启动隧道失败: \(error.localizedDescription)")
        }
    }

    public func stop() {
        if let proc = process, proc.isRunning {
            proc.terminate()
        }
        process = nil
    }
}
