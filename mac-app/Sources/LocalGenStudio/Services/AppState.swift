import AppKit
import Foundation
import LocalGenStudioCore
import Observation
import UniformTypeIdentifiers

public enum SidebarTab: String, CaseIterable, Identifiable {
    case dashboard = "控制台与 API"
    case apiHub = "API 配置与导出"
    case models = "模型库"
    case playground = "本地修图测试台"
    case logs = "调用日志与画廊"
    case settings = "偏好设置"

    public var id: String { rawValue }

    public var systemImage: String {
        switch self {
        case .dashboard: return "bolt.horizontal.circle"
        case .apiHub: return "key.horizontal"
        case .models: return "square.stack.3d.up"
        case .playground: return "wand.and.stars"
        case .logs: return "photo.on.rectangle.angled"
        case .settings: return "gearshape"
        }
    }
}

@MainActor
@Observable
public final class AppState: LocalAPIHandler {
    // 导航
    public var selectedTab: SidebarTab = .dashboard

    // API 服务配置（自动持久化到 UserDefaults）
    public var apiPort: UInt16 {
        didSet { UserDefaults.standard.set(Int(apiPort), forKey: "lg_apiPort") }
    }
    public var apiKey: String {
        didSet { UserDefaults.standard.set(apiKey, forKey: "lg_apiKey") }
    }
    public var allowLAN: Bool {
        didSet { UserDefaults.standard.set(allowLAN, forKey: "lg_allowLAN") }
    }
    public var useChinaMirror: Bool {
        didSet { UserDefaults.standard.set(useChinaMirror, forKey: "lg_useChinaMirror") }
    }
    public var autoUnloadMinutes: Int {
        didSet { UserDefaults.standard.set(autoUnloadMinutes, forKey: "lg_autoUnloadMinutes") }
    }
    public var autoUnloadEnabled: Bool {
        didSet { UserDefaults.standard.set(autoUnloadEnabled, forKey: "lg_autoUnloadEnabled") }
    }
    public var pluginProfile: PSPluginConfigProfile {
        didSet {
            if let data = try? JSONEncoder().encode(pluginProfile) {
                UserDefaults.standard.set(data, forKey: "lg_psPluginProfile_v1")
            }
        }
    }

    // 运行时状态
    public var isServerRunning = false
    public var serverError: String?
    public var memorySnapshot: MemorySnapshot = MemoryMonitor.captureSnapshot()

    public var models: [LocalModelSpec] = LocalModelSpec.catalog
    public var activeModelId: String = "lama-cleaner"
    public var loadedModelId: String? = nil
    public var isModelBusy = false

    public var runtimeState: RuntimeSetupState = .notInstalled
    public var runtimeLogLines: [String] = []

    public var tunnelURL: String? = nil
    public var tunnelError: String? = nil
    public var isTunnelRunning = false

    public var logs: [APILogEntry] = []
    public var toastMessage: String? = nil
    public var isPSPluginInstalled: Bool = false

    private var lastActivityDate: Date = Date()
    private var apiServer: LocalAPIServer?
    public let workerManager = WorkerManager()
    private let tunnelManager = TunnelManager()
    private var monitorTimer: Timer?

    public init() {
        let defaults = UserDefaults.standard
        let savedPort = defaults.integer(forKey: "lg_apiPort")
        self.apiPort = savedPort > 0 ? UInt16(savedPort) : 8788
        self.apiKey = defaults.string(forKey: "lg_apiKey") ?? "sk-localgen-m4"
        self.allowLAN = defaults.bool(forKey: "lg_allowLAN")
        self.useChinaMirror = defaults.object(forKey: "lg_useChinaMirror") == nil
            ? true
            : defaults.bool(forKey: "lg_useChinaMirror")
        let savedUnload = defaults.integer(forKey: "lg_autoUnloadMinutes")
        self.autoUnloadMinutes = savedUnload > 0 ? savedUnload : 5
        self.autoUnloadEnabled = defaults.object(forKey: "lg_autoUnloadEnabled") == nil
            ? true
            : defaults.bool(forKey: "lg_autoUnloadEnabled")
        if let profileData = defaults.data(forKey: "lg_psPluginProfile_v1"),
           let decoded = try? JSONDecoder().decode(PSPluginConfigProfile.self, from: profileData) {
            self.pluginProfile = decoded
        } else {
            self.pluginProfile = PSPluginConfigProfile()
        }

        self.runtimeState = workerManager.isVenvInstalled ? .ready : .notInstalled
        self.isPSPluginInstalled = Self.checkPSPluginInstalled()
        self.apiServer = LocalAPIServer(handler: self)

        startMonitors()
        startAPIServer()
    }

    public var apiBaseURL: String {
        "http://127.0.0.1:\(apiPort)"
    }

    public var activeModelSpec: LocalModelSpec {
        models.first(where: { $0.id == activeModelId }) ?? models[0]
    }

    private func startMonitors() {
        monitorTimer?.invalidate()
        monitorTimer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.memorySnapshot = MemoryMonitor.captureSnapshot()
                await self.checkAutoUnloadIfNeeded()
            }
        }
    }

    private func checkAutoUnloadIfNeeded() async {
        guard autoUnloadEnabled,
              loadedModelId != nil,
              !isModelBusy else { return }
        let idleSeconds = Date().timeIntervalSince(lastActivityDate)
        if idleSeconds >= Double(autoUnloadMinutes * 60) {
            await unloadMemoryNow(reason: "已空闲 \(autoUnloadMinutes) 分钟，自动释放模型显存以保障 Photoshop 流畅")
        }
    }

    public func startAPIServer() {
        do {
            try apiServer?.start(port: apiPort, allowLAN: allowLAN)
            isServerRunning = true
            serverError = nil
        } catch {
            isServerRunning = false
            serverError = "端口 \(apiPort) 启动失败: \(error.localizedDescription)"
        }
    }

    public func stopAPIServer() {
        apiServer?.stop()
        isServerRunning = false
    }

    public func toggleAPIServer() {
        if isServerRunning {
            stopAPIServer()
        } else {
            startAPIServer()
        }
    }

    public func restartAPIServer() {
        stopAPIServer()
        startAPIServer()
    }

    public func copyPSPluginConfig() {
        let text = """
        Base URL: \(tunnelURL ?? apiBaseURL)
        API Key: \(apiKey)
        Model ID: \(loadedModelId ?? activeModelId)
        """
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        showToast("已复制 PS 插件配置（地址、Key 与模型 ID）")
    }

    public func copyBaseURLOnly() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(tunnelURL ?? apiBaseURL, forType: .string)
        showToast("已复制 API 地址: \(tunnelURL ?? apiBaseURL)")
    }

    public func showToast(_ msg: String) {
        toastMessage = msg
        Task {
            try? await Task.sleep(nanoseconds: 2_800_000_000)
            if toastMessage == msg {
                toastMessage = nil
            }
        }
    }

    public func appendRuntimeLog(_ line: String) {
        runtimeLogLines.append(line)
        if runtimeLogLines.count > 120 {
            runtimeLogLines.removeFirst(runtimeLogLines.count - 120)
        }
    }

    public func installLocalRuntime(includeMLX: Bool = false) async {
        guard !isModelBusy else { return }
        isModelBusy = true
        runtimeState = .installing("正在准备独立 Apple Silicon 运行环境...")
        appendRuntimeLog("开始初始化 LocalGen Studio 独立推理环境...")

        do {
            try await workerManager.installRuntime(
                useChinaMirror: useChinaMirror,
                includeMLX: includeMLX
            ) { [weak self] msg in
                Task { @MainActor [weak self] in
                    self?.runtimeState = .installing(msg)
                    self?.appendRuntimeLog(msg)
                }
            }
            runtimeState = .ready
            showToast("推理环境初始化成功，现在可以加载模型了！")
        } catch {
            runtimeState = .failed(error.localizedDescription)
            appendRuntimeLog("安装失败: \(error.localizedDescription)")
        }
        isModelBusy = false
    }

    public func loadModel(_ spec: LocalModelSpec) async {
        guard !isModelBusy else { return }
        activeModelId = spec.id

        // 16GB 统一内存安全保护：加载重型模型前若当前已用内存过高，先主动释放旧模型
        if spec.memoryGB >= 9.0 && memorySnapshot.availableGB < 5.0 {
            await workerManager.unloadModel()
            memorySnapshot = MemoryMonitor.captureSnapshot()
        }

        isModelBusy = true
        lastActivityDate = Date()
        defer { isModelBusy = false }

        do {
            if !workerManager.isVenvInstalled {
                showToast("请先点击「一键初始化引擎」安装推理依赖")
                return
            }
            try await workerManager.startWorker(useChinaMirror: useChinaMirror) { [weak self] line in
                Task { @MainActor [weak self] in
                    self?.appendRuntimeLog(line)
                }
            }
            runtimeState = .running
            try await workerManager.loadModel(spec, useChinaMirror: useChinaMirror)
            loadedModelId = spec.id
            memorySnapshot = MemoryMonitor.captureSnapshot()
            showToast("已加载模型：\(spec.displayName)")
        } catch {
            appendRuntimeLog("加载模型失败: \(error.localizedDescription)")
            showToast("加载失败：\(error.localizedDescription)")
        }
    }

    public func unloadMemoryNow(reason: String = "已释放模型显存") async {
        await workerManager.unloadModel()
        loadedModelId = nil
        memorySnapshot = MemoryMonitor.captureSnapshot()
        showToast(reason)
    }

    public func toggleTunnel() {
        if isTunnelRunning {
            tunnelManager.stop()
            isTunnelRunning = false
            tunnelURL = nil
            tunnelError = nil
            showToast("已关闭 Cloudflare 外网隧道")
        } else {
            tunnelError = nil
            tunnelManager.start(
                localPort: apiPort,
                onURLFound: { [weak self] url in
                    Task { @MainActor [weak self] in
                        self?.tunnelURL = url
                        self?.isTunnelRunning = true
                        self?.showToast("外网隧道已就绪: \(url)")
                    }
                },
                onError: { [weak self] err in
                    Task { @MainActor [weak self] in
                        self?.tunnelError = err
                        self?.isTunnelRunning = false
                    }
                }
            )
        }
    }

    private static var uxpBaseURL: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("Adobe/UXP", isDirectory: true)
    }

    private static var psPluginTargetURL: URL {
        uxpBaseURL.appendingPathComponent("Plugins/External/com.threepoint.ps.ai.genfill_1.0.0", isDirectory: true)
    }

    private static var psPluginsInfoJSONURL: URL {
        uxpBaseURL.appendingPathComponent("PluginsInfo/v1/PS.json", isDirectory: false)
    }

    private static func checkPSPluginInstalled() -> Bool {
        let fm = FileManager.default
        let hasManifest = fm.fileExists(atPath: psPluginTargetURL.appendingPathComponent("manifest.json").path)
        let hasBundle = fm.fileExists(atPath: psPluginTargetURL.appendingPathComponent("bundle.js").path)
        return hasManifest && hasBundle
    }

    /// 若目标 Mac 已存在 Adobe UXP 的 PluginsInfo/v1/PS.json，安全注册本插件（兼容 BOM，异常绝不覆盖清空其他插件）
    private static func registerInPSPluginsInfoIfPresent() throws -> Bool {
        try PSPluginConfigProfile.registerPluginInPSJSON(at: psPluginsInfoJSONURL)
    }

    private static func copyDirectoryWritable(from src: URL, to dst: URL) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: dst, withIntermediateDirectories: true)
        let items = try fm.contentsOfDirectory(at: src, includingPropertiesForKeys: [.isDirectoryKey], options: [])
        for item in items {
            let values = try item.resourceValues(forKeys: [.isDirectoryKey])
            let destItem = dst.appendingPathComponent(item.lastPathComponent)
            if values.isDirectory == true {
                try copyDirectoryWritable(from: item, to: destItem)
            } else {
                let data = try Data(contentsOf: item)
                try data.write(to: destItem, options: .atomic)
                try? fm.setAttributes([.posixPermissions: 0o644], ofItemAtPath: destItem.path)
            }
        }
        try? fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dst.path)
    }

    public func installBundledPSPlugin() {
        let fm = FileManager.default
        let candidates = [
            Bundle.main.resourceURL?.appendingPathComponent("ps-plugin", isDirectory: true),
            Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/ps-plugin", isDirectory: true),
        ].compactMap { $0 }

        guard let bundled = candidates.first(where: {
            fm.fileExists(atPath: $0.appendingPathComponent("manifest.json").path)
        }) else {
            showToast("当前应用包未内置 PS 插件资源，请确认使用完整版 LocalGenStudio.app")
            return
        }

        let target = Self.psPluginTargetURL
        do {
            try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            if fm.fileExists(atPath: target.path) {
                try? fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: target.path)
                try fm.removeItem(at: target)
            }
            try Self.copyDirectoryWritable(from: bundled, to: target)
            let updatedRegistry = try Self.registerInPSPluginsInfoIfPresent()

            guard Self.checkPSPluginInstalled() else {
                showToast("安装校验失败：未在目标目录检测到完整插件文件")
                return
            }
            isPSPluginInstalled = true
            let extra = updatedRegistry ? "（已同步更新 PS.json 注册表）" : ""
            showToast("PS 插件安装成功\(extra)！请彻底退出(Cmd+Q)并重启 Photoshop，在「增效工具 -> AI 创成式生成」中打开。")
        } catch {
            showToast("安装 PS 插件失败：\(error.localizedDescription)")
        }
    }

    public func shutdownAll() {
        stopAPIServer()
        tunnelManager.stop()
        workerManager.stopWorker()
    }

    // MARK: - LocalAPIHandler

    public func currentAPIKey() async -> String {
        apiKey
    }

    public func availableModelIds() async -> [String] {
        models.map(\.id)
    }

    public func activeModelId() async -> String {
        loadedModelId ?? activeModelId
    }

    public func handleImageEdit(_ request: ImageEditRequestPayload) async throws -> [Data] {
        lastActivityDate = Date()
        guard let spec = models.first(where: { $0.id == request.modelId }) else {
            throw NSError(domain: "LocalGenStudio", code: 400,
                          userInfo: [NSLocalizedDescriptionKey: "未知的本地模型 ID：\(request.modelId)"])
        }

        try await workerManager.startWorker(useChinaMirror: useChinaMirror) { [weak self] line in
            Task { @MainActor [weak self] in
                self?.appendRuntimeLog(line)
            }
        }
        runtimeState = .running
        isModelBusy = true
        defer {
            isModelBusy = false
            lastActivityDate = Date()
            memorySnapshot = MemoryMonitor.captureSnapshot()
        }

        let results = try await workerManager.runEdit(
            spec: spec,
            request: request,
            useChinaMirror: useChinaMirror
        )
        loadedModelId = spec.id
        return results
    }

    public func handleImageGenerate(_ request: ImageGenerateRequestPayload) async throws -> [Data] {
        lastActivityDate = Date()
        guard let spec = models.first(where: { $0.id == request.modelId }) else {
            throw NSError(domain: "LocalGenStudio", code: 400,
                          userInfo: [NSLocalizedDescriptionKey: "未知的本地模型 ID：\(request.modelId)"])
        }

        try await workerManager.startWorker(useChinaMirror: useChinaMirror) { [weak self] line in
            Task { @MainActor [weak self] in
                self?.appendRuntimeLog(line)
            }
        }
        runtimeState = .running
        isModelBusy = true
        defer {
            isModelBusy = false
            lastActivityDate = Date()
            memorySnapshot = MemoryMonitor.captureSnapshot()
        }

        let results = try await workerManager.runGenerate(
            spec: spec,
            request: request,
            useChinaMirror: useChinaMirror
        )
        loadedModelId = spec.id
        return results
    }

    public func recordLog(_ entry: APILogEntry) async {
        logs.insert(entry, at: 0)
        if logs.count > 50 {
            logs.removeLast(logs.count - 50)
        }
    }

    public func psPluginConfigJSON() async -> Data {
        let modelId = loadedModelId ?? activeModelId
        return (try? pluginProfile.exportBundleData(
            localBaseURL: apiBaseURL,
            localAPIKey: apiKey,
            localModelId: modelId,
            includeAPIKeys: true,
            source: "LocalGen Studio (macOS)"
        )) ?? Data("{\"schema\":\"ps-ai-genfill-config-v1\",\"config\":{}}".utf8)
    }

    public func exportPluginConfigToFile(includeAPIKeys: Bool) {
        let panel = NSSavePanel()
        panel.title = "导出 Photoshop 插件 API 配置"
        panel.nameFieldStringValue = "ps-ai-genfill-config.json"
        panel.allowedContentTypes = [.json]
        panel.canCreateDirectories = true

        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            let data = try pluginProfile.exportBundleData(
                localBaseURL: apiBaseURL,
                localAPIKey: apiKey,
                localModelId: loadedModelId ?? activeModelId,
                includeAPIKeys: includeAPIKeys,
                source: "LocalGen Studio (macOS)"
            )
            try data.write(to: url, options: .atomic)
            showToast("已导出插件配置到 \(url.lastPathComponent)，可在 PS 插件设置页直接导入")
        } catch {
            showToast("导出配置失败: \(error.localizedDescription)")
        }
    }

    public func copyPluginConfigBundle(includeAPIKeys: Bool) {
        do {
            let data = try pluginProfile.exportBundleData(
                localBaseURL: apiBaseURL,
                localAPIKey: apiKey,
                localModelId: loadedModelId ?? activeModelId,
                includeAPIKeys: includeAPIKeys,
                source: "LocalGen Studio (macOS)"
            )
            let text = String(data: data, encoding: .utf8) ?? "{}"
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            showToast("已复制插件配置 JSON，打开 PS 插件点「粘贴配置码」即可导入")
        } catch {
            showToast("复制配置失败: \(error.localizedDescription)")
        }
    }

    public func importPluginConfigFromFile() {
        let panel = NSOpenPanel()
        panel.title = "导入 Photoshop 插件配置 (.json)"
        panel.allowedContentTypes = [.json]
        panel.allowsMultipleSelection = false

        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            let data = try Data(contentsOf: url)
            var next = pluginProfile
            try next.mergeFromBundleData(data)
            pluginProfile = next
            showToast("已导入 \(url.lastPathComponent) 中的 API 配置")
        } catch {
            showToast("导入配置失败: \(error.localizedDescription)")
        }
    }

    /// 测试云端 API 连通性并拉取可用模型列表（OpenAI /v1/models 或 Gemini /v1beta/models）
    public func fetchRemoteModels(baseUrl: String, apiKey: String, isGeminiNative: Bool) async -> (ok: Bool, message: String, models: [String]) {
        let cleanBase = baseUrl.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let cleanKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanBase.isEmpty else {
            return (false, "请先填写 Base URL", [])
        }
        guard !cleanKey.isEmpty else {
            return (false, "请先填写 API Key", [])
        }

        let targetURLString: String
        if isGeminiNative {
            targetURLString = "\(cleanBase)/v1beta/models?key=\(cleanKey)"
        } else if cleanBase.hasSuffix("/v1") {
            targetURLString = "\(cleanBase)/models"
        } else {
            targetURLString = "\(cleanBase)/v1/models"
        }

        guard let url = URL(string: targetURLString) else {
            return (false, "Base URL 格式无效", [])
        }

        var req = URLRequest(url: url)
        req.timeoutInterval = 15
        if !isGeminiNative {
            req.setValue("Bearer \(cleanKey)", forHTTPHeaderField: "Authorization")
        }

        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard (200..<300).contains(code) else {
                let snippet = String(data: data.prefix(120), encoding: .utf8) ?? ""
                return (false, "连接失败 (HTTP \(code)) \(snippet)", [])
            }
            var found: [String] = []
            if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if let items = obj["data"] as? [[String: Any]] {
                    found = items.compactMap { $0["id"] as? String }
                } else if let items = obj["models"] as? [[String: Any]] {
                    found = items.compactMap { ($0["name"] as? String)?.replacingOccurrences(of: "models/", with: "") }
                }
            }
            // 将图像模型置顶方便选择
            let sorted = found.sorted { a, b in
                let aImg = a.lowercased().contains("image") || a.lowercased().contains("flux") || a.lowercased().contains("dall") || a.lowercased().contains("banana")
                let bImg = b.lowercased().contains("image") || b.lowercased().contains("flux") || b.lowercased().contains("dall") || b.lowercased().contains("banana")
                if aImg != bImg { return aImg }
                return a < b
            }
            return (true, "连接成功，共获取到 \(sorted.count) 个模型", sorted)
        } catch {
            return (false, "网络错误: \(error.localizedDescription)", [])
        }
    }
}
