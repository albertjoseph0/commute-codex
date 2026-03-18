import AVFoundation
import XCTest
@testable import CommuteCodexIOS

@available(macOS 10.14, iOS 7.0, *)
private final class MockSpeechSynthesizer: SpeechSynthesizing {
    var isSpeaking: Bool = false
    private(set) var spokenUtterances: [AVSpeechUtterance] = []
    private(set) var pauseBoundaries: [AVSpeechBoundary] = []
    private(set) var stopBoundaries: [AVSpeechBoundary] = []
    var continueSpeakingResult = true
    var pauseResult = true
    var stopResult = true

    func speak(_ utterance: AVSpeechUtterance) {
        spokenUtterances.append(utterance)
    }

    func pauseSpeaking(at boundary: AVSpeechBoundary) -> Bool {
        pauseBoundaries.append(boundary)
        return pauseResult
    }

    func continueSpeaking() -> Bool {
        continueSpeakingResult
    }

    func stopSpeaking(at boundary: AVSpeechBoundary) -> Bool {
        stopBoundaries.append(boundary)
        return stopResult
    }
}

@available(macOS 10.14, iOS 7.0, *)
final class IOSFoundationShellTests: XCTestCase {
    func testHealthURLBuilder() {
        let url = IOSFoundationShell.backendHealthURL(baseURL: URL(string: "http://127.0.0.1:8787")!)
        XCTAssertEqual(url.absoluteString, "http://127.0.0.1:8787/health")
    }

    func testSpeakRejectsBlankUtterance() {
        let mock = MockSpeechSynthesizer()
        let tts = IOSTTSSynthesizer(synthesizer: mock)

        XCTAssertFalse(tts.speak(SpeechUtteranceRequest(text: "   ")))
        XCTAssertTrue(mock.spokenUtterances.isEmpty)
    }

    func testSpeakBuildsUtteranceFromRequest() throws {
        let mock = MockSpeechSynthesizer()
        let tts = IOSTTSSynthesizer(synthesizer: mock)

        XCTAssertTrue(
            tts.speak(
                SpeechUtteranceRequest(
                    text: " Hello world! ",
                    language: "en-US",
                    rate: 0.45,
                    pitchMultiplier: 1.1,
                    volume: 0.7
                )
            )
        )
        XCTAssertEqual(mock.spokenUtterances.count, 1)
        let utterance = try XCTUnwrap(mock.spokenUtterances.first)
        XCTAssertEqual(utterance.speechString, "Hello world!")
        XCTAssertEqual(utterance.voice?.language, "en-US")
        XCTAssertEqual(utterance.rate, 0.45, accuracy: 0.0001)
        XCTAssertEqual(utterance.pitchMultiplier, 1.1, accuracy: 0.0001)
        XCTAssertEqual(utterance.volume, 0.7, accuracy: 0.0001)
    }

    func testPauseContinueAndStopForwardToSynthesizer() {
        let mock = MockSpeechSynthesizer()
        mock.pauseResult = true
        mock.continueSpeakingResult = false
        mock.stopResult = true
        let tts = IOSTTSSynthesizer(synthesizer: mock)

        XCTAssertTrue(tts.pauseSpeaking(at: .immediate))
        XCTAssertFalse(tts.continueSpeaking())
        XCTAssertTrue(tts.stopSpeaking(at: .word))

        XCTAssertEqual(mock.pauseBoundaries, [.immediate])
        XCTAssertEqual(mock.stopBoundaries, [.word])
    }
}
