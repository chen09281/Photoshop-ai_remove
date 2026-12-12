import Foundation

/// 与 Photoshop UXP 插件 (ps-ai-genfill-config-v1) 完全对齐的聚合 API 配置模型
public struct PSPluginConfigProfile: Codable, Sendable, Equatable {
    public var activeProvider: String = "localgen-studio"

    // Nano Banana (Gemini Image)
    public var nanoEnabled: Bool = true
    public var nanoBaseUrl: String = "https://generativelanguage.googleapis.com"
    public var nanoApiKey: String = ""
    public var nanoModel: String = "gemini-2.5-flash-image"
    public var nanoProtocol: String = "gemini-native"
    public var nanoCustomHeadersJson: String = ""

    // Image2 / OpenAI 兼容（含第三方中转站）
    public var openaiEnabled: Bool = true
    public var openaiBaseUrl: String = "https://api.openai.com"
    public var openaiApiKey: String = ""
    public var openaiModel: String = "gpt-image-1"
    public var openaiQuality: String = "auto"
    public var openaiCustomHeadersJson: String = ""

    // 可选本地第三方引擎地址
    public var comfyuiBaseUrl: String = "http://127.0.0.1:8188"
    public var sdWebuiBaseUrl: String = "http://127.0.0.1:7860"

    public init() {}

    /// 脱敏自定义请求头 JSON，移除 Authorization / x-api-key / token / cookie 等敏感凭证头
    public static func redactSensitiveHeadersJson(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let data = trimmed.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return ""
        }
        let pattern = "(?i)(auth|api[-_]?key|token|secret|cookie|bearer|credential|pass)"
        var clean: [String: Any] = [:]
        for (k, v) in obj {
            if k.range(of: pattern, options: .regularExpression) != nil {
                continue
            }
            clean[k] = v
        }
        guard !clean.isEmpty,
              let out = try? JSONSerialization.data(withJSONObject: clean, options: [.sortedKeys]),
              let str = String(data: out, encoding: .utf8) else {
            return ""
        }
        return str
    }

    /// 导出为 PS 插件可直接导入/同步的 ps-ai-genfill-config-v1 JSON 数据
    public func exportBundleData(
        localBaseURL: String,
        localAPIKey: String,
        localModelId: String,
        includeAPIKeys: Bool = true,
        source: String = "LocalGen Studio (macOS)"
    ) throws -> Data {
        let iso = ISO8601DateFormatter().string(from: Date())
        let payload: [String: Any] = [
            "schema": "ps-ai-genfill-config-v1",
            "exportedAt": iso,
            "source": source,
            "config": [
                "activeProvider": activeProvider,
                "nanoBanana": [
                    "enabled": nanoEnabled,
                    "baseUrl": nanoBaseUrl.trimmingCharacters(in: .whitespacesAndNewlines),
                    "apiKey": includeAPIKeys ? nanoApiKey.trimmingCharacters(in: .whitespacesAndNewlines) : "",
                    "model": nanoModel.trimmingCharacters(in: .whitespacesAndNewlines),
                    "protocol": nanoProtocol,
                    "customHeadersJson": includeAPIKeys
                        ? nanoCustomHeadersJson.trimmingCharacters(in: .whitespacesAndNewlines)
                        : Self.redactSensitiveHeadersJson(nanoCustomHeadersJson),
                ],
                "openaiImage": [
                    "enabled": openaiEnabled,
                    "baseUrl": openaiBaseUrl.trimmingCharacters(in: .whitespacesAndNewlines),
                    "apiKey": includeAPIKeys ? openaiApiKey.trimmingCharacters(in: .whitespacesAndNewlines) : "",
                    "model": openaiModel.trimmingCharacters(in: .whitespacesAndNewlines),
                    "quality": openaiQuality,
                    "customHeadersJson": includeAPIKeys
                        ? openaiCustomHeadersJson.trimmingCharacters(in: .whitespacesAndNewlines)
                        : Self.redactSensitiveHeadersJson(openaiCustomHeadersJson),
                ],
                "localgenStudio": [
                    "enabled": true,
                    "baseUrl": localBaseURL.trimmingCharacters(in: .whitespacesAndNewlines),
                    "apiKey": includeAPIKeys ? localAPIKey.trimmingCharacters(in: .whitespacesAndNewlines) : "",
                    "model": localModelId.trimmingCharacters(in: .whitespacesAndNewlines),
                    "quality": "auto",
                    "customHeadersJson": "",
                ],
                "comfyui": [
                    "enabled": true,
                    "baseUrl": comfyuiBaseUrl.trimmingCharacters(in: .whitespacesAndNewlines),
                ],
                "sdWebui": [
                    "enabled": true,
                    "baseUrl": sdWebuiBaseUrl.trimmingCharacters(in: .whitespacesAndNewlines),
                ],
            ],
        ]
        return try JSONSerialization.data(
            withJSONObject: payload,
            options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        )
    }

    /// 从 PS 插件或本应用导出的 JSON 合并解析
    public mutating func mergeFromBundleData(_ data: Data) throws {
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw NSError(domain: "PSPluginConfigProfile", code: 1, userInfo: [NSLocalizedDescriptionKey: "不是有效的 JSON 对象"])
        }
        let cfg = (root["config"] as? [String: Any]) ?? root

        if let active = cfg["activeProvider"] as? String, !active.isEmpty {
            activeProvider = active
        }
        if let nano = cfg["nanoBanana"] as? [String: Any] {
            if let v = nano["enabled"] as? Bool { nanoEnabled = v }
            if let v = nano["baseUrl"] as? String, !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { nanoBaseUrl = v.trimmingCharacters(in: .whitespacesAndNewlines) }
            if let v = nano["apiKey"] as? String, !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { nanoApiKey = v.trimmingCharacters(in: .whitespacesAndNewlines) }
            if let v = nano["model"] as? String, !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { nanoModel = v.trimmingCharacters(in: .whitespacesAndNewlines) }
            if let v = nano["protocol"] as? String, !v.isEmpty { nanoProtocol = v }
            if let v = nano["customHeadersJson"] as? String { nanoCustomHeadersJson = v }
        }
        if let openai = cfg["openaiImage"] as? [String: Any] {
            if let v = openai["enabled"] as? Bool { openaiEnabled = v }
            if let v = openai["baseUrl"] as? String, !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { openaiBaseUrl = v.trimmingCharacters(in: .whitespacesAndNewlines) }
            if let v = openai["apiKey"] as? String, !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { openaiApiKey = v.trimmingCharacters(in: .whitespacesAndNewlines) }
            if let v = openai["model"] as? String, !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { openaiModel = v.trimmingCharacters(in: .whitespacesAndNewlines) }
            if let v = openai["quality"] as? String, !v.isEmpty { openaiQuality = v }
            if let v = openai["customHeadersJson"] as? String { openaiCustomHeadersJson = v }
        }
        if let comfy = cfg["comfyui"] as? [String: Any],
           let v = comfy["baseUrl"] as? String, !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            comfyuiBaseUrl = v.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let sd = cfg["sdWebui"] as? [String: Any],
           let v = sd["baseUrl"] as? String, !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            sdWebuiBaseUrl = v.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    /// 安全向 Adobe UXP 的 PluginsInfo/v1/PS.json 注册本插件：
    /// - 兼容带 UTF-8 BOM 的文件
    /// - 解析失败或结构异常时严禁按空配置重写，完整保留其他插件记录
    public static func registerPluginInPSJSON(at jsonURL: URL) throws -> Bool {
        let fm = FileManager.default
        guard fm.fileExists(atPath: jsonURL.path) else {
            return false
        }
        var rawData = try Data(contentsOf: jsonURL)
        // 兼容 UTF-8 BOM (EF BB BF)
        if rawData.count >= 3, rawData[0] == 0xEF, rawData[1] == 0xBB, rawData[2] == 0xBF {
            rawData = rawData.subdata(in: 3..<rawData.count)
        }
        guard let parsed = try? JSONSerialization.jsonObject(with: rawData),
              var rootObj = parsed as? [String: Any] else {
            return false
        }

        var plugins: [Any]
        if let existing = rootObj["plugins"] {
            guard let list = existing as? [Any] else {
                return false
            }
            plugins = list
        } else {
            plugins = []
        }

        let entry: [String: Any] = [
            "hostMinVersion": "24.5.0",
            "name": "AI 创成式生成",
            "path": "$PLUGIN_FOLDER/External/com.threepoint.ps.ai.genfill_1.0.0",
            "pluginId": "com.threepoint.ps.ai.genfill",
            "status": "enabled",
            "type": "uxp",
            "versionString": "1.0.0",
        ]

        if let idx = plugins.firstIndex(where: { (($0 as? [String: Any])?["pluginId"] as? String) == "com.threepoint.ps.ai.genfill" }) {
            plugins[idx] = entry
        } else {
            plugins.append(entry)
        }
        rootObj["plugins"] = plugins

        let outData = try JSONSerialization.data(withJSONObject: rootObj, options: [.prettyPrinted, .sortedKeys])
        try outData.write(to: jsonURL, options: .atomic)
        return true
    }
}
