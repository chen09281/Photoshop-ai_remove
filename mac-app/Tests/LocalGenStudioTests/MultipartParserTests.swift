import Foundation
import XCTest
@testable import LocalGenStudioCore

final class MultipartParserTests: XCTestCase {
    func testParseMultipartImageAndFields() {
        let boundary = "----LocalGenBoundary123"
        let fakePng = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x01, 0x02])

        var body = Data()
        body.append("--\(boundary)\r\n".data(using: .utf8)!)
        body.append("Content-Disposition: form-data; name=\"model\"\r\n\r\n".data(using: .utf8)!)
        body.append("lama-cleaner\r\n".data(using: .utf8)!)

        body.append("--\(boundary)\r\n".data(using: .utf8)!)
        body.append("Content-Disposition: form-data; name=\"prompt\"\r\n\r\n".data(using: .utf8)!)
        body.append("移除杂物\r\n".data(using: .utf8)!)

        body.append("--\(boundary)\r\n".data(using: .utf8)!)
        body.append("Content-Disposition: form-data; name=\"image\"; filename=\"context.png\"\r\n".data(using: .utf8)!)
        body.append("Content-Type: image/png\r\n\r\n".data(using: .utf8)!)
        body.append(fakePng)
        body.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)

        let contentType = "multipart/form-data; boundary=\(boundary)"
        let parsed = MultipartParser.parse(body: body, contentType: contentType)

        XCTAssertNotNil(parsed)
        XCTAssertEqual(parsed?.field("model"), "lama-cleaner")
        XCTAssertEqual(parsed?.field("prompt"), "移除杂物")
        XCTAssertEqual(parsed?.file("image")?.filename, "context.png")
        XCTAssertEqual(parsed?.file("image")?.data, fakePng)
    }

    func testExtractQuotedBoundary() {
        let b = MultipartParser.extractBoundary(from: "multipart/form-data; boundary=\"abc-xyz\"")
        XCTAssertEqual(b, "abc-xyz")
    }
}
