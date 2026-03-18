import XCTest
@testable import CommuteCodexIOS

private final class InMemoryVehicleCommandCenter: VehicleRemoteCommandCenterBinding {
    private(set) var handlers: [VehicleRemoteCommand: () -> Void] = [:]

    func setHandler(for command: VehicleRemoteCommand, handler: @escaping () -> Void) {
        handlers[command] = handler
    }

    func trigger(_ command: VehicleRemoteCommand) {
        handlers[command]?()
    }
}

final class IOSVehicleControlsTests: XCTestCase {
    func testCenterAndRightCommandsDispatchPlaybackIntents() {
        var playbackIntents: [VehiclePlaybackIntent] = []
        var albertInvokePaths: [AlbertInvokePath] = []
        let controls = IOSVehicleControls(
            handlers: VehicleControlHandlers(
                onPlaybackIntent: { playbackIntents.append($0) },
                onAlbertInvoke: { albertInvokePaths.append($0) }
            ),
            remapAvailabilityProvider: {
                LeftControlRemapAvailability(
                    commuteModeEnabled: false,
                    remapAvailable: false,
                    remapReliable: false
                )
            }
        )

        _ = controls.handle(.centerPlay)
        _ = controls.handle(.centerPause)
        _ = controls.handle(.centerTogglePlayPause)
        _ = controls.handle(.rightNextTrack)
        _ = controls.handle(.rightSkipForward)

        XCTAssertEqual(
            playbackIntents,
            [.play, .pause, .togglePlayPause, .skipNext, .skipNext]
        )
        XCTAssertTrue(albertInvokePaths.isEmpty)
    }

    func testLeftControlRemapsToAlbertWhenCommuteModeRemapIsReliable() {
        var playbackIntents: [VehiclePlaybackIntent] = []
        var albertInvokePaths: [AlbertInvokePath] = []
        let controls = IOSVehicleControls(
            handlers: VehicleControlHandlers(
                onPlaybackIntent: { playbackIntents.append($0) },
                onAlbertInvoke: { albertInvokePaths.append($0) }
            ),
            remapAvailabilityProvider: {
                LeftControlRemapAvailability(
                    commuteModeEnabled: true,
                    remapAvailable: true,
                    remapReliable: true
                )
            }
        )

        _ = controls.handle(.leftPreviousTrack)
        _ = controls.handle(.leftSkipBackward)

        XCTAssertTrue(playbackIntents.isEmpty)
        XCTAssertEqual(albertInvokePaths, [.leftControlRemap, .leftControlRemap])
        XCTAssertFalse(controls.requiresFallbackAlbertInvoke)
        XCTAssertFalse(controls.invokeAlbertFallbackIfNeeded())
    }

    func testFallbackInvokePathWhenLeftRemapIsUnavailable() {
        var playbackIntents: [VehiclePlaybackIntent] = []
        var albertInvokePaths: [AlbertInvokePath] = []
        let controls = IOSVehicleControls(
            handlers: VehicleControlHandlers(
                onPlaybackIntent: { playbackIntents.append($0) },
                onAlbertInvoke: { albertInvokePaths.append($0) }
            ),
            remapAvailabilityProvider: {
                LeftControlRemapAvailability(
                    commuteModeEnabled: true,
                    remapAvailable: false,
                    remapReliable: false
                )
            }
        )

        _ = controls.handle(.leftPreviousTrack)
        _ = controls.handle(.leftSkipBackward)

        XCTAssertEqual(playbackIntents, [.skipPrevious, .skipPrevious])
        XCTAssertTrue(albertInvokePaths.isEmpty)
        XCTAssertTrue(controls.requiresFallbackAlbertInvoke)
        XCTAssertTrue(controls.invokeAlbertFallbackIfNeeded())
        XCTAssertEqual(albertInvokePaths, [.fallbackInvoke])
    }

    func testBindingRegistersAllMPRemoteCommandSemantics() {
        var playbackIntents: [VehiclePlaybackIntent] = []
        var albertInvokePaths: [AlbertInvokePath] = []
        let controls = IOSVehicleControls(
            handlers: VehicleControlHandlers(
                onPlaybackIntent: { playbackIntents.append($0) },
                onAlbertInvoke: { albertInvokePaths.append($0) }
            ),
            remapAvailabilityProvider: {
                LeftControlRemapAvailability(
                    commuteModeEnabled: true,
                    remapAvailable: true,
                    remapReliable: true
                )
            }
        )
        let commandCenter = InMemoryVehicleCommandCenter()

        controls.bind(to: commandCenter)

        XCTAssertEqual(commandCenter.handlers.keys.count, VehicleRemoteCommand.allCases.count)
        VehicleRemoteCommand.allCases.forEach { commandCenter.trigger($0) }

        XCTAssertEqual(playbackIntents, [.play, .pause, .togglePlayPause, .skipNext, .skipNext])
        XCTAssertEqual(albertInvokePaths, [.leftControlRemap, .leftControlRemap])
    }
}
