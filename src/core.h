// Ядро ER Cleaner: размеры, проверка путей, удаление. Чистый POSIX C.
#ifndef ER_CORE_H
#define ER_CORE_H
#include <sys/types.h>
#include <time.h>

typedef struct { long long bytes, logical; time_t newest; int sockets; int errors; } CoreInfo;
typedef void (*core_list_cb)(void *ctx, const char *name, int type, long long uid, long long mtime);
enum { CORE_FILE = 0, CORE_DIR = 1, CORE_LINK = 2, CORE_OTHER = 3 };
enum { CORE_OK = 0, CORE_REFUSED = 1, CORE_PARTIAL = 2, CORE_BUSY = 3 };
#define CORE_TEMP_AGE (3 * 24 * 3600)

// home и tmp — реальные пути без ссылок; sysroot — "" в приложении, папка-песочница в тестах.
void core_init(const char *home, const char *tmp, const char *sysroot, const char *self_app);
int  core_list(const char *dir, core_list_cb cb, void *ctx);
int  core_measure(const char *path, CoreInfo *out);
int  core_can_remove(const char *path);   // 0 нельзя, 1 кэш/логи, 2 временный файл
int  core_can_trash(const char *path);    // 0 нельзя, 1 можно
int  core_can_trash_file(const char *path); // личные файлы: только в Корзину, только по выбору человека
int  core_can_trash_map(const char *path);  // карта диска: ещё и скрытые папки и данные программ, тоже только в Корзину
int  core_is_package(const char *name);
// Обход личных файлов: без скрытых, Library, пакетов и node_modules.
typedef void (*core_file_cb)(void *ctx, const char *path, long long size, long long used, long long mtime);
void core_walk(const char *root, long long min, core_file_cb cb, void *ctx);
// Одинаковые файлы: cb вызывается подряд для файлов одной группы.
typedef void (*core_dup_cb)(void *ctx, int group, const char *path, long long size, long long mtime);
void core_dups(const char **roots, int n, long long min, core_dup_cb cb, void *ctx);
int  core_remove(const char *path, long long *freed);
#endif
