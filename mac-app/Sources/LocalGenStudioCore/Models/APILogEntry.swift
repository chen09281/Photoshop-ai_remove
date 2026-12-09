import Foundation

/// 单次 API 调用或本地测试台修图记录
public struct APILogEntry: Identifiable, Sendable {
    public let id: UUID
    public let timestamp: Date
    public let endpoint: String
    public let modelId: String
    public let prompt: String
    public let statusCode: Int
    public let durationSeconds: Double
    public let inputImageData: Data?
    public let outputImageData: Data?
    public let errorMessage: String?

    public init(
        id: UUID = UUID(),
        timestamp: Date = Date(),
        endpoint: String,
        modelId: String,
        prompt: String,
        statusCode: Int,
        durationSeconds: Double,
        inputImageData: Data? = nil,
        outputImageData: Data? = nil,
        errorMessage: String? = nil
    ) {
        self.id = id
        self.timestamp = timestamp
        self.endpoint = endpoint
        self.modelId = modelId
        self.prompt = prompt
        self.statusCode = statusCode
        self.durationSeconds = durationSeconds
        self.inputImageData = inputImageData
        self.outputImageData = outputImageData
        self.errorMessage = errorMessage
    }

    public var isSuccess: Bool {
        (200..<300).contains(statusCode)
    }
}
