import XCTest
@testable import LocalGenStudioCore

final class MemoryMonitorTests: XCTestCase {
    func testCaptureSnapshotReturnsValidMacMemory() {
        let snap = MemoryMonitor.captureSnapshot()
        XCTAssertGreaterThan(snap.totalGB, 4.0)
        XCTAssertGreaterThan(snap.usedGB, 0.0)
        XCTAssertLessThanOrEqual(snap.usedGB, snap.totalGB)
        XCTAssertFalse(snap.chipLabel.isEmpty)
    }

    func testPressureThresholds() {
        XCTAssertEqual(MemoryMonitor.classifyPressure(usageRatio: 0.45), .safe)
        XCTAssertEqual(MemoryMonitor.classifyPressure(usageRatio: 0.75), .warning)
        XCTAssertEqual(MemoryMonitor.classifyPressure(usageRatio: 0.90), .critical)
    }
}
