// The game overlay inside Mac Watch. The BabbleRack page posts its advice
// here; two windows that follow the Towers of Babble window show it with
// web/game-overlay.html:
//   board  transparent and click-through: ghost buildings, ranges and stats;
//   panel  clickable but never key, so typing stays with the game: plans,
//          priority, step ticks. Its commands go back to the BabbleRack page.
// Both windows stay out of screen capture. Advice stays in this process.
#import "GameOverlay.h"
#import <QuartzCore/QuartzCore.h>

static NSString *const GameOwner = @"TowersOfBabble";
static NSString *const CornerKey = @"OverlayPanelCorner";
static NSString *const FrontOnlyKey = @"OverlayOnlyWhenGameInFront";
static NSString *const PanelKey = @"OverlayShowPanel";
static NSString *const HiddenKey = @"OverlayHidden";
static const CGFloat Margin = 12;

// Takes clicks without taking the keyboard from the game.
@interface OverlayPanel : NSPanel
@end
@implementation OverlayPanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

// The first click acts even though Mac Watch is not the active app, and hover
// works while the game is.
@interface OverlayWebView : WKWebView
@end
@implementation OverlayWebView
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  for (NSTrackingArea *area in self.trackingAreas)
    if (area.owner == self && area.userInfo[@"always"]) [self removeTrackingArea:area];
  [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
                                                     options:NSTrackingMouseMoved | NSTrackingMouseEnteredAndExited |
                                                             NSTrackingActiveAlways | NSTrackingInVisibleRect
                                                       owner:self
                                                    userInfo:@{@"always": @YES}]];
}
@end

@interface GameOverlay ()
@property(nonatomic, copy) NSURL *page;
@property(nonatomic, strong) NSWindow *board;
@property(nonatomic, strong) OverlayPanel *panel;
@property(nonatomic, strong) WKWebView *boardWeb;
@property(nonatomic, strong) WKWebView *panelWeb;
@property(nonatomic, strong) NSStatusItem *item;
@property(nonatomic, strong) NSMenuItem *stateItem;
@property(nonatomic) BOOL boardReady;
@property(nonatomic) BOOL panelReady;
@property(nonatomic) NSSize panelSize;
@property(nonatomic) BOOL panelMini;
@property(nonatomic, copy) NSString *advice;
@property(nonatomic, strong) NSTimer *trackingTimer;
@property(nonatomic, strong) CADisplayLink *displayLink;
@property(nonatomic, weak) NSScreen *linkScreen;
@property(nonatomic) CGWindowID gameWindow;
@property(nonatomic) pid_t gamePid;
@property(nonatomic) CFTimeInterval lastSearch;
@property(nonatomic) BOOL debug;
@property(nonatomic, copy) NSString *lastDebug;
@end

@implementation GameOverlay

- (instancetype)initWithPage:(NSURL *)page {
  if ((self = [super init])) {
    _page = [page copy];
    _panelSize = NSMakeSize(320, 200);
    _debug = getenv("BABBLE_OVERLAY_DEBUG") != NULL;
    [NSUserDefaults.standardUserDefaults registerDefaults:@{CornerKey: @"tr", FrontOnlyKey: @YES, PanelKey: @YES, HiddenKey: @NO}];
  }
  return self;
}

- (void)log:(NSString *)line {
  if (self.debug && ![line isEqualToString:self.lastDebug]) fprintf(stderr, "overlay: %s\n", line.UTF8String);
  self.lastDebug = line;
}

- (void)prepare:(NSWindow *)w level:(NSInteger)level {
  w.opaque = NO;
  w.backgroundColor = NSColor.clearColor;
  w.hasShadow = NO;
  w.releasedWhenClosed = NO;
  // Above a borderless full-screen game window, on every Space.
  w.level = level;
  w.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary |
                         NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorIgnoresCycle;
  // Window capture never reads the overlay back.
  w.sharingType = NSWindowSharingNone;
}

- (WKWebView *)webViewIn:(NSWindow *)w view:(NSString *)view {
  WKWebViewConfiguration *config = [WKWebViewConfiguration new];
  [config.userContentController addScriptMessageHandler:self name:@"overlay"];
  WKWebView *web = [[OverlayWebView alloc] initWithFrame:w.contentView.bounds configuration:config];
  web.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  [web setValue:@NO forKey:@"drawsBackground"];
  web.navigationDelegate = self;
  if ([web respondsToSelector:@selector(setInspectable:)]) [web setValue:@YES forKey:@"inspectable"];
  w.contentView = web;
  NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"game-overlay.html?view=%@&host=app", view] relativeToURL:self.page];
  [web loadRequest:[NSURLRequest requestWithURL:url.absoluteURL cachePolicy:NSURLRequestReloadIgnoringLocalCacheData
                                timeoutInterval:10]];
  return web;
}

- (void)start {
  self.board = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 400, 300) styleMask:NSWindowStyleMaskBorderless
                                             backing:NSBackingStoreBuffered defer:NO];
  [self prepare:self.board level:NSPopUpMenuWindowLevel];
  self.board.ignoresMouseEvents = YES;
  self.boardWeb = [self webViewIn:self.board view:@"board"];

  self.panel = [[OverlayPanel alloc] initWithContentRect:NSMakeRect(0, 0, 320, 200)
                                               styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                                 backing:NSBackingStoreBuffered defer:NO];
  [self prepare:self.panel level:NSPopUpMenuWindowLevel + 1];
  self.panel.hidesOnDeactivate = NO;
  self.panel.acceptsMouseMovedEvents = YES;
  self.panelWeb = [self webViewIn:self.panel view:@"panel"];

  [self buildMenu];
  [self track];
}

#pragma mark Menu bar

- (NSMenuItem *)toggle:(NSString *)title key:(NSString *)key in:(NSMenu *)menu {
  NSMenuItem *item = [menu addItemWithTitle:title action:@selector(flip:) keyEquivalent:@""];
  item.target = self;
  item.representedObject = key;
  item.state = [NSUserDefaults.standardUserDefaults boolForKey:key] ? NSControlStateValueOn : NSControlStateValueOff;
  return item;
}

- (void)buildMenu {
  self.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
  NSImage *icon = [NSImage imageWithSystemSymbolName:@"rectangle.on.rectangle" accessibilityDescription:@"Game overlay"];
  if (icon) self.item.button.image = icon; else self.item.button.title = @"BS";
  self.item.button.toolTip = @"BabbleRack game overlay";

  NSMenu *menu = [NSMenu new];
  self.stateItem = [[NSMenuItem alloc] initWithTitle:@"Looking for the game" action:nil keyEquivalent:@""];
  self.stateItem.enabled = NO;
  [menu addItem:self.stateItem];
  [menu addItem:NSMenuItem.separatorItem];
  [self toggle:@"Hide overlay" key:HiddenKey in:menu];
  [self toggle:@"Only while the game is in front" key:FrontOnlyKey in:menu];
  [self toggle:@"Show plan panel" key:PanelKey in:menu];
  NSMenuItem *corners = [menu addItemWithTitle:@"Panel corner" action:nil keyEquivalent:@""];
  NSMenu *sub = [NSMenu new];
  NSString *current = [NSUserDefaults.standardUserDefaults stringForKey:CornerKey];
  for (NSArray *pair in @[@[@"Top right", @"tr"], @[@"Top left", @"tl"], @[@"Bottom right", @"br"], @[@"Bottom left", @"bl"]]) {
    NSMenuItem *c = [sub addItemWithTitle:pair[0] action:@selector(pickCorner:) keyEquivalent:@""];
    c.target = self;
    c.representedObject = pair[1];
    c.state = [current isEqualToString:pair[1]] ? NSControlStateValueOn : NSControlStateValueOff;
  }
  corners.submenu = sub;
  self.item.menu = menu;
}

- (void)flip:(NSMenuItem *)sender {
  BOOL on = sender.state != NSControlStateValueOn;
  [NSUserDefaults.standardUserDefaults setBool:on forKey:sender.representedObject];
  sender.state = on ? NSControlStateValueOn : NSControlStateValueOff;
  [self track];
}

- (void)pickCorner:(NSMenuItem *)sender {
  [NSUserDefaults.standardUserDefaults setObject:sender.representedObject forKey:CornerKey];
  for (NSMenuItem *c in sender.menu.itemArray) c.state = c == sender ? NSControlStateValueOn : NSControlStateValueOff;
  [self track];
}

#pragma mark Following the game window

// Window bounds start at the top left of the main display; Cocoa counts up from its bottom.
static NSRect cocoaRect(CGRect r) {
  CGFloat top = NSMaxY(NSScreen.screens.firstObject.frame);
  return NSMakeRect(r.origin.x, top - r.origin.y - r.size.height, r.size.width, r.size.height);
}

// The remembered game window alone. Asking for one window is cheap enough
// to do on every display refresh, so the overlay keeps up with a drag.
- (BOOL)knownFrame:(NSRect *)frame {
  if (!self.gameWindow) return NO;
  const void *ids[] = {(const void *)(uintptr_t)self.gameWindow};
  CFArrayRef query = CFArrayCreate(NULL, ids, 1, NULL);
  CFArrayRef list = CGWindowListCreateDescriptionFromArray(query);
  CFRelease(query);
  if (!list) return NO;
  NSDictionary *info = CFArrayGetCount(list) ? (__bridge NSDictionary *)CFArrayGetValueAtIndex(list, 0) : nil;
  CGRect bounds;
  BOOL ok = info && [info[(id)kCGWindowIsOnscreen] boolValue] && [info[(id)kCGWindowAlpha] doubleValue] > 0 &&
            CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)info[(id)kCGWindowBounds], &bounds) &&
            bounds.size.width >= 200 && bounds.size.height >= 150;
  CFRelease(list);
  if (ok) *frame = cocoaRect(bounds);
  return ok;
}

// The game window: the remembered one between full searches, which run
// twice a second in case the game opened a larger window.
- (BOOL)gameFrame:(NSRect *)frame pid:(pid_t *)pid {
  CFTimeInterval now = CFAbsoluteTimeGetCurrent();
  if (now - self.lastSearch < 0.5 && [self knownFrame:frame]) {
    *pid = self.gamePid;
    return YES;
  }
  self.lastSearch = now;
  CGWindowID found = 0;
  BOOL ok = [self searchFrame:frame pid:pid window:&found];
  self.gameWindow = ok ? found : 0;
  self.gamePid = ok ? *pid : 0;
  return ok;
}

// The largest on-screen game window, in Cocoa screen coordinates.
- (BOOL)searchFrame:(NSRect *)frame pid:(pid_t *)pid window:(CGWindowID *)window {
  CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
                                               kCGNullWindowID);
  if (!list) return NO;
  CGRect best = CGRectNull;
  pid_t owner = 0;
  CGWindowID number = 0;
  for (NSDictionary *info in (__bridge NSArray *)list) {
    if (![info[(id)kCGWindowOwnerName] isEqualToString:GameOwner]) continue;
    if ([info[(id)kCGWindowLayer] intValue] != 0 || [info[(id)kCGWindowAlpha] doubleValue] <= 0) continue;
    CGRect bounds;
    if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)info[(id)kCGWindowBounds], &bounds)) continue;
    if (bounds.size.width < 200 || bounds.size.height < 150) continue;
    if (CGRectIsNull(best) || bounds.size.width * bounds.size.height > best.size.width * best.size.height) {
      best = bounds;
      owner = [info[(id)kCGWindowOwnerPID] intValue];
      number = [info[(id)kCGWindowNumber] unsignedIntValue];
    }
  }
  CFRelease(list);
  if (CGRectIsNull(best)) return NO;
  *frame = cocoaRect(best);
  *pid = owner;
  *window = number;
  return YES;
}

- (NSRect)panelFrameIn:(NSRect)game {
  // A minimized panel always sits in the top right corner.
  NSString *corner = self.panelMini ? @"tr" : [NSUserDefaults.standardUserDefaults stringForKey:CornerKey];
  CGFloat w = MIN(self.panelSize.width, game.size.width - 2 * Margin);
  CGFloat h = MIN(self.panelSize.height, game.size.height - 2 * Margin);
  CGFloat x = [corner hasSuffix:@"l"] ? NSMinX(game) + Margin : NSMaxX(game) - Margin - w;
  CGFloat y = [corner hasPrefix:@"b"] ? NSMinY(game) + Margin : NSMaxY(game) - Margin - h;
  return NSMakeRect(round(x), round(y), round(w), round(h));
}

- (void)place:(NSWindow *)w frame:(NSRect)frame show:(BOOL)show {
  if (!show) {
    if (w.visible) [w orderOut:nil];
    return;
  }
  // A move alone keeps the page as drawn; only a resize lays it out again.
  if (NSEqualSizes(w.frame.size, frame.size)) {
    if (!NSEqualPoints(w.frame.origin, frame.origin)) [w setFrameOrigin:frame.origin];
  } else {
    [w setFrame:frame display:YES];
  }
  if (!w.visible) [w orderFrontRegardless];
}

- (void)track {
  NSUserDefaults *d = NSUserDefaults.standardUserDefaults;
  NSRect frame = NSZeroRect;
  pid_t pid = 0;
  BOOL found = [self gameFrame:&frame pid:&pid];
  // Clicking the panel or the menu bar icon leaves the game in front. When
  // BabbleRack itself is in front, the overlay steps aside for its window.
  BOOL front = found && NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == pid;
  BOOL show = found && ![d boolForKey:HiddenKey] && (front || ![d boolForKey:FrontOnlyKey]);
  BOOL showPanel = show && self.panelReady && [d boolForKey:PanelKey];
  NSRect panelFrame = [self panelFrameIn:frame];
  NSString *title = !found ? @"Game window not on screen" : front ? @"Over the game" : @"Game in background";
  if (![self.stateItem.title isEqualToString:title]) self.stateItem.title = title;
  [self follow:show screen:self.board.screen ?: NSScreen.mainScreen];
  if (self.debug) [self log:[NSString stringWithFormat:@"found=%d front=%d board=%d panel=%d advice=%lu show=%d frame=%@ panel=%@", found,
             front, self.boardReady, self.panelReady, (unsigned long)self.advice.length, show,
             NSStringFromRect(frame), NSStringFromRect(panelFrame)]];
  [self place:self.board frame:frame show:show && self.boardReady];
  [self place:self.panel frame:panelFrame show:showPanel];
}

// A visible overlay follows the game on every refresh of its display. While
// the game is absent, behind another app or hidden, a slow timer looks for it.
- (void)follow:(BOOL)fast screen:(NSScreen *)screen {
  if (fast) {
    [self.trackingTimer invalidate];
    self.trackingTimer = nil;
    if (self.displayLink && self.linkScreen != screen) {
      [self.displayLink invalidate];
      self.displayLink = nil;
    }
    if (!self.displayLink) {
      self.displayLink = [screen displayLinkWithTarget:self selector:@selector(refresh:)];
      [self.displayLink addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
      self.linkScreen = screen;
    }
    return;
  }
  [self.displayLink invalidate];
  self.displayLink = nil;
  if (!self.trackingTimer) {
    self.trackingTimer = [NSTimer scheduledTimerWithTimeInterval:0.5 repeats:YES block:^(NSTimer *timer) {
      [self track];
    }];
  }
}

- (void)refresh:(CADisplayLink *)link {
  [self track];
}

#pragma mark Pages

- (void)push:(WKWebView *)web {
  if (!self.advice) return;
  [web evaluateJavaScript:[NSString stringWithFormat:@"window.overlayState&&overlayState(%@)", self.advice]
        completionHandler:nil];
}

- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
  if (web == self.boardWeb) self.boardReady = YES;
  else if (web == self.panelWeb) self.panelReady = YES;
  [self push:web];
  [self track];
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  [self log:[NSString stringWithFormat:@"page failed: %@", error.localizedDescription]];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
  if (web == self.boardWeb) self.boardReady = NO; else self.panelReady = NO;
  [web reload];
}

// Stay on the overlay page.
- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
  NSURL *url = action.request.URL;
  BOOL ours = action.targetFrame.isMainFrame && [url.host isEqual:self.page.host] && [url.port isEqual:self.page.port] &&
              [url.path isEqual:@"/game-overlay.html"];
  decide(ours ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
  if (!message.frameInfo.isMainFrame) return;
  WKWebView *from = message.webView;
  if ([message.name isEqualToString:@"babbleOverlay"]) {
    // Advice from the BabbleRack page: one JSON object, passed on as is.
    if (from != self.source || ![message.body isKindOfClass:NSString.class]) return;
    NSString *json = message.body;
    id parsed = [NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    if (![parsed isKindOfClass:NSDictionary.class]) return;
    self.advice = json;
    if (self.boardReady) [self push:self.boardWeb];
    if (self.panelReady) [self push:self.panelWeb];
    return;
  }
  if (from != self.boardWeb && from != self.panelWeb) return;
  NSDictionary *body = [message.body isKindOfClass:NSDictionary.class] ? message.body : @{};
  NSString *kind = body[@"kind"];
  if ([kind isEqualToString:@"size"] && from == self.panelWeb) {
    CGFloat w = [body[@"width"] doubleValue], h = [body[@"height"] doubleValue];
    if (w > 40 && h > 20) {
      self.panelSize = NSMakeSize(ceil(w), ceil(h));
      self.panelMini = [body[@"mini"] boolValue];
      [self track];
    }
  } else if ([kind isEqualToString:@"ui"] && [body[@"ui"] isKindOfClass:NSDictionary.class]) {
    // Hover and range settings are shared between the two windows.
    NSData *json = [NSJSONSerialization dataWithJSONObject:body[@"ui"] options:0 error:nil];
    if (!json) return;
    NSString *js = [NSString stringWithFormat:@"window.overlayUi&&overlayUi(%@)",
                    [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]];
    [(from == self.panelWeb ? self.boardWeb : self.panelWeb) evaluateJavaScript:js completionHandler:nil];
  } else if ([kind isEqualToString:@"command"] && [body[@"command"] isKindOfClass:NSDictionary.class]) {
    // Only the panel's five commands reach the page, rebuilt from known fields.
    NSDictionary *c = body[@"command"];
    NSString *type = c[@"type"];
    if (![@[@"plan", @"check", @"goal", @"deeper", @"pause"] containsObject:type]) return;
    NSMutableDictionary *clean = [NSMutableDictionary dictionaryWithObject:type forKey:@"type"];
    if ([c[@"index"] isKindOfClass:NSNumber.class]) clean[@"index"] = @([c[@"index"] integerValue]);
    if ([c[@"value"] isKindOfClass:NSString.class] && [c[@"value"] length] <= 40) clean[@"value"] = c[@"value"];
    NSData *json = [NSJSONSerialization dataWithJSONObject:clean options:0 error:nil];
    NSString *js = [NSString stringWithFormat:@"window.gameOverlayFeed&&(gameOverlayFeed.apply(%@),gameOverlayFeed.publish())",
                    [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]];
    [self log:[NSString stringWithFormat:@"command %@", clean]];
    [self.source evaluateJavaScript:js completionHandler:nil];
  }
}

@end
