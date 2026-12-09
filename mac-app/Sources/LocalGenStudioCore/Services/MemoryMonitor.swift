import Darwin
import Foundation

public enum MemoryPressureLevel: String, Sendable {
    case safe = "PS 共存安全"
    case warning = "内存偏高"
    case critical = "内存吃紧 · 建议释放"
}

public struct MemorySnapshot: Equatable, Sendable {
    public let totalGB: Double
    public let usedGB: Double
    public let availableGB: Double
    public let usageRatio: Double
    public let pressure: MemoryPressureLevel
    public let chipLabel: String

    public init(
        totalGB: Double,
        usedGB: Double,
        availableGB: Double,
        usageRatio: Double,
        pressure: MemoryPressureLevel,
        chipLabel: String
    ) {
        self.totalGB = totalGB
        self.usedGB = usedGB
        self.availableGB = availableGB
        self.usageRatio = usageRatio
        self.pressure = pressure
        self.chipLabel = chipLabel
    }
}

/// 通过 macOS 内核 vm_statistics64 实时采集 Apple Silicon 统一内存水位
public enum MemoryMonitor {
    public static func detectChipName() -> String {
        var size = 0
        sysctlbyname("machdep.cpu.brand_string", nil, &size, nil, 0)
        guard size > 0 else { return "Apple Silicon" }
        var buffer = [CChar](repeating: 0, count: size)
        sysctlbyname("machdep.cpu.brand_string", &buffer, &size, nil, 0)
        let raw = String(cString: buffer).trimmingCharacters(in: .whitespacesAndNewlines)
        return raw.isEmpty ? "Apple Silicon" : raw
    }

    public static func classifyPressure(usageRatio: Double) -> MemoryPressureLevel {
        if usageRatio >= 0.84 {
            return .critical
        } else if usageRatio >= 0.70 {
            return .warning
        } else {
            return .safe
        }
    }

    public static func captureSnapshot() -> MemorySnapshot {
        let totalBytes = Double(ProcessInfo.processInfo.physicalMemory)
        let totalGB = totalBytes / 1_073_741_824.0

        var vmStats = vm_statistics64()
        var count = mach_msg_type_number_t(
            MemoryLayout<vm_statistics64_data_t>.size / MemoryLayout<integer_t>.size
        )
        var pageSize: vm_size_t = 0
        host_page_size(mach_host_self(), &pageSize)

        let kr = withUnsafeMutablePointer(to: &vmStats) { ptr in
            ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPtr in
                host_statistics64(mach_host_self(), HOST_VM_INFO64, intPtr, &count)
            }
        }

        let usedBytes: Double
        if kr == KERN_SUCCESS {
            let active = Double(vmStats.active_count)
            let wired = Double(vmStats.wire_count)
            let compressed = Double(vmStats.compressor_page_count)
            usedBytes = (active + wired + compressed) * Double(pageSize)
        } else {
            usedBytes = totalBytes * 0.45
        }

        let clampedUsed = min(totalBytes, max(0, usedBytes))
        let usedGB = clampedUsed / 1_073_741_824.0
        let availableGB = max(0, totalGB - usedGB)
        let ratio = totalGB > 0 ? (usedGB / totalGB) : 0

        return MemorySnapshot(
            totalGB: totalGB,
            usedGB: usedGB,
            availableGB: availableGB,
            usageRatio: ratio,
            pressure: classifyPressure(usageRatio: ratio),
            chipLabel: detectChipName()
        )
    }
}
