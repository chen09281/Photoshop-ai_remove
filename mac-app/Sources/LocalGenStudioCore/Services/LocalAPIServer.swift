import Foundation
import Network

public struct ImageEditRequestPayload: Sendable {
    public let modelId: String
    public let prompt: String
    public let imageData: Data
    public let maskData: Data?
    public let referenceImages: [Data]
    public let strength: Double?
    public let seed: Int?
    public let negativePrompt: String
    public let count: Int
    public let quality: String
    public let size: String

    public init(
        modelId: String,
        prompt: String,
        imageData: Data,
        maskData: Data?,
        count: Int,
        quality: String,
        size: String,
        referenceImages: [Data] = [],
        strength: Double? = nil,
        seed: Int? = nil,
        negativePrompt: String = ""
    ) {
        self.modelId = modelId
        self.prompt = prompt
        self.imageData = imageData
        self.maskData = maskData
        self.referenceImages = referenceImages
        self.strength = strength
        self.seed = seed
        self.negativePrompt = negativePrompt
        self.count = count
        self.quality = quality
        self.size = size
    }
}

public struct ImageGenerateRequestPayload: Sendable {
    public let modelId: String
    public let prompt: String
    public let count: Int
    public let size: String

    public init(modelId: String, prompt: String, count: Int, size: String) {
        self.modelId = modelId
        self.prompt = prompt
        self.count = count
        self.size = size
    }
}

public protocol LocalAPIHandler: AnyObject, Sendable {
    func currentAPIKey() async -> String
    func availableModelIds() async -> [String]
    func activeModelId() async -> String
    func handleImageEdit(_ request: ImageEditRequestPayload) async throws -> [Data]
    func handleImageGenerate(_ request: ImageGenerateRequestPayload) async throws -> [Data]
    func recordLog(_ entry: APILogEntry) async
    func psPluginConfigJSON() async -> Data
}

public extension LocalAPIHandler {
    func psPluginConfigJSON() async -> Data {
        Data("{\"schema\":\"ps-ai-genfill-config-v1\",\"config\":{}}".utf8)
    }
}

/// 基于 macOS 原生 Network.framework 的零依赖 OpenAI 兼容 HTTP API 网关
public final class LocalAPIServer: @unchecked Sendable {
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "com.localgenstudio.apiserver", qos: .userInitiated)
    private weak var handler: LocalAPIHandler?

    public private(set) var isRunning = false
    public private(set) var port: UInt16 = 8788

    public init(handler: LocalAPIHandler) {
        self.handler = handler
    }

    public func start(port: UInt16, allowLAN: Bool = false) throws {
        stop()
        self.port = port

        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        let nwPort = NWEndpoint.Port(rawValue: port)!

        let newListener: NWListener
        if allowLAN {
            newListener = try NWListener(using: params, on: nwPort)
        } else {
            params.requiredLocalEndpoint = NWEndpoint.hostPort(
                host: NWEndpoint.Host("127.0.0.1"),
                port: nwPort
            )
            newListener = try NWListener(using: params)
        }

        newListener.newConnectionHandler = { [weak self] connection in
            self?.handleConnection(connection)
        }

        newListener.start(queue: queue)
        self.listener = newListener
        self.isRunning = true
    }

    public func stop() {
        listener?.cancel()
        listener = nil
        isRunning = false
    }

    private func handleConnection(_ connection: NWConnection) {
        connection.start(queue: queue)
        receiveHTTPRequest(on: connection, buffer: Data())
    }

    private func receiveHTTPRequest(on connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] chunk, _, isComplete, error in
            guard let self else {
                connection.cancel()
                return
            }

            var accumulated = buffer
            if let chunk, !chunk.isEmpty {
                accumulated.append(chunk)
            }

            if let error {
                _ = error
                connection.cancel()
                return
            }

            // 限制单次请求体最大 36 MB（足以覆盖高分辨率原图+蒙版）
            if accumulated.count > 36 * 1024 * 1024 {
                self.sendJSON(
                    on: connection,
                    status: 413,
                    payload: ["error": ["message": "Payload too large (max 36MB)"]]
                )
                return
            }

            if let parsed = Self.tryParseCompleteHTTPRequest(from: accumulated) {
                Task {
                    await self.dispatch(request: parsed, on: connection)
                }
                return
            }

            if isComplete {
                connection.cancel()
            } else {
                self.receiveHTTPRequest(on: connection, buffer: accumulated)
            }
        }
    }

    struct RawHTTPRequest {
        let method: String
        let path: String
        let headers: [String: String]
        let body: Data
    }

    static func tryParseCompleteHTTPRequest(from data: Data) -> RawHTTPRequest? {
        guard let sep = "\r\n\r\n".data(using: .utf8),
              let sepRange = data.range(of: sep) else {
            return nil
        }

        let headerData = data[..<sepRange.lowerBound]
        guard let headerString = String(data: headerData, encoding: .utf8) else { return nil }
        let lines = headerString.components(separatedBy: "\r\n")
        guard let requestLine = lines.first else { return nil }

        let tokens = requestLine.split(separator: " ")
        guard tokens.count >= 2 else { return nil }
        let method = String(tokens[0]).uppercased()
        let rawPath = String(tokens[1])
        let path = rawPath.split(separator: "?").first.map(String.init) ?? rawPath

        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            if let colon = line.firstIndex(of: ":") {
                let key = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                headers[key] = value
            }
        }

        let contentLength = Int(headers["content-length"] ?? "0") ?? 0
        let bodyStart = sepRange.upperBound
        let availableBodyCount = data.distance(from: bodyStart, to: data.endIndex)
        guard availableBodyCount >= contentLength else {
            return nil
        }

        let bodyEnd = data.index(bodyStart, offsetBy: contentLength)
        let body = Data(data[bodyStart..<bodyEnd])
        return RawHTTPRequest(method: method, path: path, headers: headers, body: body)
    }

    private func dispatch(request: RawHTTPRequest, on connection: NWConnection) async {
        // CORS 预检放行
        if request.method == "OPTIONS" {
            sendRaw(on: connection, status: 204, statusText: "No Content", contentType: "text/plain", body: Data())
            return
        }

        guard let handler else {
            sendJSON(on: connection, status: 503, payload: ["error": ["message": "Server handler unavailable"]])
            return
        }

        // /health 免鉴权方便快速探活
        if request.method == "GET" && request.path == "/health" {
            let mem = MemoryMonitor.captureSnapshot()
            let active = await handler.activeModelId()
            sendJSON(
                on: connection,
                status: 200,
                payload: [
                    "ok": true,
                    "active_model": active,
                    "memory_used_gb": round(mem.usedGB * 10) / 10,
                    "memory_total_gb": round(mem.totalGB * 10) / 10,
                    "memory_pressure": mem.pressure.rawValue
                ]
            )
            return
        }

        // Bearer Key 校验（留空则免密允许本机直连）
        let expectedKey = await handler.currentAPIKey().trimmingCharacters(in: .whitespacesAndNewlines)
        if !expectedKey.isEmpty {
            let auth = request.headers["authorization"] ?? ""
            let token = auth.replacingOccurrences(of: "Bearer ", with: "", options: [.caseInsensitive])
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if token != expectedKey {
                sendJSON(
                    on: connection,
                    status: 401,
                    payload: [
                        "error": [
                            "code": "INVALID_API_KEY",
                            "message": "Invalid API key"
                        ]
                    ]
                )
                return
            }
        }

        // GET /v1/models
        if request.method == "GET" && (request.path == "/v1/models" || request.path == "/models") {
            let ids = await handler.availableModelIds()
            let now = Int(Date().timeIntervalSince1970)
            let items: [[String: Any]] = ids.map { id in
                [
                    "id": id,
                    "object": "model",
                    "created": now,
                    "owned_by": "localgen-studio-mac"
                ]
            }
            sendJSON(on: connection, status: 200, payload: ["object": "list", "data": items])
            return
        }

        // GET /v1/ps-plugin/config（仅允许本机回环直连，防止局域网/隧道访客读取云端 API Key）
        if request.method == "GET" && request.path == "/v1/ps-plugin/config" {
            if !Self.isLoopbackDirectConnection(connection: connection, headers: request.headers) {
                sendJSON(
                    on: connection,
                    status: 403,
                    payload: [
                        "error": [
                            "code": "FORBIDDEN_REMOTE_CONFIG_ACCESS",
                            "message": "Configuration sync is restricted to localhost direct connections only."
                        ]
                    ]
                )
                return
            }
            let body = await handler.psPluginConfigJSON()
            sendRaw(
                on: connection,
                status: 200,
                statusText: "OK",
                contentType: "application/json; charset=utf-8",
                body: body
            )
            return
        }

        // POST /v1/images/edits
        if request.method == "POST" && request.path == "/v1/images/edits" {
            let started = Date()
            let contentType = request.headers["content-type"] ?? ""
            guard let form = MultipartParser.parse(body: request.body, contentType: contentType),
                  let imagePart = form.file("image") else {
                sendJSON(
                    on: connection,
                    status: 400,
                    payload: ["error": ["message": "Missing multipart 'image' field"]]
                )
                return
            }

            let activeId = await handler.activeModelId()
            let modelId = form.field("model")?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty ?? activeId
            let prompt = form.field("prompt") ?? ""
            let n = max(1, min(4, Int(form.field("n") ?? "1") ?? 1))
            let quality = form.field("quality") ?? "auto"
            let size = form.field("size") ?? "1024x1024"
            let maskData = form.file("mask")?.data
            let references = form.parts.filter { $0.name == "reference_images" }.map(\.data)
            let strength = form.field("strength").flatMap(Double.init)
            let seed = form.field("seed").flatMap(Int.init)
            let negativePrompt = form.field("negative_prompt") ?? ""
            let isQwen = modelId.hasPrefix("qwen-image-edit")
            let isLama = modelId == "lama-cleaner"
            var invalid: String?
            if form.field("strength") != nil && strength.map({ $0 > 0 && $0 <= 1 }) != true {
                invalid = "重绘强度必须大于 0 且不超过 1"
            } else if form.field("seed") != nil && seed.map({ (0...9_007_199_254_740_988).contains($0) }) != true {
                invalid = "随机种子必须是有效的非负整数"
            } else if references.count > 4 {
                invalid = "最多支持 4 张参考图"
            } else if (isLama || isQwen) && !references.isEmpty {
                invalid = "此模型不支持参考图，请切换至 SDXL 或 RealVisXL Inpaint。"
            } else if isLama && (seed != nil || strength != nil || !negativePrompt.isEmpty) {
                invalid = "LaMa 不支持随机种子、负向提示词或重绘强度。"
            } else if isQwen && strength != nil {
                invalid = "当前 Qwen 模型不支持重绘强度。"
            }
            if let invalid {
                sendJSON(on: connection, status: 400, payload: ["error": ["message": invalid]])
                return
            }

            let payload = ImageEditRequestPayload(
                modelId: modelId,
                prompt: prompt,
                imageData: imagePart.data,
                maskData: maskData,
                count: n,
                quality: quality,
                size: size,
                referenceImages: references,
                strength: strength,
                seed: seed,
                negativePrompt: negativePrompt
            )

            do {
                let images = try await handler.handleImageEdit(payload)
                let duration = Date().timeIntervalSince(started)
                let dataArray = images.enumerated().map { index, image -> [String: Any] in
                    var item: [String: Any] = ["b64_json": image.base64EncodedString()]
                    if let seed { item["seed"] = seed + index }
                    return item
                }
                await handler.recordLog(
                    APILogEntry(
                        endpoint: "/v1/images/edits",
                        modelId: modelId,
                        prompt: prompt.isEmpty ? "(清除选区)" : prompt,
                        statusCode: 200,
                        durationSeconds: duration,
                        inputImageData: imagePart.data,
                        outputImageData: images.first
                    )
                )
                sendJSON(
                    on: connection,
                    status: 200,
                    payload: [
                        "created": Int(Date().timeIntervalSince1970),
                        "data": dataArray
                    ]
                )
            } catch {
                let duration = Date().timeIntervalSince(started)
                await handler.recordLog(
                    APILogEntry(
                        endpoint: "/v1/images/edits",
                        modelId: modelId,
                        prompt: prompt.isEmpty ? "(清除选区)" : prompt,
                        statusCode: 500,
                        durationSeconds: duration,
                        inputImageData: imagePart.data,
                        errorMessage: error.localizedDescription
                    )
                )
                sendJSON(
                    on: connection,
                    status: 500,
                    payload: ["error": ["message": error.localizedDescription]]
                )
            }
            return
        }

        // POST /v1/images/generations
        if request.method == "POST" && request.path == "/v1/images/generations" {
            let started = Date()
            guard let json = try? JSONSerialization.jsonObject(with: request.body) as? [String: Any] else {
                sendJSON(on: connection, status: 400, payload: ["error": ["message": "Invalid JSON body"]])
                return
            }
            let activeId = await handler.activeModelId()
            let modelId = (json["model"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty ?? activeId
            let prompt = (json["prompt"] as? String) ?? ""
            let n = max(1, min(4, (json["n"] as? Int) ?? 1))
            let size = (json["size"] as? String) ?? "1024x1024"

            do {
                let images = try await handler.handleImageGenerate(
                    ImageGenerateRequestPayload(modelId: modelId, prompt: prompt, count: n, size: size)
                )
                let duration = Date().timeIntervalSince(started)
                let dataArray = images.map { ["b64_json": $0.base64EncodedString()] }
                await handler.recordLog(
                    APILogEntry(
                        endpoint: "/v1/images/generations",
                        modelId: modelId,
                        prompt: prompt,
                        statusCode: 200,
                        durationSeconds: duration,
                        outputImageData: images.first
                    )
                )
                sendJSON(
                    on: connection,
                    status: 200,
                    payload: [
                        "created": Int(Date().timeIntervalSince1970),
                        "data": dataArray
                    ]
                )
            } catch {
                let duration = Date().timeIntervalSince(started)
                await handler.recordLog(
                    APILogEntry(
                        endpoint: "/v1/images/generations",
                        modelId: modelId,
                        prompt: prompt,
                        statusCode: 500,
                        durationSeconds: duration,
                        errorMessage: error.localizedDescription
                    )
                )
                sendJSON(on: connection, status: 500, payload: ["error": ["message": error.localizedDescription]])
            }
            return
        }

        sendJSON(
            on: connection,
            status: 404,
            payload: ["error": ["message": "Endpoint not found: \(request.method) \(request.path)"]]
        )
    }

    private func sendJSON(on connection: NWConnection, status: Int, payload: [String: Any]) {
        let data = (try? JSONSerialization.data(withJSONObject: payload, options: [])) ?? Data("{}".utf8)
        let statusText: String
        switch status {
        case 200: statusText = "OK"
        case 400: statusText = "Bad Request"
        case 401: statusText = "Unauthorized"
        case 403: statusText = "Forbidden"
        case 404: statusText = "Not Found"
        case 413: statusText = "Payload Too Large"
        case 503: statusText = "Service Unavailable"
        default: statusText = "Internal Server Error"
        }
        sendRaw(on: connection, status: status, statusText: statusText, contentType: "application/json; charset=utf-8", body: data)
    }

    private func sendRaw(
        on connection: NWConnection,
        status: Int,
        statusText: String,
        contentType: String,
        body: Data
    ) {
        var header = "HTTP/1.1 \(status) \(statusText)\r\n"
        header += "Content-Type: \(contentType)\r\n"
        header += "Content-Length: \(body.count)\r\n"
        header += "Access-Control-Allow-Origin: *\r\n"
        header += "Access-Control-Allow-Headers: Authorization, Content-Type\r\n"
        header += "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
        header += "Connection: close\r\n\r\n"

        var packet = Data(header.utf8)
        packet.append(body)

        connection.send(content: packet, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    static func isLoopbackDirectConnection(connection: NWConnection, headers: [String: String]) -> Bool {
        let proxyHeaders = ["x-forwarded-for", "cf-connecting-ip", "x-real-ip", "forwarded", "true-client-ip"]
        for key in proxyHeaders {
            if let val = headers[key], !val.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return false
            }
        }
        guard case let .hostPort(host, _) = connection.endpoint else {
            return false
        }
        switch host {
        case .ipv4(let addr):
            let raw = addr.rawValue
            return raw.count == 4 && raw[0] == 127
        case .ipv6(let addr):
            let raw = addr.rawValue
            if raw.count == 16 {
                let isLoopbackV6 = raw.prefix(15).allSatisfy { $0 == 0 } && raw[15] == 1
                let isMappedLoopbackV4 =
                    raw.prefix(10).allSatisfy { $0 == 0 } &&
                    raw[10] == 0xff && raw[11] == 0xff && raw[12] == 127
                return isLoopbackV6 || isMappedLoopbackV4
            }
            return false
        case .name(let hostname, _):
            let lower = hostname.lowercased()
            return lower == "localhost" || lower == "127.0.0.1" || lower == "::1"
        @unknown default:
            return false
        }
    }
}

private extension String {
    var nonEmpty: String? {
        isEmpty ? nil : self
    }
}
