// Инструменты: файлы, защита, автозагрузка, обслуживание, обновления, уведомления, протирка экрана.
#import <Cocoa/Cocoa.h>
#import <CoreServices/CoreServices.h>
#import <ImageIO/ImageIO.h>
#import <UserNotifications/UserNotifications.h>
#include <stdlib.h>
#include <sys/xattr.h>
#include <unistd.h>
#include "core.h"
#include "stats.h"
#include "tools.h"

static NSString *S(id v) { return [v isKindOfClass:[NSString class]] ? (NSString *)v : @""; }
static double N(id v) { return [v isKindOfClass:[NSNumber class]] ? [(NSNumber *)v doubleValue] : 0; }
static NSArray *A(id v) {
    NSMutableArray *a = [NSMutableArray array];
    if ([v isKindOfClass:[NSArray class]]) for (id x in (NSArray *)v) if ([x isKindOfClass:[NSString class]]) [a addObject:x];
    return a;
}
static NSString *Text(NSData *d) {
    NSString *s = d ? [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding] : nil;
    return s ? s : @"";
}
// Вывод команды вместе с сообщениями об ошибках (codesign пишет именно туда).
static NSString *Shell(NSString *tool, NSArray *args, int *code) {
    NSTask *t = [[NSTask alloc] init];
    NSPipe *p = [NSPipe pipe];
    t.executableURL = [NSURL fileURLWithPath:tool];
    t.arguments = args;
    t.standardOutput = p;
    t.standardError = p;
    if (code) *code = -1;
    if (![t launchAndReturnError:nil]) return @"";
    NSData *d = [p.fileHandleForReading readDataToEndOfFile];
    [t waitUntilExit];
    if (code) *code = t.terminationStatus;
    return Text(d);
}
// Команда с правами администратора: пароль спрашивает macOS. Сюда попадают только команды из этого файла.
static NSDictionary *Admin(NSString *cmd) {
    int code = 0;
    NSString *out = Shell(@"/usr/bin/osascript", @[ @"-e", @"on run argv", @"-e", @"with timeout of 1800 seconds",
        @"-e", @"do shell script (item 1 of argv) with administrator privileges", @"-e", @"end timeout", @"-e", @"end run", cmd ], &code);
    return @{ @"ok": @(code == 0), @"out": out };
}
static BOOL SafeLabel(NSString *s) {
    NSCharacterSet *bad = [NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-"].invertedSet;
    return s.length > 0 && ![s hasPrefix:@"-"] && [s rangeOfCharacterFromSet:bad].location == NSNotFound;
}

// ---------- файлы ----------
static void OnFile(void *ctx, const char *path, long long size, long long used, long long mtime) {
    NSString *p = [NSString stringWithUTF8String:path];
    if (p) [(__bridge NSMutableArray *)ctx addObject:@{ @"path": p, @"bytes": @(size), @"used": @(used), @"mtime": @(mtime) }];
}
static void OnDup(void *ctx, int group, const char *path, long long size, long long mtime) {
    NSString *p = [NSString stringWithUTF8String:path];
    if (p) [(__bridge NSMutableArray *)ctx addObject:@{ @"group": @(group), @"path": p, @"bytes": @(size), @"mtime": @(mtime) }];
}
static NSArray *Dups(NSArray *roots, long long min) {
    NSMutableArray *out = [NSMutableArray array];
    const char *c[16]; int n = 0;
    for (NSString *r in roots) if (n < 16) c[n++] = r.UTF8String;
    core_dups(c, n, min, OnDup, (__bridge void *)out);
    return out;
}
static CGImageRef Thumb(NSString *path, int side) CF_RETURNS_RETAINED;
static CGImageRef Thumb(NSString *path, int side) {
    CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:path], NULL);
    if (!src) return NULL;
    NSDictionary *o = @{ (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
                         (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
                         (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(side) };
    CGImageRef img = CGImageSourceCreateThumbnailAtIndex(src, 0, (__bridge CFDictionaryRef)o);
    CFRelease(src);
    return img;
}
// Отпечаток картинки 9×8: сравнение яркости соседних точек, 64 бита двумя числами.
static NSDictionary *ImageHash(NSDictionary *f) {
    unsigned char px[72] = { 0 };
    CGImageRef img = Thumb(f[@"path"], 160);
    if (!img) return nil;
    double ratio = (double)CGImageGetWidth(img) / (double)MAX((size_t)1, CGImageGetHeight(img));
    CGColorSpaceRef gray = CGColorSpaceCreateDeviceGray();
    CGContextRef c = CGBitmapContextCreate(px, 9, 8, 8, 9, gray, (uint32_t)kCGImageAlphaNone);
    CGColorSpaceRelease(gray);
    if (c) {
        CGContextSetInterpolationQuality(c, kCGInterpolationHigh);
        CGContextDrawImage(c, CGRectMake(0, 0, 9, 8), img);
        CGContextRelease(c);
    }
    CGImageRelease(img);
    if (!c) return nil;
    unsigned int h[2] = { 0, 0 };
    for (int y = 0; y < 8; y++) for (int x = 0; x < 8; x++) if (px[y * 9 + x] > px[y * 9 + x + 1]) h[y / 4] |= 1u << ((y % 4) * 8 + x);
    return @{ @"path": f[@"path"], @"bytes": f[@"bytes"], @"mtime": f[@"mtime"], @"a": @(h[0]), @"b": @(h[1]), @"ratio": @(ratio) };
}
static NSArray *Images(NSArray *roots) {
    NSMutableArray *all = [NSMutableArray array], *out = [NSMutableArray array];
    NSSet *ext = [NSSet setWithArray:@[ @"jpg", @"jpeg", @"png", @"heic", @"heif", @"webp", @"tif", @"tiff", @"dng", @"arw", @"cr2", @"nef" ]];
    for (NSString *r in roots) core_walk(r.UTF8String, 50000, OnFile, (__bridge void *)all);
    int left = 15000;
    for (NSDictionary *f in all) @autoreleasepool {
        if (![ext containsObject:[f[@"path"] pathExtension].lowercaseString]) continue;
        if (left-- <= 0) break;
        NSDictionary *h = ImageHash(f);
        if (h) [out addObject:h];
    }
    return out;
}
static NSString *Preview(NSString *path) {
    CGImageRef img = Thumb(path, 240);
    if (!img) return @"";
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:img];
    CGImageRelease(img);
    NSData *d = [rep representationUsingType:NSBitmapImageFileTypeJPEG properties:@{ NSImageCompressionFactor: @0.7 }];
    return d ? [@"data:image/jpeg;base64," stringByAppendingString:[d base64EncodedStringWithOptions:0]] : @"";
}
// Какая программа скачала файл: третье поле отметки карантина.
static NSString *Source(NSString *path) {
    char buf[1024];
    ssize_t n = getxattr(path.UTF8String, "com.apple.quarantine", buf, sizeof buf - 1, 0, XATTR_NOFOLLOW);
    if (n <= 0) return @"";
    buf[n] = 0;
    NSString *s = [NSString stringWithUTF8String:buf];
    NSArray *p = [s componentsSeparatedByString:@";"];
    return p.count > 2 ? p[2] : @"";
}
long long LastUsed(NSString *path) {
    MDItemRef item = MDItemCreateWithURL(NULL, (__bridge CFURLRef)[NSURL fileURLWithPath:path]);
    if (!item) return 0;
    id d = (__bridge_transfer id)MDItemCopyAttribute(item, kMDItemLastUsedDate);
    CFRelease(item);
    return [d isKindOfClass:[NSDate class]] ? (long long)[(NSDate *)d timeIntervalSince1970] : 0;
}

// ---------- автозагрузка ----------
static NSSet *Disabled(NSString *domain) {
    NSMutableSet *s = [NSMutableSet set];
    for (NSString *l in [Shell(@"/bin/launchctl", @[ @"print-disabled", domain ], NULL) componentsSeparatedByString:@"\n"]) {
        if (![l containsString:@"=> disabled"] && ![l containsString:@"=> true"]) continue;
        NSArray *p = [l componentsSeparatedByString:@"\""];
        if (p.count > 1) [s addObject:p[1]];
    }
    return s;
}
static NSArray *Agents(NSString *home) {
    NSMutableArray *out = [NSMutableArray array];
    NSString *gui = [NSString stringWithFormat:@"gui/%d", (int)getuid()];
    NSSet *offUser = Disabled(gui), *offSys = Disabled(@"system");
    NSArray *dirs = @[ @[ [home stringByAppendingPathComponent:@"Library/LaunchAgents"], @"user" ],
                       @[ @"/Library/LaunchAgents", @"global" ], @[ @"/Library/LaunchDaemons", @"daemon" ] ];
    for (NSArray *d in dirs) {
        for (NSString *f in [[NSFileManager defaultManager] contentsOfDirectoryAtPath:d[0] error:nil]) {
            if (![f.pathExtension.lowercaseString isEqualToString:@"plist"] || [f.lowercaseString hasPrefix:@"com.apple."]) continue;
            NSString *path = [d[0] stringByAppendingPathComponent:f];
            NSDictionary *p = [NSDictionary dictionaryWithContentsOfURL:[NSURL fileURLWithPath:path] error:nil];
            NSArray *args = A(p[@"ProgramArguments"]);
            NSString *prog = S(p[@"Program"]), *label = S(p[@"Label"]);
            if (!prog.length && args.count) prog = args[0];
            BOOL absolute = [prog hasPrefix:@"/"], exists = !absolute || access(prog.UTF8String, F_OK) == 0;
            NSSet *off = [d[1] isEqualToString:@"daemon"] ? offSys : offUser;
            [out addObject:@{ @"path": path, @"scope": d[1], @"label": label.length ? label : f.stringByDeletingPathExtension, @"prog": prog,
                @"args": [args componentsJoinedByString:@" "], @"exists": @(exists), @"disabled": @([off containsObject:label]), @"readable": @(p != nil),
                @"sign": absolute && exists ? Shell(@"/usr/bin/codesign", @[ @"-dv", @"--verbose=2", prog ], NULL) : @"" }];
        }
    }
    return out;
}
static NSDictionary *AgentSet(NSString *scope, NSString *label, NSString *path, BOOL on, NSString *home) {
    if (!SafeLabel(label)) return @{ @"ok": @NO, @"out": @"Недопустимое имя" };
    if ([scope isEqualToString:@"daemon"])
        return Admin([NSString stringWithFormat:on ? @"/bin/launchctl enable system/%@" : @"/bin/launchctl disable system/%@", label]);
    NSString *dir = path.stringByDeletingLastPathComponent, *gui = [NSString stringWithFormat:@"gui/%d", (int)getuid()];
    if (![dir isEqualToString:@"/Library/LaunchAgents"] && ![dir isEqualToString:[home stringByAppendingPathComponent:@"Library/LaunchAgents"]])
        return @{ @"ok": @NO, @"out": @"" };
    NSString *target = [NSString stringWithFormat:@"%@/%@", gui, label];
    int code = 0;
    NSString *out = Shell(@"/bin/launchctl", @[ on ? @"enable" : @"disable", target ], &code);
    if (on) Shell(@"/bin/launchctl", @[ @"bootstrap", gui, path ], NULL); else Shell(@"/bin/launchctl", @[ @"bootout", target ], NULL);
    return @{ @"ok": @(code == 0), @"out": out };
}
static id LoginItems(void) {
    int code = 0;
    NSString *js = @"JSON.stringify(Application('System Events').loginItems().map(i=>{let p='';try{p=i.path()}catch(e){};return {name:i.name(),path:p||''}}))";
    NSString *out = Shell(@"/usr/bin/osascript", @[ @"-l", @"JavaScript", @"-e", js ], &code);
    NSData *d = [out dataUsingEncoding:NSUTF8StringEncoding];
    id list = code == 0 && d ? [NSJSONSerialization JSONObjectWithData:d options:0 error:nil] : nil;
    NSMutableArray *res = [NSMutableArray array];
    if ([list isKindOfClass:[NSArray class]]) for (id i in list) {
        if (![i isKindOfClass:[NSDictionary class]]) continue;
        NSString *p = S(i[@"path"]);
        [res addObject:@{ @"name": S(i[@"name"]), @"path": p, @"exists": @(p.length && access(p.UTF8String, F_OK) == 0) }];
    }
    return @{ @"ok": @(code == 0), @"items": res };
}

// ---------- защита ----------
static NSDictionary *Security(void) {
    return @{ @"gatekeeper": Shell(@"/usr/sbin/spctl", @[ @"--status" ], NULL), @"filevault": Shell(@"/usr/bin/fdesetup", @[ @"status" ], NULL),
              @"sip": Shell(@"/usr/bin/csrutil", @[ @"status" ], NULL),
              @"firewall": Shell(@"/usr/libexec/ApplicationFirewall/socketfilterfw", @[ @"--getglobalstate" ], NULL) };
}
static NSArray *Permissions(NSString *home) {
    NSMutableArray *out = [NSMutableArray array];
    for (NSString *db in @[ [home stringByAppendingPathComponent:@"Library/Application Support/com.apple.TCC/TCC.db"], @"/Library/Application Support/com.apple.TCC/TCC.db" ]) {
        int code = 0;
        NSString *t = Shell(@"/usr/bin/sqlite3", @[ @"-readonly", @"-separator", @"|", db, @"select service,client,auth_value from access where client_type=0" ], &code);
        if (code) continue;
        for (NSString *l in [t componentsSeparatedByString:@"\n"]) {
            NSArray *p = [l componentsSeparatedByString:@"|"];
            if (p.count != 3 || [p[2] intValue] < 2) continue;
            NSURL *u = [[NSWorkspace sharedWorkspace] URLForApplicationWithBundleIdentifier:p[1]];
            [out addObject:@{ @"service": p[0], @"id": p[1], @"path": u.path ? u.path : @"" }];
        }
    }
    return out;
}

// ---------- обслуживание ----------
static NSDictionary *Task(NSString *id_, NSString *home) {
    int code = 0;
    if ([id_ isEqualToString:@"dns"]) return Admin(@"/usr/bin/dscacheutil -flushcache; /usr/bin/killall -HUP mDNSResponder");
    if ([id_ isEqualToString:@"ram"]) return Admin(@"/usr/sbin/purge");
    if ([id_ isEqualToString:@"spotlight"]) return Admin(@"/usr/bin/mdutil -E /");
    if ([id_ isEqualToString:@"snapshots"]) return Admin(@"/usr/bin/tmutil thinlocalsnapshots / 999999999999 4");
    if ([id_ isEqualToString:@"rights"]) return Admin([NSString stringWithFormat:@"/usr/sbin/diskutil resetUserPermissions / %d", (int)getuid()]);
    if ([id_ isEqualToString:@"disk"]) {
        NSString *o = Shell(@"/usr/sbin/diskutil", @[ @"verifyVolume", @"/" ], &code);
        return @{ @"ok": @(code == 0), @"out": o };
    }
    if ([id_ isEqualToString:@"openwith"]) {
        NSString *o = Shell(@"/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
            @[ @"-r", @"-domain", @"local", @"-domain", @"system", @"-domain", @"user" ], &code);
        return @{ @"ok": @(code == 0), @"out": o };
    }
    if ([id_ isEqualToString:@"finder"]) {
        Shell(@"/usr/bin/qlmanage", @[ @"-r", @"cache" ], NULL);
        NSString *o = Shell(@"/usr/bin/killall", @[ @"Finder", @"Dock" ], &code);
        return @{ @"ok": @(code == 0), @"out": o };
    }
    if ([id_ isEqualToString:@"mail"]) {
        if ([NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.mail"].count) return @{ @"ok": @NO, @"out": @"Сначала закройте Почту." };
        NSString *base = [home stringByAppendingPathComponent:@"Library/Mail"], *db = nil;
        for (NSString *v in [[NSFileManager defaultManager] contentsOfDirectoryAtPath:base error:nil]) {
            NSString *p = [base stringByAppendingPathComponent:[v stringByAppendingPathComponent:@"MailData/Envelope Index"]];
            if ([v hasPrefix:@"V"] && access(p.UTF8String, F_OK) == 0) db = p;
        }
        if (!db) return @{ @"ok": @NO, @"out": @"База Почты не найдена. Возможно, нужен полный доступ к диску." };
        NSString *o = Shell(@"/usr/bin/sqlite3", @[ db, @"vacuum;" ], &code);
        return @{ @"ok": @(code == 0), @"out": o };
    }
    return @{ @"ok": @NO, @"out": @"" };
}
static NSArray *Processes(void) {
    NSMutableDictionary *sum = [NSMutableDictionary dictionary];
    for (NSString *line in [Text(Output(@"/bin/ps", @[ @"-axo", @"rss=,pcpu=,comm=" ])) componentsSeparatedByString:@"\n"]) {
        NSRange slash = [line rangeOfString:@"/"], app = [line rangeOfString:@".app/"];
        if (slash.location == NSNotFound || app.location == NSNotFound || app.location < slash.location) continue;
        NSString *path = [line substringWithRange:NSMakeRange(slash.location, app.location + 4 - slash.location)];
        if ([path hasPrefix:@"/System/"]) continue;
        NSScanner *sc = [NSScanner scannerWithString:[line substringToIndex:slash.location]];
        sc.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
        double rss = 0, cpu = 0;
        [sc scanDouble:&rss]; [sc scanDouble:&cpu];
        NSArray *o = sum[path];
        sum[path] = @[ @((o ? [o[0] doubleValue] : 0) + rss * 1024), @((o ? [o[1] doubleValue] : 0) + cpu) ];
    }
    NSMutableArray *out = [NSMutableArray array];
    for (NSString *p in sum) [out addObject:@{ @"path": p, @"name": p.lastPathComponent.stringByDeletingPathExtension, @"bytes": sum[p][0], @"cpu": sum[p][1] }];
    return out;
}

// ---------- обновления ----------
static NSString *Fetch(NSURL *u) {
    if (![u.scheme.lowercaseString isEqualToString:@"https"]) return @"";
    __block NSData *data = nil;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    cfg.timeoutIntervalForRequest = 15;
    NSURLSession *s = [NSURLSession sessionWithConfiguration:cfg];
    [[s dataTaskWithURL:u completionHandler:^(NSData *d, NSURLResponse *r, NSError *e) {
        if (!e && d.length < 8000000) data = d;
        dispatch_semaphore_signal(done);
    }] resume];
    dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 25LL * NSEC_PER_SEC));
    [s finishTasksAndInvalidate];
    return Text(data);
}
static NSDictionary *Feed(NSString *path) {
    NSDictionary *info = [NSDictionary dictionaryWithContentsOfURL:[NSURL fileURLWithPath:[path stringByAppendingPathComponent:@"Contents/Info.plist"]] error:nil];
    NSString *bid = S(info[@"CFBundleIdentifier"]), *feed = S(info[@"SUFeedURL"]);
    if (access([path stringByAppendingPathComponent:@"Contents/_MASReceipt/receipt"].UTF8String, F_OK) == 0) {
        if (!SafeLabel(bid)) return @{ @"kind": @"", @"text": @"" };
        NSString *cc = [[NSLocale currentLocale] objectForKey:NSLocaleCountryCode];
        NSString *url = [NSString stringWithFormat:@"https://itunes.apple.com/lookup?bundleId=%@&country=%@", bid, SafeLabel(S(cc)) ? cc : @"us"];
        return @{ @"kind": @"mas", @"text": Fetch([NSURL URLWithString:url]) };
    }
    NSURL *u = feed.length ? [NSURL URLWithString:feed] : nil;
    return @{ @"kind": @"sparkle", @"text": u ? Fetch(u) : @"" };
}

// ---------- протирка экрана ----------
@interface WipeWindow : NSWindow
@end
static NSMutableArray *gWipe;
static id gMonitor;
static NSTimer *gTimer;
static NSTextField *gLabel;
static int gLeft;
static NSApplicationPresentationOptions gOld;
static void WipeEnd(void) {
    if (!gWipe) return;
    [gTimer invalidate]; gTimer = nil;
    if (gMonitor) [NSEvent removeMonitor:gMonitor];
    gMonitor = nil;
    NSApp.presentationOptions = gOld;
    for (NSWindow *w in gWipe) [w orderOut:nil];
    gWipe = nil; gLabel = nil;
    [NSCursor unhide];
}
@implementation WipeWindow
- (BOOL)canBecomeKeyWindow { return YES; }
@end
static void WipeStart(void) {
    if (gWipe) return;
    gWipe = [NSMutableArray array];
    gLeft = 60;
    gOld = NSApp.presentationOptions;
    for (NSScreen *s in [NSScreen screens]) {
        WipeWindow *w = [[WipeWindow alloc] initWithContentRect:s.frame styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        w.releasedWhenClosed = NO;
        w.backgroundColor = [NSColor blackColor];
        w.level = NSScreenSaverWindowLevel;
        if (!gLabel) {
            gLabel = [NSTextField labelWithString:@""];
            gLabel.textColor = [NSColor colorWithWhite:0.45 alpha:1];
            gLabel.font = [NSFont systemFontOfSize:15];
            gLabel.alignment = NSTextAlignmentCenter;
            gLabel.frame = NSMakeRect(0, 40, s.frame.size.width, 24);
            [w.contentView addSubview:gLabel];
        }
        [w setFrame:s.frame display:YES];
        [w makeKeyAndOrderFront:nil];
        [gWipe addObject:w];
    }
    NSApp.presentationOptions = NSApplicationPresentationHideDock | NSApplicationPresentationHideMenuBar | NSApplicationPresentationDisableProcessSwitching;
    [NSCursor hide];
    __block NSTimeInterval esc = 0;
    gMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown | NSEventMaskKeyUp | NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown | NSEventMaskScrollWheel
        handler:^NSEvent *(NSEvent *e) {
            if (e.type == NSEventTypeKeyDown && e.keyCode == 53) {   // Esc держат две секунды
                if (!e.isARepeat || esc == 0) esc = e.timestamp;
                else if (e.timestamp - esc > 2) WipeEnd();
            } else if (e.type == NSEventTypeKeyDown || e.type == NSEventTypeKeyUp) esc = 0;
            return nil;
        }];
    void (^tick)(NSTimer *) = ^(NSTimer *t) {
        if (gLeft <= 0) { WipeEnd(); return; }
        gLabel.stringValue = [NSString stringWithFormat:@"Можно протирать экран и клавиатуру. Осталось %d с. Выйти раньше: держите Esc.", gLeft--];
    };
    tick(nil);
    gTimer = [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:tick];
}

// ---------- уведомления ----------
static void Notify(NSString *key, NSString *title, NSString *text) {
    NSUserDefaults *d = [NSUserDefaults standardUserDefaults];
    NSString *k = [@"alert-" stringByAppendingString:key];
    double now = [[NSDate date] timeIntervalSince1970];
    if (now - [d doubleForKey:k] < 86400) return;                    // об одном и том же не чаще раза в сутки
    [d setDouble:now forKey:k];
    UNMutableNotificationContent *c = [[UNMutableNotificationContent alloc] init];
    c.title = title; c.body = text;
    [[UNUserNotificationCenter currentNotificationCenter] addNotificationRequest:[UNNotificationRequest requestWithIdentifier:key content:c trigger:nil] withCompletionHandler:nil];
}
static void AlertsCheck(void) {
    if (![[NSUserDefaults standardUserDefaults] boolForKey:@"alerts"]) return;
    NSDictionary *v = [[NSURL fileURLWithPath:NSHomeDirectory()] resourceValuesForKeys:@[ NSURLVolumeTotalCapacityKey, NSURLVolumeAvailableCapacityForImportantUsageKey ] error:nil];
    double total = [v[NSURLVolumeTotalCapacityKey] doubleValue], left = [v[NSURLVolumeAvailableCapacityForImportantUsageKey] doubleValue];
    if (total > 0 && left / total < 0.1) Notify(@"disk", @"На диске мало места", [NSString stringWithFormat:@"Свободно %.0f ГБ. Откройте ER Cleaner и проверьте Mac.", left / 1e9]);
    NSDictionary *s = StatsNow();
    if ([s[@"mem"][@"level"] intValue] >= 4) Notify(@"mem", @"Памяти не хватает", [NSString stringWithFormat:@"Больше всех занимает %@.", s[@"heavy"][@"name"]]);
    if ([s[@"thermal"] intValue] >= 2) Notify(@"heat", @"Mac сильно греется", @"Посмотрите, какая программа загружает процессор.");
    for (NSDictionary *x in StatsDevices()) {
        int l = [x[@"level"] intValue];
        if (l >= 0 && l <= 15) Notify([@"dev-" stringByAppendingString:x[@"name"]], [NSString stringWithFormat:@"%@: осталось %d %%", x[@"name"], l], @"Пора зарядить.");
    }
}
void AlertsStart(void) {
    [NSTimer scheduledTimerWithTimeInterval:600 repeats:YES block:^(NSTimer *t) {
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{ AlertsCheck(); });
    }];
}
static NSDictionary *Alerts(id on) {
    NSUserDefaults *d = [NSUserDefaults standardUserDefaults];
    if ([on isKindOfClass:[NSNumber class]]) {
        __block BOOL ok = [on boolValue];
        if (ok) {
            dispatch_semaphore_t done = dispatch_semaphore_create(0);
            [[UNUserNotificationCenter currentNotificationCenter] requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound
                completionHandler:^(BOOL granted, NSError *e) { ok = granted; dispatch_semaphore_signal(done); }];
            dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 120LL * NSEC_PER_SEC));
        }
        [d setBool:ok forKey:@"alerts"];
    }
    return @{ @"on": @([d boolForKey:@"alerts"]) };
}
static NSDictionary *Journal(double add) {
    NSUserDefaults *d = [NSUserDefaults standardUserDefaults];
    @synchronized (d) {
        if (add > 0) {
            [d setDouble:[d doubleForKey:@"freed"] + add forKey:@"freed"];
            [d setInteger:[d integerForKey:@"cleanings"] + 1 forKey:@"cleanings"];
        }
        return @{ @"freed": @([d doubleForKey:@"freed"]), @"count": @([d integerForKey:@"cleanings"]) };
    }
}

// ---------- выбор операции ----------
id Tool(NSString *op, NSDictionary *a, NSString *home) {
    NSString *path = S(a[@"path"]);
    if ([op isEqualToString:@"files"]) {
        NSMutableArray *out = [NSMutableArray array];
        for (NSString *r in A(a[@"roots"])) core_walk(r.UTF8String, (long long)N(a[@"min"]), OnFile, (__bridge void *)out);
        return out;
    }
    if ([op isEqualToString:@"dups"]) return Dups(A(a[@"roots"]), (long long)N(a[@"min"]));
    if ([op isEqualToString:@"images"]) return Images(A(a[@"roots"]));
    if ([op isEqualToString:@"preview"]) return Preview(path);
    if ([op isEqualToString:@"sources"]) {
        NSMutableArray *out = [NSMutableArray array];
        for (NSString *p in A(a[@"paths"])) [out addObject:Source(p)];
        return out;
    }
    if ([op isEqualToString:@"evict"]) {
        NSMutableArray *out = [NSMutableArray array];
        for (NSString *p in A(a[@"paths"])) [out addObject:@([[NSFileManager defaultManager] evictUbiquitousItemAtURL:[NSURL fileURLWithPath:p] error:nil])];
        return out;
    }
    if ([op isEqualToString:@"agents"]) return Agents(home);
    if ([op isEqualToString:@"agent"]) return AgentSet(S(a[@"scope"]), S(a[@"label"]), path, N(a[@"on"]) != 0, home);
    if ([op isEqualToString:@"loginitems"]) return LoginItems();
    if ([op isEqualToString:@"loginremove"]) {
        int code = 0;
        Shell(@"/usr/bin/osascript", @[ @"-l", @"JavaScript", @"-e", @"function run(a){Application('System Events').loginItems.byName(a[0]).delete()}", S(a[@"name"]) ], &code);
        return @(code == 0);
    }
    if ([op isEqualToString:@"security"]) return Security();
    if ([op isEqualToString:@"sign"]) return Shell(@"/usr/bin/codesign", @[ @"-dv", @"--verbose=2", path ], NULL);
    if ([op isEqualToString:@"perms"]) return Permissions(home);
    if ([op isEqualToString:@"permreset"]) {
        NSString *svc = S(a[@"service"]), *bid = S(a[@"id"]);
        if ([svc hasPrefix:@"kTCCService"]) svc = [svc substringFromIndex:11];
        int code = -1;
        if (SafeLabel(svc) && SafeLabel(bid)) Shell(@"/usr/bin/tccutil", @[ @"reset", svc, bid ], &code);
        return @(code == 0);
    }
    if ([op isEqualToString:@"known"]) {
        NSMutableArray *out = [NSMutableArray array];
        for (NSString *i in A(a[@"ids"])) if ([[NSWorkspace sharedWorkspace] URLForApplicationWithBundleIdentifier:i]) [out addObject:i];
        return out;
    }
    if ([op isEqualToString:@"task"]) return Task(S(a[@"id"]), home);
    if ([op isEqualToString:@"procs"]) return Processes();
    if ([op isEqualToString:@"feed"]) return Feed(path);
    if ([op isEqualToString:@"view"]) {                 // последний вид экрана «Домашняя папка»
        NSUserDefaults *d = [NSUserDefaults standardUserDefaults];
        NSString *v = S(a[@"set"]);
        if ([@[ @"groups", @"ring", @"bubbles" ] containsObject:v]) [d setObject:v forKey:@"homeView"];
        NSString *now = S([d objectForKey:@"homeView"]);
        return now.length ? now : @"groups";
    }
    if ([op isEqualToString:@"alerts"]) return Alerts(a[@"on"]);
    if ([op isEqualToString:@"journal"]) return Journal(N(a[@"add"]));
    if ([op isEqualToString:@"speed"]) {
        NSData *d = access("/usr/bin/networkQuality", X_OK) == 0 ? Output(@"/usr/bin/networkQuality", @[ @"-c" ]) : nil;
        id j = d.length ? [NSJSONSerialization JSONObjectWithData:d options:0 error:nil] : nil;
        if (![j isKindOfClass:[NSDictionary class]]) return @{ @"ok": @NO };
        return @{ @"ok": @YES, @"down": @(N(j[@"dl_throughput"])), @"up": @(N(j[@"ul_throughput"])) };
    }
    if ([op isEqualToString:@"wipe"]) { dispatch_async(dispatch_get_main_queue(), ^{ WipeStart(); }); return @YES; }
    if ([op isEqualToString:@"goto"]) {
        // Только известные адреса, а не произвольные ссылки со страницы.
        NSDictionary *urls = @{ @"store": @"macappstore://showUpdatesPage", @"update": @"x-apple.systempreferences:com.apple.preferences.softwareupdate",
            @"privacy": @"x-apple.systempreferences:com.apple.preference.security?Privacy", @"filevault": @"x-apple.systempreferences:com.apple.preference.security?FileVault",
            @"firewall": @"x-apple.systempreferences:com.apple.preference.security?Firewall", @"login": @"x-apple.systempreferences:com.apple.LoginItems-Settings.extension" };
        NSString *u = urls[S(a[@"to"])];
        if (u) dispatch_async(dispatch_get_main_queue(), ^{ [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:u]]; });
        return @(u != nil);
    }
    if ([op isEqualToString:@"launch"]) {
        if (![path.pathExtension.lowercaseString isEqualToString:@"app"]) return @NO;
        dispatch_async(dispatch_get_main_queue(), ^{ [[NSWorkspace sharedWorkspace] openURL:[NSURL fileURLWithPath:path]]; });
        return @YES;
    }
    return nil;
}
