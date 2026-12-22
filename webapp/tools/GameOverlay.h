// Draws BabbleRack's plans over the Towers of Babble window for Mac Watch.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

@interface GameOverlay : NSObject <WKScriptMessageHandler, WKNavigationDelegate>
// page is the BabbleRack address. Register the overlay as the page's
// "babbleOverlay" message handler, then set source and start it.
- (instancetype)initWithPage:(NSURL *)page;
@property(nonatomic, weak) WKWebView *source;
- (void)start;
@end
