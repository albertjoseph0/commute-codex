import CommuteCodexIOS

#if os(iOS)
import SwiftUI

@available(iOS 16.0, *)
@main
struct CommuteCodexIOSAppHost: App {
    @StateObject private var model = IOSShellStateModel()

    var body: some Scene {
        WindowGroup {
            IOSShellFlowsView(model: model)
        }
    }
}
#else
@main
enum CommuteCodexIOSAppHost {
    static func main() {}
}
#endif
