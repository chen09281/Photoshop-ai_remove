import Foundation

public struct MultipartPart: Equatable, Sendable {
    public let name: String
    public let filename: String?
    public let contentType: String?
    public let data: Data

    public var stringValue: String? {
        String(data: data, encoding: .utf8)
    }
}

public struct ParsedMultipartForm: Sendable {
    public let parts: [MultipartPart]

    public func field(_ name: String) -> String? {
        parts.first(where: { $0.name == name })?.stringValue
    }

    public func file(_ name: String) -> MultipartPart? {
        parts.first(where: { $0.name == name })
    }
}

/// 零依赖二进制安全 multipart/form-data 解析器（用于接收 Photoshop 上传的 PNG 原图与透明蒙版）
public enum MultipartParser {
    public static func extractBoundary(from contentType: String) -> String? {
        for segment in contentType.split(separator: ";") {
            let trimmed = segment.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.lowercased().hasPrefix("boundary=") {
                var value = String(trimmed.dropFirst("boundary=".count))
                if value.hasPrefix("\"") && value.hasSuffix("\"") && value.count >= 2 {
                    value = String(value.dropFirst().dropLast())
                }
                return value.isEmpty ? nil : value
            }
        }
        return nil
    }

    public static func parse(body: Data, contentType: String) -> ParsedMultipartForm? {
        guard let boundary = extractBoundary(from: contentType) else { return nil }
        guard let delimiter = "--\(boundary)".data(using: .utf8),
              let headerSeparator = "\r\n\r\n".data(using: .utf8) else {
            return nil
        }

        var parts: [MultipartPart] = []
        var searchStart = body.startIndex

        while let startRange = body.range(of: delimiter, options: [], in: searchStart..<body.endIndex) {
            var partStart = startRange.upperBound
            guard partStart < body.endIndex else { break }

            // 检查是否到达结束边界 "--"
            if body.distance(from: partStart, to: body.endIndex) >= 2 {
                let maybeEnd = body[partStart..<body.index(partStart, offsetBy: 2)]
                if maybeEnd == Data([0x2D, 0x2D]) {
                    break
                }
            }

            // 跳过边界后的 \r\n
            if body.distance(from: partStart, to: body.endIndex) >= 2,
               body[partStart..<body.index(partStart, offsetBy: 2)] == Data([0x0D, 0x0A]) {
                partStart = body.index(partStart, offsetBy: 2)
            }

            guard let nextBoundaryRange = body.range(of: delimiter, options: [], in: partStart..<body.endIndex) else {
                break
            }

            var partEnd = nextBoundaryRange.lowerBound
            // 去除边界前的 \r\n
            if body.distance(from: partStart, to: partEnd) >= 2 {
                let trailingStart = body.index(partEnd, offsetBy: -2)
                if body[trailingStart..<partEnd] == Data([0x0D, 0x0A]) {
                    partEnd = trailingStart
                }
            }

            if let sepRange = body.range(of: headerSeparator, options: [], in: partStart..<partEnd) {
                let headerData = body[partStart..<sepRange.lowerBound]
                let contentData = Data(body[sepRange.upperBound..<partEnd])
                if let headerStr = String(data: headerData, encoding: .utf8) {
                    let meta = parseHeaders(headerStr)
                    if let name = meta.name {
                        parts.append(
                            MultipartPart(
                                name: name,
                                filename: meta.filename,
                                contentType: meta.contentType,
                                data: contentData
                            )
                        )
                    }
                }
            }

            searchStart = nextBoundaryRange.lowerBound
        }

        return ParsedMultipartForm(parts: parts)
    }

    private static func parseHeaders(_ raw: String) -> (name: String?, filename: String?, contentType: String?) {
        var name: String?
        var filename: String?
        var contentType: String?

        for line in raw.components(separatedBy: "\r\n") {
            let lower = line.lowercased()
            if lower.hasPrefix("content-disposition:") {
                name = extractQuotedParam(from: line, key: "name")
                filename = extractQuotedParam(from: line, key: "filename")
            } else if lower.hasPrefix("content-type:") {
                contentType = String(line.dropFirst("content-type:".count))
                    .trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        return (name, filename, contentType)
    }

    private static func extractQuotedParam(from line: String, key: String) -> String? {
        let pattern = "\(key)=\""
        guard let range = line.range(of: pattern) else { return nil }
        let rest = line[range.upperBound...]
        guard let endQuote = rest.firstIndex(of: "\"") else { return nil }
        return String(rest[..<endQuote])
    }
}
