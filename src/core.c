#define _GNU_SOURCE
#include "core.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>

#define P 4096
static char g_home[P], g_tmp[P], g_root[P], g_self[P];

void core_init(const char *home, const char *tmp, const char *sysroot, const char *self_app) {
    snprintf(g_home, P, "%s", home ? home : "");
    snprintf(g_tmp, P, "%s", tmp ? tmp : "");
    snprintf(g_root, P, "%s", sysroot ? sysroot : "");
    snprintf(g_self, P, "%s", self_app ? self_app : "");
    struct rlimit rl;
    if (getrlimit(RLIMIT_NOFILE, &rl) == 0 && rl.rlim_cur < 4096) {
        rl.rlim_cur = (rl.rlim_max < 4096) ? rl.rlim_max : 4096;
        setrlimit(RLIMIT_NOFILE, &rl);
    }
}

static int type_of(mode_t m) {
    if (S_ISREG(m)) return CORE_FILE;
    if (S_ISDIR(m)) return CORE_DIR;
    if (S_ISLNK(m)) return CORE_LINK;
    return CORE_OTHER;
}
static int is_dot(const char *n) { return !strcmp(n, ".") || !strcmp(n, ".."); }

int core_list(const char *dir, core_list_cb cb, void *ctx) {
    DIR *d = opendir(dir);
    if (!d) return errno ? errno : EIO;
    struct dirent *e;
    while ((e = readdir(d))) {
        struct stat st;
        if (is_dot(e->d_name)) continue;
        if (fstatat(dirfd(d), e->d_name, &st, AT_SYMLINK_NOFOLLOW)) continue;
        cb(ctx, e->d_name, type_of(st.st_mode), (long long)st.st_uid, (long long)st.st_mtime);
    }
    closedir(d);
    return 0;
}

// ---------- размер ----------
static void measure_at(int at, const char *name, dev_t dev, int top, CoreInfo *o) {
    struct stat st;
    if (fstatat(at, name, &st, AT_SYMLINK_NOFOLLOW)) { o->errors++; return; }
    if (!top && st.st_dev != dev) return;               // чужой диск не трогаем
    o->bytes += (long long)st.st_blocks * 512;
    if (S_ISREG(st.st_mode)) o->logical += (long long)st.st_size;
    if (st.st_mtime > o->newest) o->newest = st.st_mtime;
    if (S_ISSOCK(st.st_mode)) o->sockets++;
    if (!S_ISDIR(st.st_mode)) return;
    int fd = openat(at, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    DIR *d = fd < 0 ? NULL : fdopendir(fd);
    if (!d) { if (fd >= 0) close(fd); o->errors++; return; }
    struct dirent *e;
    while ((e = readdir(d))) if (!is_dot(e->d_name)) measure_at(dirfd(d), e->d_name, st.st_dev, 0, o);
    closedir(d);
}
int core_measure(const char *path, CoreInfo *o) {
    memset(o, 0, sizeof *o);
    measure_at(AT_FDCWD, path, 0, 1, o);
    return o->errors;
}

// ---------- проверка путей ----------
// Путь абсолютный, без "..", "." и пустых частей; родитель — настоящая папка, без ссылок по дороге.
static int clean_path(const char *p) {
    size_t n = p ? strlen(p) : 0;
    if (n < 2 || n >= P || p[0] != '/' || p[n - 1] == '/') return 0;
    if (!g_home[0] || !strcmp(g_home, "/")) return 0;
    if (strstr(p, "//") || strstr(p, "/../") || strstr(p, "/./")) return 0;
    const char *base = strrchr(p, '/') + 1;
    if (is_dot(base)) return 0;
    char parent[P], real[PATH_MAX > P ? PATH_MAX : P];
    snprintf(parent, P, "%.*s", (int)(base - 1 - p), p);
    if (!parent[0]) return 0;
    if (!realpath(parent, real)) return 0;
    return strcmp(parent, real) == 0;
}
// Возвращает остаток пути после base + "/" + sub, если путь лежит внутри.
static const char *under(const char *p, const char *base, const char *sub) {
    char pre[P * 2];
    if (!base[0] && !sub[0]) return NULL;
    int n = snprintf(pre, sizeof pre, "%s%s%s/", base, sub[0] ? "/" : "", sub);
    return strncmp(p, pre, (size_t)n) ? NULL : p + n;
}
static int depth(const char *rest) { int d = 1; for (; *rest; rest++) d += *rest == '/'; return d; }
static int apple(const char *n) { return !strncasecmp(n, "com.apple.", 10) || !strncasecmp(n, "group.com.apple.", 16) || !strcasecmp(n, "com.apple"); }

// История и cookies браузеров: только известные файлы внутри профиля.
static int one_of(const char *s, const char **l) { for (; *l; l++) if (!strcmp(s, *l)) return 1; return 0; }
static int browser_file(const char *p) {
    static const char *chromium[] = { "Google/Chrome", "BraveSoftware/Brave-Browser", "Microsoft Edge", "Yandex/YandexBrowser",
        "Arc/User Data", "Vivaldi", "com.operasoftware.Opera", NULL };
    static const char *files[] = { "History", "History-journal", "Visited Links", "Top Sites", "Top Sites-journal", "Cookies",
        "Cookies-journal", "Network/Cookies", "Network/Cookies-journal", NULL };
    static const char *fox[] = { "cookies.sqlite", "cookies.sqlite-wal", "cookies.sqlite-shm", "formhistory.sqlite", NULL };
    static const char *safari[] = { "History.db", "History.db-wal", "History.db-shm", NULL };
    char sub[256]; const char *r, *s;
    for (int i = 0; chromium[i]; i++) {
        snprintf(sub, sizeof sub, "Library/Application Support/%s", chromium[i]);
        if ((r = under(p, g_home, sub)) && (s = strchr(r, '/')) && (!strncmp(r, "Default/", 8) || !strncmp(r, "Profile ", 8)))
            return one_of(s + 1, files);
    }
    if ((r = under(p, g_home, "Library/Application Support/Firefox/Profiles")) && (s = strchr(r, '/'))) return one_of(s + 1, fox);
    if ((r = under(p, g_home, "Library/Safari"))) return one_of(r, safari);
    return 0;
}

int core_can_remove(const char *p) {
    static const char *roots[] = {
        "Library/Caches", "Library/Logs", ".Trash",
        "Library/Application Support/Adobe/Common/Media Cache",
        "Library/Application Support/Adobe/Common/Media Cache Files",
        "Library/Application Support/Adobe/Common/Peak Files",
        "Library/Developer/Xcode/DerivedData", ".gradle/caches", ".npm/_cacache",
        "Library/Developer/Xcode/iOS DeviceSupport", "Library/Application Support/MobileSync/Backup",
        "Library/Containers/com.apple.mail/Data/Library/Mail Downloads",
        ".cache/huggingface/hub", ".ollama/models", ".lmstudio/models", NULL };
    static const char *web[] = { "Cache", "Code Cache", "GPUCache", "DawnCache",
        "DawnGraphiteCache", "DawnWebGPUCache", "CachedData", NULL };
    const char *r;
    if (!clean_path(p)) return 0;
    for (int i = 0; roots[i]; i++)
        if ((r = under(p, g_home, roots[i])) && depth(r) == 1)
            return (i < 2 && apple(r)) ? 0 : 1;
    if ((r = under(p, g_home, "Library/Containers")) && !apple(r)) {
        const char *s = strchr(r, '/');
        if (s && !strncmp(s, "/Data/Library/Caches/", 21) && depth(s + 21) == 1) return 1;
    }
    if ((r = under(p, g_home, "Library/Application Support")) && !apple(r) && depth(r) == 2) {
        const char *s = strchr(r, '/') + 1;
        for (int i = 0; web[i]; i++) if (!strcmp(s, web[i])) return 1;
    }
    if (browser_file(p)) return 1;
    // Корзина внешнего диска: /Volumes/Диск/.Trashes/501/файл
    char vol[P + 16], tail[64];
    snprintf(vol, sizeof vol, "%s/Volumes", g_root);
    int tn = snprintf(tail, sizeof tail, "/.Trashes/%u/", (unsigned)getuid());
    if ((r = under(p, vol, ""))) {
        const char *s = strchr(r, '/');
        return s && !strncmp(s, tail, (size_t)tn) && depth(s + tn) == 1;
    }
    char systmp[P + 16];
    snprintf(systmp, sizeof systmp, "%s/private/tmp", g_root);
    if (((g_tmp[0] && (r = under(p, g_tmp, ""))) || (r = under(p, systmp, ""))) && depth(r) == 1 && !apple(r))
        return 2;
    return 0;
}

// Внутри этих папок лежат данные самой macOS: контакты, звонки, iCloud, копии устройств.
static int system_data(const char *r) {
    static const char *dirs[] = { "AddressBook", "CallHistoryDB", "CloudDocs", "Dock", "Knowledge", "FileProvider", "SyncServices", "MobileSync", "Apple", NULL };
    for (int i = 0; dirs[i]; i++) { size_t k = strlen(dirs[i]); if (!strncasecmp(r, dirs[i], k) && (!r[k] || r[k] == '/')) return 1; }
    return 0;
}

int core_can_trash(const char *p) {
    static const char *user[] = { "Application Support", "Caches", "Preferences", "Preferences/ByHost", "Containers",
        "Group Containers", "Saved Application State", "HTTPStorages", "WebKit", "Logs", "LaunchAgents",
        "Application Scripts", "Cookies", NULL };
    static const char *sys[] = { "Application Support", "Caches", "Preferences", "Logs", "LaunchAgents",
        "LaunchDaemons", "PrivilegedHelperTools", NULL };
    static const char *vital[] = { "ByHost", "Apple", "Adobe", "Google", "Microsoft", "AddressBook", "CallHistoryDB", "CloudDocs", "MobileSync",
        "Dock", "Knowledge", "FileProvider", "SyncServices", "DiagnosticReports", NULL };
    const char *r;
    char sub[256], base[P + 16];
    if (!clean_path(p)) return 0;
    if (g_self[0] && !strcmp(p, g_self)) return 0;
    snprintf(base, sizeof base, "%s/Applications", g_root);
    if ((r = under(p, base, "")) || (r = under(p, g_home, "Applications"))) {
        size_t n = strlen(r);
        return depth(r) <= 2 && n > 4 && !strcasecmp(r + n - 4, ".app") && !strcasestr(r, ".app/");
    }
    for (int s = 0; s < 2; s++) {
        const char **list = s ? sys : user;
        snprintf(base, sizeof base, "%s", s ? g_root : g_home);
        for (int i = 0; list[i]; i++) {
            snprintf(sub, sizeof sub, "Library/%s", list[i]);
            if (!(r = under(p, base, sub))) continue;
            if (apple(r) || system_data(r)) return 0;
            if (depth(r) == 1) {
                for (int v = 0; vital[v]; v++) if (!strcasecmp(r, vital[v])) return 0;
                return 1;
            }
            // Папка внутри папки издателя: Application Support/Google/Chrome
            if (depth(r) == 2 && i < 2) return 1;
        }
    }
    return 0;
}

// ---------- удаление ----------
static void remove_at(int at, const char *name, dev_t dev, int top, long long *freed, int *err) {
    struct stat st;
    if (fstatat(at, name, &st, AT_SYMLINK_NOFOLLOW)) { if (errno != ENOENT) (*err)++; return; }
    if (!top && st.st_dev != dev) { (*err)++; return; }
    long long sz = (long long)st.st_blocks * 512;
    if (S_ISDIR(st.st_mode)) {
        int fd = openat(at, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        if (fd < 0) { (*err)++; return; }
        if ((st.st_mode & 0700) != 0700) fchmod(fd, st.st_mode | 0700);
        // Сначала список, потом удаление: менять папку во время чтения ненадёжно.
        char **names = NULL; size_t n = 0, cap = 0;
        DIR *d = fdopendir(fd);
        if (!d) { close(fd); (*err)++; return; }
        struct dirent *e;
        while ((e = readdir(d))) {
            if (is_dot(e->d_name)) continue;
            if (n == cap) {
                size_t c = cap ? cap * 2 : 64;
                char **t = realloc(names, c * sizeof *t);
                if (!t) { (*err)++; break; }
                names = t; cap = c;
            }
            if ((names[n] = strdup(e->d_name))) n++;
        }
        for (size_t i = 0; i < n; i++) { remove_at(dirfd(d), names[i], st.st_dev, 0, freed, err); free(names[i]); }
        free(names);
        closedir(d);
        if (unlinkat(at, name, AT_REMOVEDIR)) { if (errno != ENOENT) (*err)++; } else *freed += sz;
        return;
    }
    if (unlinkat(at, name, 0)) { if (errno != ENOENT) (*err)++; } else if (st.st_nlink <= 1) *freed += sz;
}

int core_remove(const char *path, long long *freed) {
    int kind = core_can_remove(path), err = 0;
    *freed = 0;
    if (!kind) return CORE_REFUSED;
    if (kind == 2) {                                    // перепроверяем прямо перед удалением
        struct stat st; CoreInfo in;
        if (lstat(path, &st)) return errno == ENOENT ? CORE_OK : CORE_PARTIAL;
        core_measure(path, &in);
        if (st.st_uid != getuid() || in.sockets || in.errors || time(NULL) - in.newest < CORE_TEMP_AGE) return CORE_BUSY;
    }
    remove_at(AT_FDCWD, path, 0, 1, freed, &err);
    return err ? CORE_PARTIAL : CORE_OK;
}

// ---------- личные файлы ----------
int core_is_package(const char *n) {
    static const char *ext[] = { ".app", ".photoslibrary", ".photolibrary", ".fcpbundle", ".imovielibrary", ".tvlibrary", ".musiclibrary",
        ".aplibrary", ".logicx", ".band", ".bundle", ".framework", ".plugin", ".xcodeproj", ".rtfd", ".pages", ".key", ".numbers", ".lrdata", ".lrlibrary", NULL };
    size_t l = strlen(n);
    for (int i = 0; ext[i]; i++) { size_t e = strlen(ext[i]); if (l > e && !strcasecmp(n + l - e, ext[i])) return 1; }
    return 0;
}

int core_can_trash_file(const char *p) {
    char vol[P + 16], part[1024];
    const char *r, *c;
    int local = 0;
    if (!clean_path(p)) return 0;
    snprintf(vol, sizeof vol, "%s/Volumes", g_root);
    if ((r = under(p, g_home, "Library/Mobile Documents/com~apple~CloudDocs"))) ;
    else if ((r = under(p, g_home, "Library/CloudStorage")) || (r = under(p, vol, ""))) { if (depth(r) < 2) return 0; }
    else if ((r = under(p, g_home, ""))) { local = 1; if (!strncasecmp(r, "Library/", 8) || !strcasecmp(r, "Library")) return 0; }
    else return 0;
    for (c = r; ; ) {                                   // ни скрытых папок, ни внутренностей пакетов
        const char *e = strchr(c, '/');
        size_t n = e ? (size_t)(e - c) : strlen(c);
        if (!n || n >= sizeof part || c[0] == '.') return 0;
        memcpy(part, c, n); part[n] = 0;
        if (!e) break;
        if (core_is_package(part)) return 0;
        c = e + 1;
    }
    if (g_self[0] && (!strcmp(p, g_self) || (under(g_self, p, "")))) return 0;
    if (local && depth(r) == 1) {                       // «Документы» и другие папки верхнего уровня не трогаем
        struct stat st;
        return !lstat(p, &st) && S_ISREG(st.st_mode);
    }
    return 1;
}

int core_can_trash_map(const char *p) {
    static const char *never[] = { ".Trash", ".ssh", ".gnupg", NULL };          // ключи и сама Корзина
    static const char *shared[] = { ".config", ".local", NULL };                // общие папки: только содержимое
    static const char *libs[] = { "Application Support", "Caches", "Logs", "Containers", "Group Containers", NULL };
    char first[1024], sub[64];
    const char *r, *c, *e;
    if (!clean_path(p)) return 0;
    if (g_self[0] && (!strcmp(p, g_self) || under(g_self, p, ""))) return 0;
    if (core_can_trash_file(p) || core_can_trash(p)) return 1;
    if (!(r = under(p, g_home, ""))) return 0;
    e = strchr(r, '/');
    size_t n = e ? (size_t)(e - r) : strlen(r);
    if (n >= sizeof first) return 0;
    memcpy(first, r, n); first[n] = 0;
    if (one_of(first, never)) return 0;
    if (!strcasecmp(first, "Library")) {
        if ((under(p, g_home, "Library/Caches") || under(p, g_home, "Library/Logs")) && core_can_remove(p) == 1) return 1;
        if ((c = under(p, g_home, "Library/Developer"))) return depth(c) >= 2;
        if ((c = under(p, g_home, "Library/Application Support/MobileSync/Backup"))) return depth(c) == 1;
        for (int i = 0; libs[i]; i++) {
            snprintf(sub, sizeof sub, "Library/%s", libs[i]);
            if (!(c = under(p, g_home, sub))) continue;
            if (depth(c) < 2 || apple(c) || system_data(c) || strcasestr(c, ".com.apple.")) return 0;
            return 1;
        }
        return 0;
    }
    if (!e) {                                           // ~/.ollama можно, ~/.zshrc и ~/Documents нельзя
        struct stat st;
        return first[0] == '.' && !one_of(first, shared) && !lstat(p, &st) && S_ISDIR(st.st_mode);
    }
    for (c = r; (e = strchr(c, '/')); c = e + 1) {      // внутренности пакетов не трогаем
        n = (size_t)(e - c);
        if (n >= sizeof first) return 0;
        memcpy(first, c, n); first[n] = 0;
        if (core_is_package(first)) return 0;
    }
    return 1;
}

// Файл, содержимое которого лежит только в облаке: чтение заставило бы его скачаться.
static int cloud_only(const struct stat *st) {
#ifdef __APPLE__
    if (st->st_flags & 0x40000000u) return 1;           // SF_DATALESS
#endif
    return st->st_size > 0 && st->st_blocks == 0;
}

typedef void (*walk_cb)(void *ctx, const char *path, const struct stat *st);
static void walk(char *path, size_t len, dev_t dev, int top, walk_cb cb, void *ctx) {
    DIR *d = opendir(path);
    if (!d) return;
    struct dirent *e;
    while ((e = readdir(d))) {
        struct stat st;
        size_t n = strlen(e->d_name);
        if (e->d_name[0] == '.' || len + n + 2 >= P) continue;
        if (fstatat(dirfd(d), e->d_name, &st, AT_SYMLINK_NOFOLLOW) || st.st_dev != dev) continue;
        path[len] = '/'; memcpy(path + len + 1, e->d_name, n + 1);
        if (S_ISREG(st.st_mode)) cb(ctx, path, &st);
        else if (S_ISDIR(st.st_mode) && !core_is_package(e->d_name) && strcmp(e->d_name, "node_modules")
                 && !(top && !strcasecmp(e->d_name, "Library")))
            walk(path, len + n + 1, dev, 0, cb, ctx);
        path[len] = 0;
    }
    closedir(d);
}
static void walk_root(const char *root, walk_cb cb, void *ctx) {
    char path[P]; struct stat st;
    if (strlen(root) >= P || lstat(root, &st) || !S_ISDIR(st.st_mode)) return;
    snprintf(path, P, "%s", root);
    walk(path, strlen(path), st.st_dev, !strcmp(root, g_home), cb, ctx);
}

struct wctx { long long min; core_file_cb cb; void *ctx; };
static void on_file(void *c, const char *path, const struct stat *st) {
    struct wctx *w = c;
    if (st->st_size < w->min || cloud_only(st)) return;
    long long used = st->st_atime > st->st_mtime ? st->st_atime : st->st_mtime;
    w->cb(w->ctx, path, (long long)st->st_size, used, (long long)st->st_mtime);
}
void core_walk(const char *root, long long min, core_file_cb cb, void *ctx) {
    struct wctx w = { min, cb, ctx };
    walk_root(root, on_file, &w);
}

struct dfile { char *path; long long size, mtime; dev_t dev; ino_t ino; unsigned long long hash; int group; };
struct dlist { struct dfile *v; size_t n, cap; long long min; };
static void dup_add(void *c, const char *path, const struct stat *st) {
    struct dlist *l = c;
    if (st->st_size < l->min || cloud_only(st)) return;
    if (l->n == l->cap) {
        size_t k = l->cap ? l->cap * 2 : 1024;
        struct dfile *t = realloc(l->v, k * sizeof *t);
        if (!t) return;
        l->v = t; l->cap = k;
    }
    struct dfile f = { strdup(path), (long long)st->st_size, (long long)st->st_mtime, st->st_dev, st->st_ino, 0, 0 };
    if (f.path) l->v[l->n++] = f;
}
static int by_size(const void *a, const void *b) {
    const struct dfile *x = a, *y = b;
    if (x->size != y->size) return x->size < y->size ? 1 : -1;
    if (x->hash != y->hash) return x->hash < y->hash ? -1 : 1;
    if (x->mtime != y->mtime) return x->mtime < y->mtime ? -1 : 1;
    return strcmp(x->path, y->path);
}
// Быстрый отпечаток начала и конца файла; окончательно решает побайтовое сравнение.
static unsigned long long edge_hash(const struct dfile *f) {
    static const int B = 16384;
    unsigned long long h = 1469598103934665603ULL;
    char buf[16384];
    int fd = open(f->path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return 0;
    for (int k = 0; k < 2; k++) {
        ssize_t n = pread(fd, buf, (size_t)B, k ? (off_t)(f->size > B ? f->size - B : 0) : 0);
        for (ssize_t i = 0; i < n; i++) h = (h ^ (unsigned char)buf[i]) * 1099511628211ULL;
    }
    close(fd);
    return h ? h : 1;
}
static int same(const char *a, const char *b) {
    enum { B = 1 << 18 };
    int x = open(a, O_RDONLY | O_NOFOLLOW | O_CLOEXEC), y = open(b, O_RDONLY | O_NOFOLLOW | O_CLOEXEC), ok = 0;
    char *m = malloc(B), *k = malloc(B);
    if (x >= 0 && y >= 0 && m && k) for (off_t o = 0; ; ) {
        ssize_t n = pread(x, m, B, o), q = pread(y, k, B, o);
        if (n < 0 || n != q || memcmp(m, k, (size_t)n)) break;
        if (!n) { ok = 1; break; }
        o += n;
    }
    free(m); free(k);
    if (x >= 0) close(x);
    if (y >= 0) close(y);
    return ok;
}
void core_dups(const char **roots, int n, long long min, core_dup_cb cb, void *ctx) {
    struct dlist l = { NULL, 0, 0, min < 1 ? 1 : min };
    int group = 0;
    for (int i = 0; i < n; i++) walk_root(roots[i], dup_add, &l);
    if (l.n) qsort(l.v, l.n, sizeof *l.v, by_size);
    for (size_t a = 0, b; a < l.n; a = b) {
        for (b = a + 1; b < l.n && l.v[b].size == l.v[a].size; b++) ;
        if (b - a < 2) continue;
        for (size_t i = a; i < b; i++) l.v[i].hash = edge_hash(&l.v[i]);
        qsort(l.v + a, b - a, sizeof *l.v, by_size);
        for (size_t i = a; i < b; i++) {
            if (l.v[i].group || !l.v[i].hash) continue;
            int open_group = 0;
            for (size_t j = i + 1; j < b && l.v[j].hash == l.v[i].hash; j++) {
                if (l.v[j].group || (l.v[j].dev == l.v[i].dev && l.v[j].ino == l.v[i].ino)) continue;
                if (!same(l.v[i].path, l.v[j].path)) continue;
                if (!open_group) { open_group = l.v[i].group = ++group; cb(ctx, group, l.v[i].path, l.v[i].size, l.v[i].mtime); }
                l.v[j].group = group;
                cb(ctx, group, l.v[j].path, l.v[j].size, l.v[j].mtime);
            }
        }
    }
    for (size_t i = 0; i < l.n; i++) free(l.v[i].path);
    free(l.v);
}
