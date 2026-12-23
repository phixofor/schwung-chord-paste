/*
 * Chord Paste -- plays a chord progression on a Move track, in time with Move, and gets
 * Move to record it. All of it is in paste.h; ui.js decides what to play.
 */
#include "paste.h"

static void *create(const char *dir, const char *json) { (void)dir; (void)json; paste_reset(); return &S; }
static void destroy(void *i) { (void)i; }
static void on_midi(void *i, const uint8_t *m, int len, int source) { (void)i; (void)m; (void)len; (void)source; }
static void set_param(void *i, const char *key, const char *val) { (void)i; paste_param(key, val); }

/* "state": see paste.h */
static int get_param(void *i, const char *key, char *buf, int len)
{
    (void)i;
    if (len < 48 || !is(key, "state")) return -1;
    int o = paste_state(buf);
    buf[--o] = 0;
    return o;
}
static int get_error(void *i, char *b, int l) { (void)i; (void)b; (void)l; return 0; }

static void render(void *i, int16_t *out, int frames)
{
    (void)i;
    for (int n = 0; n < frames * 2; n++) ((volatile int16_t *)out)[n] = 0;
    paste_frame(frames);
}

__attribute__((visibility("default")))
plugin_api_v2_t *move_plugin_init_v2(const host_api_v1_t *h)
{
    static plugin_api_v2_t api = {
        MOVE_PLUGIN_API_VERSION_2, create, destroy, on_midi, set_param, get_param, get_error, render
    };
    host = h;
    return &api;
}
