import Foundation
import XCTest
@testable import LocalGenStudioCore

private final class MockAPIHandler: LocalAPIHandler, @unchecked Sendable {
    var logs: [APILogEntry] = []
    var lastEdit: ImageEditRequestPayload?

    func currentAPIKey() async -> String { "sk-unit-test" }
    func availableModelIds() async -> [String] { ["lama-cleaner", "sdxl-inpaint"] }
    func activeModelId() async -> String { "lama-cleaner" }
    func handleImageEdit(_ request: ImageEditRequestPayload) async throws -> [Data] {
        lastEdit = request
        return [request.imageData]
    }
    func handleImageGenerate(_ request: ImageGenerateRequestPayload) async throws -> [Data] {
        [Data([0x89, 0x50, 0x4E, 0x47])]
    }
    func recordLog(_ entry: APILogEntry) async {
        logs.append(entry)
    }
}

final class LocalAPIServerTests: XCTestCase {
    func testHTTPServerEndpointsEndToEnd() async throws {
        let handler = MockAPIHandler()
        let server = LocalAPIServer(handler: handler)
        let testPort: UInt16 = 18991
        try server.start(port: testPort, allowLAN: false)
        defer { server.stop() }

        try await Task.sleep(nanoseconds: 250_000_000)

        // 1. /health 免鉴权返回 200
        let (healthData, healthResp) = try await URLSession.shared.data(
            from: URL(string: "http://127.0.0.1:\(testPort)/health")!
        )
        XCTAssertEqual((healthResp as? HTTPURLResponse)?.statusCode, 200)
        let healthJson = try XCTUnwrap(JSONSerialization.jsonObject(with: healthData) as? [String: Any])
        XCTAssertEqual(healthJson["ok"] as? Bool, true)

        // 2. /v1/models 未带 Key 返回 401
        let (_, unauthResp) = try await URLSession.shared.data(
            from: URL(string: "http://127.0.0.1:\(testPort)/v1/models")!
        )
        XCTAssertEqual((unauthResp as? HTTPURLResponse)?.statusCode, 401)

        // 3. /v1/models 带正确 Bearer Key 返回模型列表
        var authReq = URLRequest(url: URL(string: "http://127.0.0.1:\(testPort)/v1/models")!)
        authReq.setValue("Bearer sk-unit-test", forHTTPHeaderField: "Authorization")
        let (modelsData, modelsResp) = try await URLSession.shared.data(for: authReq)
        XCTAssertEqual((modelsResp as? HTTPURLResponse)?.statusCode, 200)
        let modelsJson = try XCTUnwrap(JSONSerialization.jsonObject(with: modelsData) as? [String: Any])
        let list = try XCTUnwrap(modelsJson["data"] as? [[String: Any]])
        XCTAssertEqual(list.count, 2)
        XCTAssertEqual(list.first?["id"] as? String, "lama-cleaner")

        // 本机直连 GET /v1/ps-plugin/config 应返回 200
        var cfgReq = URLRequest(url: URL(string: "http://127.0.0.1:\(testPort)/v1/ps-plugin/config")!)
        cfgReq.setValue("Bearer sk-unit-test", forHTTPHeaderField: "Authorization")
        let (_, cfgResp) = try await URLSession.shared.data(for: cfgReq)
        XCTAssertEqual((cfgResp as? HTTPURLResponse)?.statusCode, 200)

        // 携带代理转发头访问 /v1/ps-plugin/config 必须拒绝 403
        var proxyReq = URLRequest(url: URL(string: "http://127.0.0.1:\(testPort)/v1/ps-plugin/config")!)
        proxyReq.setValue("Bearer sk-unit-test", forHTTPHeaderField: "Authorization")
        proxyReq.setValue("203.0.113.5", forHTTPHeaderField: "X-Forwarded-For")
        let (_, proxyResp) = try await URLSession.shared.data(for: proxyReq)
        XCTAssertEqual((proxyResp as? HTTPURLResponse)?.statusCode, 403)
    }

    func testEditForwardsParametersAndRepeatedReferences() async throws {
        let handler = MockAPIHandler()
        let server = LocalAPIServer(handler: handler)
        try server.start(port: 18992, allowLAN: false)
        defer { server.stop() }
        try await Task.sleep(nanoseconds: 250_000_000)
        var req = URLRequest(url: URL(string: "http://127.0.0.1:18992/v1/images/edits")!)
        req.httpMethod = "POST"
        req.setValue("Bearer sk-unit-test", forHTTPHeaderField: "Authorization")
        req.setValue("multipart/form-data; boundary=testBoundary", forHTTPHeaderField: "Content-Type")
        let fields = [("model", "sdxl-inpaint"), ("image", "main"), ("strength", "0.45"),
                      ("seed", "0"), ("negative_prompt", "blur"), ("reference_images", "A"),
                      ("reference_images", "B")]
        let parts = fields.map { key, value in
            "--testBoundary\r\nContent-Disposition: form-data; name=\"\(key)\"\r\n\r\n\(value)\r\n"
        }.joined()
        req.httpBody = Data((parts + "--testBoundary--\r\n").utf8)
        let (data, response) = try await URLSession.shared.data(for: req)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let edit = try XCTUnwrap(handler.lastEdit)
        XCTAssertEqual(edit.strength, 0.45)
        XCTAssertEqual(edit.seed, 0)
        XCTAssertEqual(edit.negativePrompt, "blur")
        XCTAssertEqual(edit.referenceImages, [Data("A".utf8), Data("B".utf8)])
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual((json["data"] as? [[String: Any]])?.first?["seed"] as? Int, 0)
    }

    func testPluginProfileRedactsSensitiveCustomHeaders() throws {
        var profile = PSPluginConfigProfile()
        profile.openaiApiKey = "sk-secret"
        profile.openaiCustomHeadersJson = "{\"Authorization\":\"Bearer sk-hdr\",\"x-api-key\":\"k1\",\"X-Safe\":\"ok\"}"
        let data = try profile.exportBundleData(
            localBaseURL: "http://127.0.0.1:8788",
            localAPIKey: "sk-localgen-m4",
            localModelId: "lama-cleaner",
            includeAPIKeys: false
        )
        let text = String(decoding: data, as: UTF8.self)
        XCTAssertFalse(text.contains("sk-secret"))
        XCTAssertFalse(text.contains("sk-hdr"))
        XCTAssertFalse(text.contains("x-api-key"))
        XCTAssertTrue(text.contains("X-Safe"))
    }

    func testRegisterPluginInPSJSONPreservesBOMAndCorruptedFiles() throws {
        let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }

        let psJson = tmpDir.appendingPathComponent("PS.json")
        // 1) 带 UTF-8 BOM + 已有其他插件 + 异常非标准条目
        let bomPayload = Data([0xEF, 0xBB, 0xBF]) + Data(
            "{\"plugins\":[{\"pluginId\":\"com.other.plugin\",\"name\":\"Other\"},\"unexpected-entry\"]}".utf8
        )
        try bomPayload.write(to: psJson)
        XCTAssertTrue(try PSPluginConfigProfile.registerPluginInPSJSON(at: psJson))
        let updatedText = try String(contentsOf: psJson, encoding: .utf8)
        XCTAssertTrue(updatedText.contains("com.other.plugin"))
        XCTAssertTrue(updatedText.contains("com.threepoint.ps.ai.genfill"))

        // 2) 损坏的 JSON 必须保持原样不被清空
        let corrupted = "{corrupted-json"
        try corrupted.write(to: psJson, atomically: true, encoding: .utf8)
        XCTAssertFalse(try PSPluginConfigProfile.registerPluginInPSJSON(at: psJson))
        XCTAssertEqual(try String(contentsOf: psJson, encoding: .utf8), corrupted)
    }

    func testFluxSchnellCatalogMarksInpaintUnsupported() {
        let flux = LocalModelSpec.catalog.first { $0.id == "flux-schnell-mlx" }
        XCTAssertNotNil(flux)
        XCTAssertEqual(flux?.supportsInpaint, false)
        XCTAssertEqual(flux?.supportsGenerate, true)
    }
}
