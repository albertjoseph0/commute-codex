import XCTest
@testable import CommuteCodexIOS

@available(macOS 10.15, iOS 13.0, *)
@MainActor
final class IOSShellStateModelTests: XCTestCase {
    func testInitialStateStartsInOnboarding() {
        let model = IOSShellStateModel()

        XCTAssertEqual(model.currentFlow, .onboarding)
        XCTAssertNil(model.linkedAccountName)
        XCTAssertTrue(model.capturedLinks.isEmpty)
        XCTAssertNil(model.activeCommuteName)
        XCTAssertNil(model.nowPlayingTitle)
    }

    func testHappyPathTransitionsAcrossAllShellFlows() {
        let model = IOSShellStateModel()

        model.completeOnboarding()
        XCTAssertEqual(model.currentFlow, .accountLinking)

        XCTAssertTrue(model.linkAccount(named: " Spotify "))
        XCTAssertEqual(model.currentFlow, .addLinkCapture)
        XCTAssertEqual(model.linkedAccountName, "Spotify")

        XCTAssertTrue(
            model.captureLink(
                title: "Morning Briefing",
                rawURL: "https://example.com/briefing"
            )
        )
        XCTAssertEqual(model.currentFlow, .commuteStart)
        XCTAssertEqual(model.capturedLinks.map(\.title), ["Morning Briefing"])

        XCTAssertTrue(model.startCommute(named: "Office Route"))
        XCTAssertEqual(model.currentFlow, .nowPlaying)
        XCTAssertEqual(model.activeCommuteName, "Office Route")
        XCTAssertEqual(model.nowPlayingTitle, "Morning Briefing")

        XCTAssertTrue(model.updateNowPlaying(title: "Traffic Update"))
        XCTAssertEqual(model.nowPlayingTitle, "Traffic Update")
    }

    func testInvalidInputDoesNotAdvanceFlow() {
        let model = IOSShellStateModel()

        XCTAssertFalse(model.linkAccount(named: "Should fail before onboarding"))

        model.completeOnboarding()
        XCTAssertFalse(model.linkAccount(named: "  "))
        XCTAssertEqual(model.currentFlow, .accountLinking)

        XCTAssertTrue(model.linkAccount(named: "Apple Podcasts"))
        XCTAssertFalse(model.captureLink(title: "   ", rawURL: "https://example.com"))
        XCTAssertFalse(model.captureLink(title: "News", rawURL: "ftp://example.com"))
        XCTAssertEqual(model.currentFlow, .addLinkCapture)

        XCTAssertTrue(model.captureLink(title: "News", rawURL: "https://example.com/news"))
        XCTAssertFalse(model.startCommute(named: " "))
        XCTAssertEqual(model.currentFlow, .commuteStart)
    }

    func testRestartResetsFlowState() {
        let model = IOSShellStateModel()
        model.completeOnboarding()
        _ = model.linkAccount(named: "Spotify")
        _ = model.captureLink(title: "Morning Briefing", rawURL: "https://example.com/briefing")
        _ = model.startCommute(named: "Office Route")
        _ = model.updateNowPlaying(title: "Episode 42")

        model.restart()

        XCTAssertEqual(model.currentFlow, .onboarding)
        XCTAssertNil(model.linkedAccountName)
        XCTAssertTrue(model.capturedLinks.isEmpty)
        XCTAssertNil(model.activeCommuteName)
        XCTAssertNil(model.nowPlayingTitle)
    }
}
