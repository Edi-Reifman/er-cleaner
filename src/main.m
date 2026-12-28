// ER Cleaner: окно macOS и мост между интерфейсом (index.html) и ядром (core.c).
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <ServiceManagement/ServiceManagement.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdlib.h>
#include <unistd.h>
#include "core.h"
#include "stats.h"
#include "tools.h"

static NSString *RealPath(NSString *p) {
    char *r = realpath(p.UTF8String, NULL);
    if (!r) return p;
    NSString *s = [NSString stringWithUTF8String:r];
    free(r);
    return s ? s : p;
}
static BOOL Exists(NSString *p) { return access(p.UTF8String, F_OK) == 0; }
// 0 — открыто, 1 — закрыто macOS, 2 — такого места нет
static int Probe(NSString *p) {
    int fd = open(p.UTF8String, O_RDONLY);
    if (fd < 0) return errno == ENOENT ? 2 : 1;
    // Папка может открыться, но не отдавать список, поэтому читаем её по-настоящему
    DIR *d = fdopendir(fd);
    if (!d) { int ok = errno == ENOTDIR; close(fd); return ok ? 0 : 1; }
    errno = 0;
    struct dirent *e = readdir(d);
    int bad = !e && errno;
    closedir(d);
    return bad ? 1 : 0;
}
static NSString *Str(id v) { return [v isKindOfClass:[NSString class]] ? (NSString *)v : @""; }
static NSArray *Strings(id v) {
    NSMutableArray *a = [NSMutableArray array];
    if ([v isKindOfClass:[NSArray class]])
        for (id x in (NSArray *)v) if ([x isKindOfClass:[NSString class]]) [a addObject:x];
    return a;
}
static void ListItem(void *ctx, const char *name, int type, long long uid, long long mtime) {
    NSMutableArray *a = (__bridge NSMutableArray *)ctx;
    NSString *n = [NSString stringWithUTF8String:name];
    if (n) [a addObject:@{ @"name": n, @"type": @(type), @"uid": @(uid), @"mtime": @(mtime) }];
}
static int Run(NSString *tool, NSArray *args) {
    NSTask *t = [[NSTask alloc] init];
    t.executableURL = [NSURL fileURLWithPath:tool];
    t.arguments = args;
    t.standardOutput = [NSFileHandle fileHandleWithNullDevice];
    t.standardError = [NSFileHandle fileHandleWithNullDevice];
    if (![t launchAndReturnError:nil]) return -1;
    [t waitUntilExit];
    return t.terminationStatus;
}

@interface Host : NSObject <NSApplicationDelegate, NSWindowDelegate, NSPopoverDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate>
@property (strong) NSWindow *window;
@property (strong) WKWebView *web;
@property (strong) NSStatusItem *status;
@property (strong) NSPopover *popover;
@property (strong) WKWebView *mini;
@property (copy) NSString *home;
@property (copy) NSString *tmp;
@end

@implementation Host

// ---------- операции (фоновый поток) ----------
- (NSDictionary *)env {
    NSMutableArray *running = [NSMutableArray array];
    for (NSRunningApplication *a in [NSWorkspace sharedWorkspace].runningApplications) {
        [running addObject:@{ @"id": a.bundleIdentifier ? a.bundleIdentifier : @"",
                              @"name": a.localizedName ? a.localizedName : @"",
                              @"path": a.bundleURL.path ? RealPath(a.bundleURL.path) : @"" }];
    }
    // Полный доступ проверяем по нескольким закрытым местам: одно из них macOS может закрывать отдельно.
    NSDictionary *probes = @{ @"trash": @(Probe([self.home stringByAppendingPathComponent:@".Trash"])),
        @"mail": @(Probe([self.home stringByAppendingPathComponent:@"Library/Containers/com.apple.mail/Data/Library/Mail Downloads"])),
        @"phone": @(Probe([self.home stringByAppendingPathComponent:@"Library/Application Support/MobileSync/Backup"])),
        @"safari": @(Probe([self.home stringByAppendingPathComponent:@"Library/Safari"])),
        @"messages": @(Probe([self.home stringByAppendingPathComponent:@"Library/Messages"])),
        @"rights": @(Probe([self.home stringByAppendingPathComponent:@"Library/Application Support/com.apple.TCC/TCC.db"])) };
    BOOL full = NO;
    for (NSString *k in @[ @"trash", @"safari", @"messages", @"rights" ]) if ([probes[k] intValue] == 0) full = YES;
    NSURL *u = [NSURL fileURLWithPath:self.home];
    NSDictionary *v = [u resourceValuesForKeys:@[ NSURLVolumeTotalCapacityKey, NSURLVolumeAvailableCapacityForImportantUsageKey ] error:nil];
    NSNumber *total = v[NSURLVolumeTotalCapacityKey], *freeB = v[NSURLVolumeAvailableCapacityForImportantUsageKey];
    return @{ @"home": self.home, @"tmp": self.tmp, @"uid": @(getuid()), @"fda": @(full), @"probes": probes, @"running": running,
              @"self": [NSBundle mainBundle].bundleIdentifier ? [NSBundle mainBundle].bundleIdentifier : @"",
              @"total": total ? total : @0, @"free": freeB ? freeB : @0,
              @"version": Str([[NSBundle mainBundle] objectForInfoDictionaryKey:@"CFBundleShortVersionString"]),
              @"os": [NSString stringWithFormat:@"%d.%d", (int)[NSProcessInfo processInfo].operatingSystemVersion.majorVersion,
                                                          (int)[NSProcessInfo processInfo].operatingSystemVersion.minorVersion] };
}

- (NSArray *)list:(NSString *)dir {
    NSMutableArray *a = [NSMutableArray array];
    core_list(dir.UTF8String, ListItem, (__bridge void *)a);
    return a;
}

- (void)addApp:(NSString *)path to:(NSMutableArray *)out {
    NSString *plist = [path stringByAppendingPathComponent:@"Contents/Info.plist"];
    NSDictionary *info = [NSDictionary dictionaryWithContentsOfURL:[NSURL fileURLWithPath:plist] error:nil];
    NSString *bid = Str(info[@"CFBundleIdentifier"]);
    if ([bid.lowercaseString hasPrefix:@"com.apple."]) return;
    if ([path isEqualToString:RealPath([NSBundle mainBundle].bundlePath)]) return;
    NSString *file = path.lastPathComponent.stringByDeletingPathExtension;
    [out addObject:@{ @"path": path, @"name": file, @"id": bid, @"version": Str(info[@"CFBundleShortVersionString"]),
                      @"build": Str(info[@"CFBundleVersion"]), @"feed": @([Str(info[@"SUFeedURL"]) hasPrefix:@"https://"]),
                      @"mas": @(Exists([path stringByAppendingPathComponent:@"Contents/_MASReceipt/receipt"])), @"used": @(LastUsed(path)),
                      @"names": @[ file, Str(info[@"CFBundleName"]), Str(info[@"CFBundleDisplayName"]), Str(info[@"CFBundleExecutable"]) ] }];
}

- (NSArray *)apps {
    NSMutableArray *out = [NSMutableArray array];
    for (NSString *root in @[ @"/Applications", [self.home stringByAppendingPathComponent:@"Applications"] ]) {
        for (NSDictionary *e in [self list:root]) {
            if ([e[@"type"] intValue] != CORE_DIR) continue;
            NSString *p = [root stringByAppendingPathComponent:e[@"name"]];
            if ([p.pathExtension.lowercaseString isEqualToString:@"app"]) { [self addApp:p to:out]; continue; }
            for (NSDictionary *s in [self list:p]) {
                NSString *q = [p stringByAppendingPathComponent:s[@"name"]];
                if ([s[@"type"] intValue] == CORE_DIR && [q.pathExtension.lowercaseString isEqualToString:@"app"]) [self addApp:q to:out];
            }
        }
    }
    return out;
}

- (NSString *)icon:(NSString *)path {
    NSImage *img = [[NSWorkspace sharedWorkspace] iconForFile:path];
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:96 pixelsHigh:96
        bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    if (!img || !rep) return @"";
    [NSGraphicsContext saveGraphicsState];
    [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:rep]];
    [img drawInRect:NSMakeRect(0, 0, 96, 96) fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1.0];
    [NSGraphicsContext restoreGraphicsState];
    NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    return png ? [@"data:image/png;base64," stringByAppendingString:[png base64EncodedStringWithOptions:0]] : @"";
}

- (NSDictionary *)measure:(NSArray *)paths {
    long long bytes = 0, newest = 0, logical = 0; int sockets = 0, errors = 0;
    for (NSString *p in paths) {
        CoreInfo i;
        core_measure(p.UTF8String, &i);
        bytes += i.bytes; logical += i.logical; sockets += i.sockets; errors += i.errors;
        if ((long long)i.newest > newest) newest = i.newest;
    }
    return @{ @"bytes": @(bytes), @"logical": @(logical), @"newest": @(newest), @"sockets": @(sockets), @"errors": @(errors) };
}

- (NSArray *)removePaths:(NSArray *)paths {
    NSMutableArray *out = [NSMutableArray array];
    for (NSString *p in paths) {
        long long freed = 0;
        int code = core_remove(p.UTF8String, &freed);
        [out addObject:@{ @"path": p, @"code": @(code), @"freed": @(freed) }];
    }
    return out;
}

- (NSNumber *)quit:(NSString *)path {
    BOOL (^alive)(BOOL) = ^BOOL(BOOL ask) {
        BOOL found = NO;
        for (NSRunningApplication *a in [NSWorkspace sharedWorkspace].runningApplications) {
            if (a.terminated || !a.bundleURL.path || ![RealPath(a.bundleURL.path) isEqualToString:path]) continue;
            found = YES;
            if (ask) [a terminate];                     // вежливо: программа успеет спросить про сохранение
        }
        return found;
    };
    __block BOOL found = NO;
    dispatch_sync(dispatch_get_main_queue(), ^{ found = alive(YES); });
    for (int i = 0; found && i < 40; i++) {
        usleep(250000);
        dispatch_sync(dispatch_get_main_queue(), ^{ found = alive(NO); });
    }
    return @(!found);
}

- (NSArray *)trash:(NSArray *)paths mode:(NSString *)mode {
    NSMutableArray *ask = [NSMutableArray array];
    NSMutableSet *refused = [NSMutableSet set];
    for (NSString *p in paths) {
        const char *c = p.UTF8String;
        if (!([mode isEqualToString:@"map"] ? core_can_trash_map(c) : [mode isEqualToString:@"file"] ? core_can_trash_file(c) : core_can_trash(c))) { [refused addObject:p]; continue; }
        if (!Exists(p)) continue;
        if ([p hasPrefix:[self.home stringByAppendingString:@"/Library/LaunchAgents/"]])
            Run(@"/bin/launchctl", @[ @"bootout", [NSString stringWithFormat:@"gui/%d", (int)getuid()], p ]);
        NSURL *u = [NSURL fileURLWithPath:p];
        if (![[NSFileManager defaultManager] trashItemAtURL:u resultingItemURL:nil error:nil] && Exists(p)) [ask addObject:p];
    }
    if (ask.count) {
        // Файлы, которым нужны права администратора: Finder сам спросит пароль, приложение его не видит.
        NSArray *script = @[ @"-e", @"on run argv", @"-e", @"set l to {}", @"-e", @"repeat with p in argv",
            @"-e", @"set end of l to ((POSIX file (contents of p)) as alias)", @"-e", @"end repeat",
            @"-e", @"with timeout of 600 seconds", @"-e", @"tell application \"Finder\" to delete l",
            @"-e", @"end timeout", @"-e", @"end run" ];
        Run(@"/usr/bin/osascript", [script arrayByAddingObjectsFromArray:ask]);
    }
    NSMutableArray *out = [NSMutableArray array];
    for (NSString *p in paths) [out addObject:@{ @"path": p, @"ok": @(![refused containsObject:p] && !Exists(p)) }];
    return out;
}

- (id)perform:(NSString *)op args:(NSDictionary *)a {
    if ([op isEqualToString:@"env"]) return [self env];
    if ([op isEqualToString:@"apps"]) return [self apps];
    if ([op isEqualToString:@"list"]) return [self list:Str(a[@"path"])];
    if ([op isEqualToString:@"icon"]) return [self icon:Str(a[@"path"])];
    if ([op isEqualToString:@"measure"]) return [self measure:Strings(a[@"paths"])];
    if ([op isEqualToString:@"remove"]) return [self removePaths:Strings(a[@"paths"])];
    if ([op isEqualToString:@"quit"]) return [self quit:Str(a[@"path"])];
    if ([op isEqualToString:@"trash"]) return [self trash:Strings(a[@"paths"]) mode:Str(a[@"mode"])];
    if ([op isEqualToString:@"can"]) {
        NSMutableArray *out = [NSMutableArray array];
        for (NSString *p in Strings(a[@"paths"])) [out addObject:@(core_can_trash_map(p.UTF8String) != 0)];
        return out;
    }
    if ([op isEqualToString:@"reveal"]) {
        NSURL *u = [NSURL fileURLWithPath:Str(a[@"path"])];
        dispatch_async(dispatch_get_main_queue(), ^{ [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[ u ]]; });
        return @YES;
    }
    if ([op isEqualToString:@"access"]) {
        NSURL *u = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"];
        NSURL *me = [NSURL fileURLWithPath:[NSBundle mainBundle].bundlePath];
        dispatch_async(dispatch_get_main_queue(), ^{
            [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[ me ]];     // чтобы перетащить программу в список
            [[NSWorkspace sharedWorkspace] openURL:u];
        });
        return @YES;
    }
    if ([op isEqualToString:@"restart"]) {               // новый доступ macOS отдаёт только новому запуску
        NSTask *t = [[NSTask alloc] init];
        t.executableURL = [NSURL fileURLWithPath:@"/bin/sh"];
        t.arguments = @[ @"-c", @"while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; exec /usr/bin/open \"$2\"", @"sh",
                         [NSString stringWithFormat:@"%d", (int)getpid()], [NSBundle mainBundle].bundlePath ];
        if (![t launchAndReturnError:nil]) return @NO;
        dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
        return @YES;
    }
    if ([op isEqualToString:@"stats"]) return StatsNow();
    if ([op isEqualToString:@"devices"]) return StatsDevices();
    if ([op isEqualToString:@"login"]) return [self login:a[@"on"]];
    if ([op isEqualToString:@"open"]) {
        NSString *tab = Str(a[@"tab"]);
        if (![@[ @"home", @"clean", @"safe", @"speed", @"apps", @"files", @"map" ] containsObject:tab]) tab = @"home";
        dispatch_async(dispatch_get_main_queue(), ^{
            [self.popover performClose:nil];
            [self showWindow];
            [self.web evaluateJavaScript:[NSString stringWithFormat:@"go('%@')", tab] completionHandler:nil];
        });
        return @YES;
    }
    if ([op isEqualToString:@"height"]) {
        CGFloat h = MAX(200, MIN(760, [a[@"h"] isKindOfClass:[NSNumber class]] ? [a[@"h"] doubleValue] : 0));
        dispatch_async(dispatch_get_main_queue(), ^{ self.popover.contentSize = NSMakeSize(340, h); });
        return @YES;
    }
    if ([op isEqualToString:@"exit"]) {
        dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
        return @YES;
    }
    return Tool(op, a, self.home);
}

// Запуск при входе в систему. on == nil — только узнать состояние.
- (NSDictionary *)login:(id)on {
    if (@available(macOS 13.0, *)) {
        SMAppService *s = [SMAppService mainAppService];
        if ([on isKindOfClass:[NSNumber class]]) {
            if ([on boolValue]) [s registerAndReturnError:nil]; else [s unregisterAndReturnError:nil];
        }
        return @{ @"supported": @YES, @"on": @(s.status == SMAppServiceStatusEnabled) };
    }
    return @{ @"supported": @NO, @"on": @NO };
}

// ---------- мост ----------
- (void)userContentController:(WKUserContentController *)c didReceiveScriptMessage:(WKScriptMessage *)m
                 replyHandler:(void (^)(id, NSString *))reply {
    NSDictionary *body = [m.body isKindOfClass:[NSDictionary class]] ? (NSDictionary *)m.body : @{};
    NSString *op = Str(body[@"op"]);
    NSDictionary *args = [body[@"args"] isKindOfClass:[NSDictionary class]] ? body[@"args"] : @{};
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        id result = nil;
        @autoreleasepool { result = [self perform:op args:args]; }
        NSData *json = result ? [NSJSONSerialization dataWithJSONObject:@[ result ] options:0 error:nil] : nil;
        NSString *s = json ? [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] : nil;
        dispatch_async(dispatch_get_main_queue(), ^{ reply(s, s ? nil : @"Операция не выполнена"); });
    });
}

// Окно показывает только свой файл, никаких внешних страниц.
- (void)webView:(WKWebView *)w decidePolicyForNavigationAction:(WKNavigationAction *)n
                                               decisionHandler:(void (^)(WKNavigationActionPolicy))done {
    done(n.request.URL.isFileURL ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

// ---------- запуск ----------
- (void)buildMenu {
    NSMenu *bar = [[NSMenu alloc] init];
    NSMenuItem *appItem = [[NSMenuItem alloc] init], *editItem = [[NSMenuItem alloc] init];
    [bar addItem:appItem]; [bar addItem:editItem];
    NSMenu *app = [[NSMenu alloc] init];
    [app addItemWithTitle:@"О программе ER Cleaner" action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
    [app addItem:[NSMenuItem separatorItem]];
    [app addItemWithTitle:@"Скрыть ER Cleaner" action:@selector(hide:) keyEquivalent:@"h"];
    [app addItemWithTitle:@"Завершить ER Cleaner" action:@selector(terminate:) keyEquivalent:@"q"];
    appItem.submenu = app;
    NSMenu *edit = [[NSMenu alloc] initWithTitle:@"Правка"];
    [edit addItemWithTitle:@"Вырезать" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"Скопировать" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"Вставить" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"Выбрать всё" action:@selector(selectAll:) keyEquivalent:@"a"];
    editItem.submenu = edit;
    NSApp.mainMenu = bar;
}

- (void)applicationDidFinishLaunching:(NSNotification *)n {
    self.home = RealPath(NSHomeDirectory());
    self.tmp = RealPath(NSTemporaryDirectory());
    core_init(self.home.UTF8String, self.tmp.UTF8String, "", RealPath([NSBundle mainBundle].bundlePath).UTF8String);
    [self buildMenu];

    NSRect r = NSMakeRect(0, 0, 1200, 800);
    self.web = [self page:@"index" frame:r];
    self.window = [[NSWindow alloc] initWithContentRect:r
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
        backing:NSBackingStoreBuffered defer:NO];
    self.window.releasedWhenClosed = NO;
    self.window.delegate = self;
    self.window.title = @"ER Cleaner";
    self.window.minSize = NSMakeSize(900, 600);
    self.window.contentView = self.web;
    [self.window center];

    self.mini = [self page:@"widget" frame:NSMakeRect(0, 0, 340, 560)];
    NSViewController *vc = [[NSViewController alloc] init];
    vc.view = self.mini;
    self.popover = [[NSPopover alloc] init];
    self.popover.contentViewController = vc;
    self.popover.contentSize = NSMakeSize(340, 560);
    self.popover.behavior = NSPopoverBehaviorTransient;
    self.popover.delegate = self;
    self.status = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
    NSImage *icon = [NSImage imageWithSystemSymbolName:@"internaldrive" accessibilityDescription:@"ER Cleaner"];
    if (icon) self.status.button.image = icon; else self.status.button.title = @"ER";
    self.status.button.target = self;
    self.status.button.action = @selector(toggleWidget:);
    AlertsStart();
    [self showWindow];
}

- (WKWebView *)page:(NSString *)name frame:(NSRect)r {
    WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
    cfg.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
    [cfg.userContentController addScriptMessageHandlerWithReply:self contentWorld:[WKContentWorld pageWorld] name:@"er"];
    WKWebView *w = [[WKWebView alloc] initWithFrame:r configuration:cfg];
    w.navigationDelegate = self;
    NSURL *url = [[NSBundle mainBundle] URLForResource:name withExtension:@"html"];
    [w loadFileURL:url allowingReadAccessToURL:[url URLByDeletingLastPathComponent]];
    return w;
}

- (void)showWindow {
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}
- (void)toggleWidget:(id)sender {
    if (self.popover.shown) { [self.popover performClose:sender]; return; }
    NSStatusBarButton *b = self.status.button;
    [self.popover showRelativeToRect:b.bounds ofView:b preferredEdge:NSRectEdgeMinY];
    [self.mini.window makeKeyWindow];
}
- (void)popoverDidShow:(NSNotification *)n { [self.mini evaluateJavaScript:@"start()" completionHandler:nil]; }
- (void)popoverDidClose:(NSNotification *)n { [self.mini evaluateJavaScript:@"stop()" completionHandler:nil]; }

// Окно закрыли — программа уходит из Dock, виджет в строке меню остаётся.
- (void)windowWillClose:(NSNotification *)n { [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory]; }
- (BOOL)applicationShouldHandleReopen:(NSApplication *)a hasVisibleWindows:(BOOL)v { [self showWindow]; return YES; }
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)a { return NO; }
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        static Host *host;
        host = [[Host alloc] init];
        app.delegate = host;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        [app run];
    }
    return 0;
}
