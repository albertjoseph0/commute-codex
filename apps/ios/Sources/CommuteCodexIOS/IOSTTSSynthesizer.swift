import AVFoundation
import Foundation

@available(macOS 10.14, iOS 7.0, *)
public enum SpeechBoundary {
    case immediate
    case word

    var avBoundary: AVSpeechBoundary {
        switch self {
        case .immediate:
            return .immediate
        case .word:
            return .word
        }
    }
}

public struct SpeechUtteranceRequest: Equatable {
    public let text: String
    public let language: String?
    public let rate: Float?
    public let pitchMultiplier: Float?
    public let volume: Float?

    public init(
        text: String,
        language: String? = nil,
        rate: Float? = nil,
        pitchMultiplier: Float? = nil,
        volume: Float? = nil
    ) {
        self.text = text
        self.language = language
        self.rate = rate
        self.pitchMultiplier = pitchMultiplier
        self.volume = volume
    }
}

@available(macOS 10.14, iOS 7.0, *)
public protocol SpeechSynthesizing {
    var isSpeaking: Bool { get }
    func speak(_ utterance: AVSpeechUtterance)
    func pauseSpeaking(at boundary: AVSpeechBoundary) -> Bool
    func continueSpeaking() -> Bool
    func stopSpeaking(at boundary: AVSpeechBoundary) -> Bool
}

@available(macOS 10.14, iOS 7.0, *)
extension AVSpeechSynthesizer: SpeechSynthesizing {}

@available(macOS 10.14, iOS 7.0, *)
public final class IOSTTSSynthesizer {
    private let synthesizer: SpeechSynthesizing

    public init(synthesizer: SpeechSynthesizing = AVSpeechSynthesizer()) {
        self.synthesizer = synthesizer
    }

    public var isSpeaking: Bool {
        synthesizer.isSpeaking
    }

    @discardableResult
    public func speak(_ request: SpeechUtteranceRequest) -> Bool {
        let normalizedText = request.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedText.isEmpty else {
            return false
        }

        let utterance = AVSpeechUtterance(string: normalizedText)
        if let language = request.language {
            utterance.voice = AVSpeechSynthesisVoice(language: language)
        }
        if let rate = request.rate {
            utterance.rate = max(AVSpeechUtteranceMinimumSpeechRate, min(rate, AVSpeechUtteranceMaximumSpeechRate))
        }
        if let pitchMultiplier = request.pitchMultiplier {
            utterance.pitchMultiplier = max(0.5, min(pitchMultiplier, 2.0))
        }
        if let volume = request.volume {
            utterance.volume = max(0.0, min(volume, 1.0))
        }

        synthesizer.speak(utterance)
        return true
    }

    @discardableResult
    public func pauseSpeaking(at boundary: SpeechBoundary = .word) -> Bool {
        synthesizer.pauseSpeaking(at: boundary.avBoundary)
    }

    @discardableResult
    public func continueSpeaking() -> Bool {
        synthesizer.continueSpeaking()
    }

    @discardableResult
    public func stopSpeaking(at boundary: SpeechBoundary = .immediate) -> Bool {
        synthesizer.stopSpeaking(at: boundary.avBoundary)
    }
}
