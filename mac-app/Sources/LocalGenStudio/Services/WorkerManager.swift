import Foundation
import LocalGenStudioCore

public enum RuntimeSetupState: Equatable {
    case notInstalled
    case installing(String)
    case ready
    case running
    case failed(String)
}

/// 托管隔离 Python/Metal 推理引擎（优先使用本机 uv + Python 3.12，零系统污染）
public final class WorkerManager: @unchecked Sendable {
    public private(set) var workerPort: Int = 18789
    private var workerProcess: Process?
    private let fm = FileManager.default

    deinit {
        stopWorker()
    }

    /// 探测本机真正空闲的回环端口（避免被旧的残留 Worker 进程抢占 18789 导致 Errno 48 与连错进程）
    private static func findAvailablePort(startingAt basePort: Int = 18789) -> Int {
        for candidate in basePort..<(basePort + 32) {
            let sock = socket(AF_INET, SOCK_STREAM, 0)
            guard sock >= 0 else { continue }
            defer { close(sock) }

            var reuse: Int32 = 1
            setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = in_port_t(UInt16(candidate).bigEndian)
            addr.sin_addr.s_addr = inet_addr("127.0.0.1")

            let bindResult = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.bind(sock, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            if bindResult == 0 {
                return candidate
            }
        }
        return basePort
    }

    public var appSupportDir: URL {
        let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("LocalGenStudio", isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    public var venvDir: URL {
        appSupportDir.appendingPathComponent("venv", isDirectory: true)
    }

    public var venvPythonPath: String {
        venvDir.appendingPathComponent("bin/python").path
    }

    public var isVenvInstalled: Bool {
        fm.isExecutableFile(atPath: venvPythonPath)
    }

    public var workerScriptURL: URL? {
        // 1. 优先从 Bundle.module 查找（SwiftPM / .app 内嵌资源）
        if let url = Bundle.module.url(forResource: "inference_worker", withExtension: "py", subdirectory: "worker") {
            return url
        }
        // 2. 兜底路径：App Resources/worker
        if let url = Bundle.main.url(forResource: "inference_worker", withExtension: "py", subdirectory: "worker") {
            return url
        }
        return nil
    }

    /// 查找本机 uv 或 Python 3.10+
    private func findUVPath() -> String? {
        let candidates = [
            NSHomeDirectory() + "/.local/bin/uv",
            "/opt/homebrew/bin/uv",
            "/usr/local/bin/uv"
        ]
        return candidates.first(where: { fm.isExecutableFile(atPath: $0) })
    }

    private func findSystemPython() -> String {
        let candidates = [
            NSHomeDirectory() + "/.local/bin/python3.12",
            "/opt/homebrew/bin/python3.12",
            "/opt/homebrew/bin/python3.11",
            "/opt/homebrew/bin/python3",
            "/usr/local/bin/python3",
            "/usr/bin/python3"
        ]
        return candidates.first(where: { fm.isExecutableFile(atPath: $0) }) ?? "/usr/bin/python3"
    }

    /// 一键自动创建独立 venv 并安装基础 Apple Silicon 推理依赖（LaMa + Diffusers MPS + FastAPI）
    public func installRuntime(
        useChinaMirror: Bool,
        includeMLX: Bool,
        onProgress: @escaping @Sendable (String) -> Void
    ) async throws {
        let uvPath = findUVPath()
        let pythonPath = findSystemPython()

        if !isVenvInstalled {
            onProgress("正在创建独立 Python 隔离环境...")
            if let uv = uvPath {
                try await runShell(
                    executable: uv,
                    arguments: ["venv", venvDir.path, "--python", "3.12"],
                    onOutput: onProgress
                )
            } else {
                try await runShell(
                    executable: pythonPath,
                    arguments: ["-m", "venv", venvDir.path],
                    onOutput: onProgress
                )
            }
        }

        var packages = [
            "fastapi",
            "uvicorn",
            "pydantic",
            "pillow",
            "numpy",
            "torch",
            "torchvision",
            "opencv-python-headless",
            "diffusers",
            "transformers",
            "accelerate",
            "safetensors"
        ]
        if includeMLX {
            packages.append("mflux")
        }

        onProgress("正在安装 Apple Silicon (Metal MPS / LaMa / Diffusers) 推理依赖...")

        if let uv = uvPath {
            var args = ["pip", "install", "--python", venvPythonPath]
            if useChinaMirror {
                args += ["--index-url", "https://pypi.tuna.tsinghua.edu.cn/simple"]
            }
            args += packages
            try await runShell(executable: uv, arguments: args, onOutput: onProgress)
        } else {
            var args = ["-m", "pip", "install", "--upgrade"]
            if useChinaMirror {
                args += ["-i", "https://pypi.tuna.tsinghua.edu.cn/simple"]
            }
            args += packages
            try await runShell(executable: venvPythonPath, arguments: args, onOutput: onProgress)
        }

        onProgress("独立推理运行环境安装完成！")
    }

    /// 启动常驻推理子进程
    public func startWorker(useChinaMirror: Bool, onLog: @escaping @Sendable (String) -> Void) async throws {
        if let proc = workerProcess, proc.isRunning {
            if await pingWorker() { return }
        }
        stopWorker()

        guard isVenvInstalled else {
            throw NSError(
                domain: "LocalGenStudio",
                code: 1001,
                userInfo: [NSLocalizedDescriptionKey: "本地推理运行环境尚未初始化，请先在「模型库」点击「一键初始化引擎」。"]
            )
        }

        guard let scriptURL = workerScriptURL else {
            throw NSError(
                domain: "LocalGenStudio",
                code: 1002,
                userInfo: [NSLocalizedDescriptionKey: "未找到内嵌的 inference_worker.py 脚本。"]
            )
        }

        let chosenPort = Self.findAvailablePort(startingAt: 18789)
        self.workerPort = chosenPort

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: venvPythonPath)
        proc.arguments = [scriptURL.path]

        var env = ProcessInfo.processInfo.environment
        env["WORKER_PORT"] = "\(chosenPort)"
        env["PYTHONUNBUFFERED"] = "1"
        env["PYTORCH_ENABLE_MPS_FALLBACK"] = "1"
        if useChinaMirror {
            env["HF_ENDPOINT"] = "https://hf-mirror.com"
        }
        proc.environment = env

        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if !data.isEmpty, let text = String(data: data, encoding: .utf8) {
                let line = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !line.isEmpty {
                    onLog(line)
                }
            }
        }

        try proc.run()
        self.workerProcess = proc

        // 等待 Worker HTTP 就绪（最长 15 秒；若进程已提前退出则立即中止）
        for _ in 0..<30 {
            if !proc.isRunning {
                break
            }
            if await pingWorker() {
                return
            }
            try await Task.sleep(nanoseconds: 500_000_000)
        }

        throw NSError(
            domain: "LocalGenStudio",
            code: 1003,
            userInfo: [NSLocalizedDescriptionKey: "本地推理服务启动超时，请查看日志输出。"]
        )
    }

    public func stopWorker() {
        if let proc = workerProcess, proc.isRunning {
            proc.terminate()
        }
        workerProcess = nil
    }

    public func pingWorker() async -> Bool {
        guard let url = URL(string: "http://127.0.0.1:\(workerPort)/status") else { return false }
        var req = URLRequest(url: url)
        req.timeoutInterval = 1.5
        do {
            let (_, resp) = try await URLSession.shared.data(for: req)
            return (resp as? HTTPURLResponse)?.statusCode == 200
        } catch {
            return false
        }
    }

    public func loadModel(_ spec: LocalModelSpec, useChinaMirror: Bool) async throws {
        try await postWorkerJSON(
            path: "/load",
            body: [
                "model_id": spec.id,
                "repo_id": spec.repoId,
                "backend": spec.backend.rawValue,
                "hf_endpoint": useChinaMirror ? "https://hf-mirror.com" : ""
            ],
            timeout: 600
        )
    }

    public func unloadModel() async {
        _ = try? await postWorkerJSON(path: "/unload", body: [:], timeout: 10)
    }

    public func runEdit(
        spec: LocalModelSpec,
        request: ImageEditRequestPayload,
        useChinaMirror: Bool
    ) async throws -> [Data] {
        var body: [String: Any] = [
            "model_id": spec.id,
            "repo_id": spec.repoId,
            "backend": spec.backend.rawValue,
            "prompt": request.prompt,
            "image_b64": request.imageData.base64EncodedString(),
            "count": request.count,
            "quality": request.quality,
            "size": request.size,
            "hf_endpoint": useChinaMirror ? "https://hf-mirror.com" : ""
        ]
        body["references_b64"] = request.referenceImages.map { $0.base64EncodedString() }
        body["negative_prompt"] = request.negativePrompt
        if let strength = request.strength { body["strength"] = strength }
        if let seed = request.seed { body["seed"] = seed }
        if let mask = request.maskData {
            body["mask_b64"] = mask.base64EncodedString()
        }

        let response = try await postWorkerJSON(path: "/edit", body: body, timeout: 600)
        guard let list = response["images_b64"] as? [String], !list.isEmpty else {
            throw NSError(
                domain: "LocalGenStudio",
                code: 1004,
                userInfo: [NSLocalizedDescriptionKey: "推理引擎未返回图像数据"]
            )
        }
        return list.compactMap { Data(base64Encoded: $0) }
    }

    public func runGenerate(
        spec: LocalModelSpec,
        request: ImageGenerateRequestPayload,
        useChinaMirror: Bool
    ) async throws -> [Data] {
        let body: [String: Any] = [
            "model_id": spec.id,
            "repo_id": spec.repoId,
            "backend": spec.backend.rawValue,
            "prompt": request.prompt,
            "count": request.count,
            "size": request.size,
            "hf_endpoint": useChinaMirror ? "https://hf-mirror.com" : ""
        ]
        let response = try await postWorkerJSON(path: "/generate", body: body, timeout: 600)
        guard let list = response["images_b64"] as? [String], !list.isEmpty else {
            throw NSError(
                domain: "LocalGenStudio",
                code: 1004,
                userInfo: [NSLocalizedDescriptionKey: "推理引擎未返回图像数据"]
            )
        }
        return list.compactMap { Data(base64Encoded: $0) }
    }

    @discardableResult
    private func postWorkerJSON(path: String, body: [String: Any], timeout: TimeInterval) async throws -> [String: Any] {
        let url = URL(string: "http://127.0.0.1:\(workerPort)\(path)")!
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = timeout
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)

        let (data, resp) = try await URLSession.shared.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 500
        let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        if code >= 400 {
            let detail = (json["detail"] as? String) ?? String(data: data, encoding: .utf8) ?? "HTTP \(code)"
            throw NSError(domain: "LocalGenStudio", code: code, userInfo: [NSLocalizedDescriptionKey: detail])
        }
        return json
    }

    private func runShell(
        executable: String,
        arguments: [String],
        onOutput: @escaping @Sendable (String) -> Void
    ) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: executable)
            proc.arguments = arguments

            let pipe = Pipe()
            proc.standardOutput = pipe
            proc.standardError = pipe

            pipe.fileHandleForReading.readabilityHandler = { handle in
                let data = handle.availableData
                if !data.isEmpty, let str = String(data: data, encoding: .utf8) {
                    let lastLine = str.split(separator: "\n").last.map(String.init) ?? ""
                    if !lastLine.isEmpty {
                        onOutput(lastLine)
                    }
                }
            }

            proc.terminationHandler = { finished in
                pipe.fileHandleForReading.readabilityHandler = nil
                if finished.terminationStatus == 0 {
                    continuation.resume()
                } else {
                    continuation.resume(
                        throwing: NSError(
                            domain: "LocalGenStudio",
                            code: Int(finished.terminationStatus),
                            userInfo: [NSLocalizedDescriptionKey: "安装命令失败（退出码 \(finished.terminationStatus)）"]
                        )
                    )
                }
            }

            do {
                try proc.run()
            } catch {
                continuation.resume(throwing: error)
            }
        }
    }
}
