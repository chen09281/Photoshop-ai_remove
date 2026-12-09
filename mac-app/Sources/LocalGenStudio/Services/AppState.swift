import AppKit
import Foundation
import LocalGenStudioCore
import Observation

public enum SidebarTab: String, CaseIterable, Identifiable {
    case dashboard = "控制台与 API"
    case models = "模型库"
    case playground = "本地修图测试台"
    case logs = "调用日志与画廊"
    case settings = "偏好设置"

    public var id: String { rawValue }

    public var systemImage: String {
        switch self {
        case .dashboard: return "bolt.horizontal.circle"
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
        Model ID: \(activeModelId)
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

    private static var psPluginTargetURL: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base
            .appendingPathComponent("Adobe/UXP/Plugins/External/com.threepoint.ps.ai.genfill_1.0.0", isDirectory: true)
    }

    private static func checkPSPluginInstalled() -> Bool {
        FileManager.default.fileExists(atPath: psPluginTargetURL.appendingPathComponent("manifest.json").path)
    }

    public func installBundledPSPlugin() {
        let fm = FileManager.default
        guard let resURL = Bundle.main.resourceURL else {
            showToast("未找到应用内置资源目录")
            return
        }
        let bundled = resURL.appendingPathComponent("ps-plugin", isDirectory: true)
        guard fm.fileExists(atPath: bundled.appendingPathComponent("manifest.json").path) else {
            showToast("当前应用包未内置 PS 插件资源")
            return
        }

        let target = Self.psPluginTargetURL
        do {
            try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            if fm.fileExists(atPath: target.path) {
                try fm.removeItem(at: target)
            }
            try fm.copyItem(at: bundled, to: target)
            isPSPluginInstalled = true
            showToast("PS 插件安装成功！请完全退出并重启 Photoshop，在「增效工具 -> AI 创成式生成」中打开。")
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
        activeModelId
    }

    public func handleImageEdit(_ request: ImageEditRequestPayload) async throws -> [Data] {
        lastActivityDate = Date()
        let spec = models.first(where: { $0.id == request.modelId }) ?? activeModelSpec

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
        let spec = models.first(where: { $0.id == request.modelId }) ?? activeModelSpec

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
}
