import Foundation

public enum IOSFoundationShell {
    public static let appName = "Commute Codex"
    public static let healthPath = "/health"

    public static func backendHealthURL(baseURL: URL) -> URL {
        baseURL.appendingPathComponent("health")
    }
}
