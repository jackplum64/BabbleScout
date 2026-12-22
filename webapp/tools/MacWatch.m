// Mac-only host for the web client. Window frames pass directly into WebKit
// memory on demand. There is no capture endpoint, disk recording or audio.
#import <Cocoa/Cocoa.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <WebKit/WebKit.h>
#import "GameOverlay.h"

typedef void (^Reply)(id, NSString *);
@interface MacWatch : NSObject <SCContentSharingPickerObserver, WKScriptMessageHandlerWithReply,
                               WKNavigationDelegate, NSWindowDelegate>
@property(nonatomic, copy) NSURL *page;
@property(nonatomic, copy) Reply pending;
@property(nonatomic, strong) SCContentFilter *source;
@property(nonatomic) BOOL reading;
@property(nonatomic) BOOL reported;
@end

@implementation MacWatch
- (void)stop {
    self.source = nil;
    if (self.pending) self.pending(@NO, nil);
    self.pending = nil;
    SCContentSharingPicker *picker = SCContentSharingPicker.sharedPicker;
    [picker removeObserver:self];
    picker.active = NO;
}

- (void)windowWillClose:(NSNotification *)notification {
    [self stop];
    [NSApp terminate:nil];
}

- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    // Don't expose a capture session to outside pages, subframes or reloads.
    if (!action.targetFrame.isMainFrame || ![action.request.URL isEqual:self.page]) {
        decide(WKNavigationActionPolicyCancel);
        return;
    }
    [self stop];
    decide(WKNavigationActionPolicyAllow);
}

- (void)readFrame:(Reply)reply {
    SCContentFilter *filter = self.source;
    if (!filter || self.reading) {
        reply(nil, @"Window unavailable");
        return;
    }
    CGSize size = filter.contentRect.size;
    CGFloat scale = MIN(filter.pointPixelScale, 2300 / MAX(1, MAX(size.width, size.height)));
    SCStreamConfiguration *config = [SCStreamConfiguration new];
    config.width = MAX(1, size.width * scale);
    config.height = MAX(1, size.height * scale);
    config.showsCursor = NO;
    config.ignoreShadowsSingleWindow = YES;
    self.reading = YES;
    [SCScreenshotManager captureImageWithFilter:filter configuration:config
        completionHandler:^(CGImageRef image, NSError *error) {
        NSBitmapImageRep *bitmap = image ? [[NSBitmapImageRep alloc] initWithCGImage:image] : nil;
        NSData *data = [bitmap representationUsingType:NSBitmapImageFileTypeJPEG
            properties:@{NSImageCompressionFactor:@0.95}];
        NSString *encoded = [data base64EncodedStringWithOptions:0];
        NSInteger width = bitmap.pixelsWide, height = bitmap.pixelsHigh;
        dispatch_async(dispatch_get_main_queue(), ^{
            self.reading = NO;
            if (self.source != filter) { reply(nil, @"Sharing stopped"); return; }
            if (!self.reported) {
                if (encoded) NSLog(@"Received a Mac window frame at %ld × %ld", width, height);
                else NSLog(@"Window capture failed: %@", error.localizedDescription);
                self.reported = YES;
            }
            if (encoded) reply(encoded, nil);
            else reply(nil, @"Window unavailable");
        });
    }];
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
    replyHandler:(Reply)reply {
    if (!message.frameInfo.isMainFrame || ![message.webView.URL isEqual:self.page]) {
        reply(nil, @"Invalid page");
        return;
    }
    if ([message.body isEqual:@"choose"]) {
        [self stop];
        self.pending = reply;
        self.reported = NO;
        SCContentSharingPicker *picker = SCContentSharingPicker.sharedPicker;
        SCContentSharingPickerConfiguration *config = [SCContentSharingPickerConfiguration new];
        config.allowedPickerModes = SCContentSharingPickerModeSingleWindow;
        config.allowsChangingSelectedContent = NO;
        picker.defaultConfiguration = config;
        [picker addObserver:self];
        picker.active = YES;
        [picker presentPickerUsingContentStyle:SCShareableContentStyleWindow];
    } else if ([message.body isEqual:@"frame"]) {
        [self readFrame:reply];
    } else if ([message.body isEqual:@"stop"]) {
        [self stop];
        reply(@YES, nil);
    } else reply(nil, @"Unknown request");
}

- (void)contentSharingPicker:(SCContentSharingPicker *)picker didUpdateWithFilter:(SCContentFilter *)filter
    forStream:(SCStream *)stream {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!self.pending) return;
        self.source = filter;
        self.pending(@YES, nil);
        self.pending = nil;
    });
}

- (void)contentSharingPicker:(SCContentSharingPicker *)picker didCancelForStream:(SCStream *)stream {
    dispatch_async(dispatch_get_main_queue(), ^{ [self stop]; });
}

- (void)contentSharingPickerStartDidFailWithError:(NSError *)error {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSLog(@"Mac picker failed: %@", error.localizedDescription);
        if (self.pending) self.pending(nil, @"Could not open the Mac window picker");
        self.pending = nil;
        [self stop];
    });
}
@end

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 2) return 1;
        MacWatch *watch = [MacWatch new];
        watch.page = [NSURL URLWithString:@(argv[1])];
        if (![watch.page.scheme isEqual:@"http"] || ![watch.page.host isEqual:@"127.0.0.1"] || !watch.page.port) return 1;
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        NSMenu *main = [NSMenu new], *app = [NSMenu new], *edit = [[NSMenu alloc] initWithTitle:@"Edit"];
        [main addItemWithTitle:@"BabbleRack" action:nil keyEquivalent:@""].submenu = app;
        [app addItemWithTitle:@"Quit BabbleRack" action:@selector(terminate:) keyEquivalent:@"q"];
        [main addItemWithTitle:@"Edit" action:nil keyEquivalent:@""].submenu = edit;
        [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
        [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
        [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
        [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
        [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
        NSApp.mainMenu = main;
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        [config.userContentController addScriptMessageHandlerWithReply:watch
            contentWorld:WKContentWorld.pageWorld name:@"babbleWindow"];
        // Plans drawn over the game window. See GameOverlay.m.
        GameOverlay *overlay = [[GameOverlay alloc] initWithPage:watch.page];
        [config.userContentController addScriptMessageHandler:overlay name:@"babbleOverlay"];
        WKWebView *view = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
        overlay.source = view;
        view.navigationDelegate = watch;
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 1060, 750)
            styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable |
                NSWindowStyleMaskResizable backing:NSBackingStoreBuffered defer:NO];
        window.releasedWhenClosed = NO;
        window.title = @"BabbleRack · Mac Watch";
        window.delegate = watch;
        window.contentView = view;
        [window center];
        [window makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
        [view loadRequest:[NSURLRequest requestWithURL:watch.page]];
        [overlay start];
        [NSApp run];
    }
    return 0;
}
