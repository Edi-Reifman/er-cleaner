// Проверка ядра: что можно удалить, а что нельзя. Работает во временной папке.
#include "../src/core.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include <utime.h>

static char box[2048], home[3000];
static int failed, total;
static void ok(int cond, const char *what, const char *path) { total++; if (!cond) { failed++; printf("ОШИБКА: %s: %s\n", what, path); } }
static const char *at(const char *rel) { static char b[8][4096]; static int n; char *p = b[n++ % 8]; snprintf(p, 4096, "%s/%s", home, rel); return p; }
static void put(const char *path, const char *text) {
    char d[4096]; snprintf(d, sizeof d, "%s", path);
    for (char *c = d + 1; *c; c++) if (*c == '/') { *c = 0; mkdir(d, 0755); *c = '/'; }
    FILE *f = fopen(path, "w"); if (f) { fputs(text, f); fclose(f); }
}
static int groups, copies;
static void on_dup(void *ctx, int g, const char *p, long long s, long long m) { (void)ctx; (void)p; (void)s; (void)m; if (g > groups) groups = g; copies++; }

int main(void) {
    char t[] = "/tmp/ercleaner-test-XXXXXX", tmp[3000];
    if (!mkdtemp(t) || !realpath(t, box)) return 2;
    snprintf(home, sizeof home, "%s/Users/me", box);
    snprintf(tmp, sizeof tmp, "%s/T", box);
    const char *files[] = { "Library/Caches/com.figma.Desktop/a", "Library/Caches/com.apple.Safari/a", "Library/Preferences/com.figma.Desktop.plist", "Library/Preferences/com.apple.finder.plist",
        "Library/Application Support/AddressBook/a/b", "Library/Application Support/Figma/x", "Library/Keychains/login.db", "Documents/1.txt", "Documents/2.txt", "Documents/3.txt", "Downloads/a.dmg",
        "Movies/P.fcpbundle/a.mov", ".ssh/id", ".zshrc", ".config/app/x", ".ollama/models/blobs/x", ".cache/x/y", ".Trash/old", NULL };
    for (int i = 0; files[i]; i++) put(at(files[i]), "один и тот же текст");
    put(at("Documents/3.txt"), "один и тот же текс!");
    char fresh[4096], old[4096]; snprintf(fresh, sizeof fresh, "%s/fresh", tmp); snprintf(old, sizeof old, "%s/old", tmp);
    put(fresh, "x"); put(old, "x");
    struct utimbuf u = { time(NULL) - 864000, time(NULL) - 864000 }; utime(old, &u);
    if (symlink(at("Documents"), at("Library/Caches/link"))) return 2;
    core_init(home, tmp, box, "");

    const char *no_remove[] = { "", "Library", "Library/Caches", "Library/Caches/com.apple.Safari", "Library/Caches/link/1.txt", "Library/Caches/../Preferences", "Documents", "Documents/1.txt", "Library/Application Support/Figma", ".ssh", NULL };
    for (int i = 0; no_remove[i]; i++) ok(!core_can_remove(at(no_remove[i])), "нельзя стирать", no_remove[i]);
    ok(core_can_remove(at("Library/Caches/com.figma.Desktop")), "кэш можно стирать", "com.figma.Desktop");
    ok(core_can_remove(at(".Trash/old")), "Корзину можно очистить", ".Trash/old");

    const char *no_trash[] = { "Documents", "Documents/1.txt", "Library/Preferences/com.apple.finder.plist", "Library/Application Support/AddressBook", "Library/Application Support/AddressBook/a", "Library/Preferences", NULL };
    for (int i = 0; no_trash[i]; i++) ok(!core_can_trash(at(no_trash[i])), "это не хвост программы", no_trash[i]);
    ok(core_can_trash(at("Library/Preferences/com.figma.Desktop.plist")), "хвост программы", "com.figma.Desktop.plist");

    const char *no_map[] = { "", "Documents", "Library", "Library/Keychains/login.db", "Library/Application Support/AddressBook/a", ".ssh", ".ssh/id", ".zshrc", ".config", ".Trash", "Movies/P.fcpbundle/a.mov", "Library/Caches/link/1.txt", NULL };
    for (int i = 0; no_map[i]; i++) ok(!core_can_trash_map(at(no_map[i])), "нельзя отметить", no_map[i]);
    const char *yes_map[] = { ".ollama", ".ollama/models/blobs", ".cache", ".config/app", "Documents/1.txt", "Movies/P.fcpbundle", "Library/Application Support/Figma", NULL };
    for (int i = 0; yes_map[i]; i++) ok(core_can_trash_map(at(yes_map[i])), "можно отметить", yes_map[i]);

    long long freed = 0;
    ok(core_remove(at("Documents/1.txt"), &freed) == CORE_REFUSED && !access(at("Documents/1.txt"), F_OK), "документ цел", "1.txt");
    ok(core_remove(at("Library/Caches/com.figma.Desktop"), &freed) == CORE_OK && access(at("Library/Caches/com.figma.Desktop"), F_OK), "кэш удалён", "figma");
    ok(core_remove(at("Library/Caches/link"), &freed) == CORE_OK && !access(at("Documents/2.txt"), F_OK), "удалена ссылка, а не папка за ней", "link");
    ok(core_remove(fresh, &freed) == CORE_BUSY && !access(fresh, F_OK), "свежий временный файл цел", "fresh");
    ok(core_remove(old, &freed) == CORE_OK && access(old, F_OK), "старый временный файл удалён", "old");
    char docs[4096]; snprintf(docs, sizeof docs, "%s", at("Documents")); const char *roots[] = { docs };
    core_dups(roots, 1, 1, on_dup, NULL);
    ok(groups == 1 && copies == 2, "дубли сравниваются побайтно", "Documents");

    char rm[4200]; snprintf(rm, sizeof rm, "rm -rf '%s'", box); if (system(rm)) return 2;
    printf("Проверок: %d, ошибок: %d\n", total, failed);
    return failed != 0;
}
