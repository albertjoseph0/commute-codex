import XCTest
@testable import CommuteCodexIOS

final class IOSOAuthCallbackParserTests: XCTestCase {
    func testParseHandlesAuthorizationCodeCallbackFromPathProvider() throws {
        let callbackURL = try XCTUnwrap(
            URL(string: "commutecodex://oauth/callback/spotify?code=abc123&state=state-001")
        )

        let callback = try XCTUnwrap(
            IOSOAuthCallbackParser.parse(url: callbackURL, expectedScheme: "commutecodex")
        )

        XCTAssertEqual(callback.provider, .spotify)
        XCTAssertEqual(callback.code, "abc123")
        XCTAssertEqual(callback.state, "state-001")
        XCTAssertNil(callback.error)
        XCTAssertTrue(callback.isLinkSuccess)
    }

    func testParseHandlesErrorCallbackFromQueryProvider() throws {
        let callbackURL = try XCTUnwrap(
            URL(string: "commutecodex://oauth/callback?provider=youtube&error=access_denied&state=state-err")
        )

        let callback = try XCTUnwrap(
            IOSOAuthCallbackParser.parse(url: callbackURL, expectedScheme: "commutecodex")
        )

        XCTAssertEqual(callback.provider, .youtube)
        XCTAssertEqual(callback.error, "access_denied")
        XCTAssertEqual(callback.state, "state-err")
        XCTAssertNil(callback.code)
        XCTAssertFalse(callback.isLinkSuccess)
    }

    func testParseRejectsWrongSchemeAndIncompleteOAuthPayload() throws {
        let wrongSchemeURL = try XCTUnwrap(URL(string: "not-commutecodex://oauth/callback/spotify?code=abc"))
        XCTAssertNil(IOSOAuthCallbackParser.parse(url: wrongSchemeURL, expectedScheme: "commutecodex"))

        let missingResultURL = try XCTUnwrap(URL(string: "commutecodex://oauth/callback/spotify?state=state-only"))
        XCTAssertNil(IOSOAuthCallbackParser.parse(url: missingResultURL, expectedScheme: "commutecodex"))

        let ambiguousResultURL = try XCTUnwrap(
            URL(string: "commutecodex://oauth/callback/spotify?code=abc&error=access_denied")
        )
        XCTAssertNil(IOSOAuthCallbackParser.parse(url: ambiguousResultURL, expectedScheme: "commutecodex"))
    }

    func testParseHandlesGoogleIOSReverseClientIDRouteForYouTube() throws {
        let callbackURL = try XCTUnwrap(
            URL(string: "com.googleusercontent.apps.12345-abc:/oauth2redirect/google?code=yt-code&state=state-yt")
        )

        let callback = try XCTUnwrap(
            IOSOAuthCallbackParser.parse(
                url: callbackURL,
                expectedScheme: "com.googleusercontent.apps.12345-abc"
            )
        )

        XCTAssertEqual(callback.provider, .youtube)
        XCTAssertEqual(callback.code, "yt-code")
        XCTAssertEqual(callback.state, "state-yt")
        XCTAssertNil(callback.error)
    }
}
