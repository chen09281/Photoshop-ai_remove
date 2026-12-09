import Foundation
import XCTest
@testable import LocalGenStudioCore

private final class MockAPIHandler: LocalAPIHandler, @unchecked Sendable {
    var logs: [APILogEntry] = []

    func currentAPIKey() async -> String { "sk-unit-test" }
    func availableModelIds() async -> [String] { ["lama-cleaner", "sdxl-inpaint"] }
    func activeModelId() async -> String { "lama-cleaner" }
    func handleImageEdit(_ request: ImageEditRequestPayload) async throws -> [Data] {
        [request.imageData]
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
    }
}
