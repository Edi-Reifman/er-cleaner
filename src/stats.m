// Показатели для виджета. Только открытые API macOS.
#import <Foundation/Foundation.h>
#import <IOKit/ps/IOPowerSources.h>
#import <IOKit/ps/IOPSKeys.h>
#include <ifaddrs.h>
#include <mach/mach.h>
#include <net/if.h>
#include <net/if_dl.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/sysctl.h>
#include <time.h>
#include "stats.h"

static double Now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec + t.tv_nsec / 1e9;
}

NSData *Output(NSString *tool, NSArray *args) {
    NSTask *t = [[NSTask alloc] init];
    NSPipe *p = [NSPipe pipe];
    t.executableURL = [NSURL fileURLWithPath:tool];
    t.arguments = args;
    t.standardOutput = p;
    t.standardError = [NSFileHandle fileHandleWithNullDevice];
    if (![t launchAndReturnError:nil]) return nil;
    NSData *d = [p.fileHandleForReading readDataToEndOfFile];
    [t waitUntilExit];
    return d;
}

static double CpuLoad(void) {
    static unsigned int prev[CPU_STATE_MAX];
    host_cpu_load_info_data_t c;
    mach_msg_type_number_t n = HOST_CPU_LOAD_INFO_COUNT;
    if (host_statistics(mach_host_self(), HOST_CPU_LOAD_INFO, (host_info_t)&c, &n) != KERN_SUCCESS) return -1;
    double all = 0, idle = 0;
    for (int i = 0; i < CPU_STATE_MAX; i++) {
        double d = (double)(unsigned int)(c.cpu_ticks[i] - prev[i]);
        all += d;
        if (i == CPU_STATE_IDLE) idle = d;
        prev[i] = c.cpu_ticks[i];
    }
    return all > 0 ? 100.0 * (all - idle) / all : 0;
}

static NSDictionary *Memory(void) {
    vm_statistics64_data_t v;
    mach_msg_type_number_t n = HOST_VM_INFO64_COUNT;
    unsigned long long total = [NSProcessInfo processInfo].physicalMemory, used = 0;
    if (host_statistics64(mach_host_self(), HOST_VM_INFO64, (host_info64_t)&v, &n) == KERN_SUCCESS) {
        // Как «Используется» в Мониторинге системы: программы + ядро + сжатая память
        unsigned long long pages = (unsigned long long)v.internal_page_count + v.wire_count + v.compressor_page_count;
        pages = pages > v.purgeable_count ? pages - v.purgeable_count : 0;
        used = pages * (unsigned long long)vm_kernel_page_size;
    }
    int level = 1;
    size_t sz = sizeof level;
    sysctlbyname("kern.memorystatus_vm_pressure_level", &level, &sz, NULL, 0);
    return @{ @"total": @(total), @"used": @(used), @"level": @(level) };
}

// Самая «тяжёлая» программа: память всех её процессов вместе.
static NSDictionary *Heaviest(void) {
    NSData *d = Output(@"/bin/ps", @[ @"-axo", @"rss=,comm=" ]);
    NSString *s = d ? [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding] : nil;
    NSMutableDictionary *sum = [NSMutableDictionary dictionary];
    for (NSString *line in [s componentsSeparatedByString:@"\n"]) {
        NSString *l = [line stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
        NSRange sp = [l rangeOfString:@" "], app = [l rangeOfString:@".app/"];
        if (sp.location == NSNotFound || app.location == NSNotFound || app.location < sp.location) continue;
        NSString *name = [l substringWithRange:NSMakeRange(sp.location, app.location - sp.location)].lastPathComponent;
        long long kb = [[l substringToIndex:sp.location] longLongValue];
        sum[name] = @([sum[name] longLongValue] + kb * 1024);
    }
    NSString *best = @"";
    for (NSString *k in sum) if (!best.length || [sum[k] longLongValue] > [sum[best] longLongValue]) best = k;
    return @{ @"name": best, @"bytes": best.length ? sum[best] : @0 };
}

// Состояние батареи: циклы и остаток ёмкости.
static NSDictionary *BatteryHealth(void) {
    static NSDictionary *cache;
    if (cache) return cache;
    NSData *d = Output(@"/usr/sbin/ioreg", @[ @"-rn", @"AppleSmartBattery", @"-a" ]);
    id root = d.length ? [NSPropertyListSerialization propertyListWithData:d options:0 format:NULL error:nil] : nil;
    id b = [root isKindOfClass:[NSArray class]] && [(NSArray *)root count] ? root[0] : nil;
    if (![b isKindOfClass:[NSDictionary class]]) return cache = @{};
    double design = [b[@"DesignCapacity"] doubleValue], now = [b[@"AppleRawMaxCapacity"] doubleValue];
    if (now <= 0) now = [b[@"NominalChargeCapacity"] doubleValue];
    return cache = @{ @"cycles": @([b[@"CycleCount"] intValue]), @"health": @(design > 0 && now > 0 ? MIN(100.0, 100.0 * now / design) : 0) };
}

static NSDictionary *Battery(void) {
    NSMutableDictionary *out = [NSMutableDictionary dictionary];
    CFTypeRef info = IOPSCopyPowerSourcesInfo();
    if (!info) return out;
    CFArrayRef list = IOPSCopyPowerSourcesList(info);
    for (CFIndex i = 0; list && i < CFArrayGetCount(list); i++) {
        NSDictionary *d = (__bridge NSDictionary *)IOPSGetPowerSourceDescription(info, CFArrayGetValueAtIndex(list, i));
        if (![d[@"Type"] isEqual:@"InternalBattery"]) continue;
        double max = [d[@"Max Capacity"] doubleValue];
        out[@"percent"] = @(max > 0 ? 100.0 * [d[@"Current Capacity"] doubleValue] / max : 0);
        out[@"charging"] = @([d[@"Is Charging"] boolValue]);
        out[@"plugged"] = @([d[@"Power Source State"] isEqual:@"AC Power"]);
        out[@"minutes"] = d[@"Time to Empty"] ? d[@"Time to Empty"] : @-1;
    }
    if (list) CFRelease(list);
    CFRelease(info);
    return out;
}

static NSDictionary *Network(void) {
    static NSMutableDictionary *prev;
    static double at;
    if (!prev) prev = [NSMutableDictionary dictionary];
    double now = Now(), dt = now - at, down = 0, up = 0;
    struct ifaddrs *all = NULL;
    if (getifaddrs(&all)) return @{ @"down": @0, @"up": @0 };
    for (struct ifaddrs *i = all; i; i = i->ifa_next) {
        // en* — Wi-Fi и Ethernet. VPN идёт поверх них, поэтому отдельно не считается.
        if (!i->ifa_addr || i->ifa_addr->sa_family != AF_LINK || !i->ifa_data || strncmp(i->ifa_name, "en", 2)) continue;
        struct if_data *d = (struct if_data *)i->ifa_data;
        NSString *k = [NSString stringWithUTF8String:i->ifa_name];
        unsigned int in = (unsigned int)d->ifi_ibytes, ou = (unsigned int)d->ifi_obytes;
        NSArray *p = prev[k];
        if (p) {
            down += (double)(unsigned int)(in - [p[0] unsignedIntValue]);
            up += (double)(unsigned int)(ou - [p[1] unsignedIntValue]);
        }
        prev[k] = @[ @(in), @(ou) ];
    }
    freeifaddrs(all);
    BOOL fresh = at > 0 && dt > 0.2 && dt < 15;
    at = now;
    return @{ @"down": @(fresh ? down / dt : 0), @"up": @(fresh ? up / dt : 0) };
}

static NSArray *Devices(void) {
    static NSArray *cache;
    static double at;
    if (cache && Now() - at < 60) return cache;
    NSMutableArray *out = [NSMutableArray array];
    NSData *d = Output(@"/usr/sbin/system_profiler", @[ @"SPBluetoothDataType", @"-json" ]);
    id root = d.length ? [NSJSONSerialization JSONObjectWithData:d options:0 error:nil] : nil;
    id blocks = [root isKindOfClass:[NSDictionary class]] ? root[@"SPBluetoothDataType"] : nil;
    if ([blocks isKindOfClass:[NSArray class]]) for (id b in blocks) {
        id con = [b isKindOfClass:[NSDictionary class]] ? b[@"device_connected"] : nil;
        if (![con isKindOfClass:[NSArray class]]) continue;
        for (id dev in con) {
            if (![dev isKindOfClass:[NSDictionary class]]) continue;
            for (NSString *name in dev) {
                NSDictionary *p = dev[name];
                if (![p isKindOfClass:[NSDictionary class]]) continue;
                int level = -1;                         // у наушников берём самый разряженный
                for (NSString *k in @[ @"device_batteryLevelMain", @"device_batteryLevelLeft", @"device_batteryLevelRight" ]) {
                    int v = p[k] ? [[p[k] description] intValue] : -1;
                    if (v >= 0 && (level < 0 || v < level)) level = v;
                }
                [out addObject:@{ @"name": name, @"level": @(level) }];
            }
        }
    }
    cache = out;
    at = Now();
    return cache;
}

NSDictionary *StatsNow(void) {
    static NSObject *lock;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ lock = [[NSObject alloc] init]; });
    @synchronized (lock) {
        return @{ @"cpu": @(CpuLoad()), @"mem": Memory(), @"heavy": Heaviest(), @"battery": Battery(), @"net": Network(), @"health": BatteryHealth(),
                  @"thermal": @((int)[NSProcessInfo processInfo].thermalState) };
    }
}
NSArray *StatsDevices(void) {
    static NSObject *lock;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ lock = [[NSObject alloc] init]; });
    @synchronized (lock) { return Devices(); }
}
