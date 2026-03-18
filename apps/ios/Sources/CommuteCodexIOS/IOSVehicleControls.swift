import Foundation

public enum VehicleRemoteCommand: CaseIterable, Hashable {
    case centerPlay
    case centerPause
    case centerTogglePlayPause
    case rightNextTrack
    case rightSkipForward
    case leftPreviousTrack
    case leftSkipBackward
}

public enum VehiclePlaybackIntent: String, Equatable {
    case play
    case pause
    case togglePlayPause
    case skipNext
    case skipPrevious
}

public enum AlbertInvokePath: String, Equatable {
    case leftControlRemap
    case fallbackInvoke
}

public enum VehicleControlIntent: Equatable {
    case playback(VehiclePlaybackIntent)
    case invokeAlbert(path: AlbertInvokePath)
}

public struct LeftControlRemapAvailability: Equatable {
    public let commuteModeEnabled: Bool
    public let remapAvailable: Bool
    public let remapReliable: Bool

    public init(
        commuteModeEnabled: Bool,
        remapAvailable: Bool,
        remapReliable: Bool
    ) {
        self.commuteModeEnabled = commuteModeEnabled
        self.remapAvailable = remapAvailable
        self.remapReliable = remapReliable
    }

    public var shouldRemapToAlbert: Bool {
        commuteModeEnabled && remapAvailable && remapReliable
    }

    public var requiresFallbackAlbertInvoke: Bool {
        commuteModeEnabled && !shouldRemapToAlbert
    }
}

public struct VehicleControlHandlers {
    public let onPlaybackIntent: (VehiclePlaybackIntent) -> Void
    public let onAlbertInvoke: (AlbertInvokePath) -> Void

    public init(
        onPlaybackIntent: @escaping (VehiclePlaybackIntent) -> Void,
        onAlbertInvoke: @escaping (AlbertInvokePath) -> Void
    ) {
        self.onPlaybackIntent = onPlaybackIntent
        self.onAlbertInvoke = onAlbertInvoke
    }
}

public protocol VehicleRemoteCommandCenterBinding: AnyObject {
    func setHandler(for command: VehicleRemoteCommand, handler: @escaping () -> Void)
}

public final class IOSVehicleControls {
    private let handlers: VehicleControlHandlers
    private let remapAvailabilityProvider: () -> LeftControlRemapAvailability

    public init(
        handlers: VehicleControlHandlers,
        remapAvailabilityProvider: @escaping () -> LeftControlRemapAvailability
    ) {
        self.handlers = handlers
        self.remapAvailabilityProvider = remapAvailabilityProvider
    }

    public var requiresFallbackAlbertInvoke: Bool {
        remapAvailabilityProvider().requiresFallbackAlbertInvoke
    }

    public func bind(to commandCenter: VehicleRemoteCommandCenterBinding) {
        for command in VehicleRemoteCommand.allCases {
            commandCenter.setHandler(for: command) { [weak self] in
                _ = self?.handle(command)
            }
        }
    }

    @discardableResult
    public func handle(_ command: VehicleRemoteCommand) -> VehicleControlIntent {
        let intent = intent(for: command)
        dispatch(intent)
        return intent
    }

    public func intent(for command: VehicleRemoteCommand) -> VehicleControlIntent {
        switch command {
        case .centerPlay:
            return .playback(.play)
        case .centerPause:
            return .playback(.pause)
        case .centerTogglePlayPause:
            return .playback(.togglePlayPause)
        case .rightNextTrack, .rightSkipForward:
            return .playback(.skipNext)
        case .leftPreviousTrack, .leftSkipBackward:
            let remapAvailability = remapAvailabilityProvider()
            if remapAvailability.shouldRemapToAlbert {
                return .invokeAlbert(path: .leftControlRemap)
            }
            if remapAvailability.requiresFallbackAlbertInvoke {
                return .invokeAlbert(path: .fallbackInvoke)
            }
            return .playback(.skipPrevious)
        }
    }

    @discardableResult
    public func invokeAlbertFallbackIfNeeded() -> Bool {
        guard requiresFallbackAlbertInvoke else {
            return false
        }

        handlers.onAlbertInvoke(.fallbackInvoke)
        return true
    }

    private func dispatch(_ intent: VehicleControlIntent) {
        switch intent {
        case let .playback(playbackIntent):
            handlers.onPlaybackIntent(playbackIntent)
        case let .invokeAlbert(path):
            handlers.onAlbertInvoke(path)
        }
    }
}

#if os(iOS)
import MediaPlayer

@available(iOS 13.0, *)
public final class MPRemoteCommandCenterBinding: VehicleRemoteCommandCenterBinding {
    private let commandCenter: MPRemoteCommandCenter

    public init(commandCenter: MPRemoteCommandCenter = .shared()) {
        self.commandCenter = commandCenter
    }

    public func setHandler(for command: VehicleRemoteCommand, handler: @escaping () -> Void) {
        switch command {
        case .centerPlay:
            register(commandCenter.playCommand, handler: handler)
        case .centerPause:
            register(commandCenter.pauseCommand, handler: handler)
        case .centerTogglePlayPause:
            register(commandCenter.togglePlayPauseCommand, handler: handler)
        case .rightNextTrack:
            register(commandCenter.nextTrackCommand, handler: handler)
        case .rightSkipForward:
            register(commandCenter.skipForwardCommand, handler: handler)
        case .leftPreviousTrack:
            register(commandCenter.previousTrackCommand, handler: handler)
        case .leftSkipBackward:
            register(commandCenter.skipBackwardCommand, handler: handler)
        }
    }

    private func register(_ command: MPRemoteCommand, handler: @escaping () -> Void) {
        command.removeTarget(nil)
        command.addTarget { _ in
            handler()
            return .success
        }
    }
}
#endif
