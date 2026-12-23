/*
 * Chord Paste -- plays a chord progression on a Move track, in time with Move, and
 * gets Move to record it into an empty clip.
 *
 * Pasting: press Record, play the progression once from where the clip starts, press
 * Record again in the last beat. Move does the recording, so nothing of the set is
 * touched by us. Record is pressed just before a bar ends, so the clip starts on the
 * next one whatever Move's launch quantization is, or on a later one. Which one is
 * known only afterwards, from ui.js. Until then bar one is played on every bar, so it
 * is in place whichever it was.
 *
 * Runs on Schwung's audio callback, once per 128 samples: no allocation, no I/O.
 */
#include "host/plugin_api_v1.h"

#define TICKS     96                 /* per beat, as in ui.js */
#define BAR       (4 * TICKS)
#define GAP       5                  /* a note ends this early, so the next one is struck anew */
#define EARLY     15                 /* Record is pressed this long before a bar */
#define STOP      24                 /* Record is pressed this long before the end: Move keeps the last bar */
#define LET_GO    28                 /* ...and chords are let go just before it is pressed */
#define MAX_NOTES 128
#define CC_PLAY   85
#define CC_REC    86
#define HOLD      3                  /* blocks between presses of buttons */

enum { QUIET, LISTEN, WAIT, RECORD, DONE };

static const host_api_v1_t *host;

static struct {
    struct { int from, to; uint8_t n, v; } note[MAX_NOTES];
    int notes, len;                  /* len in ticks, whole bars */
    int ch, mode;
    double start;                    /* the beat the new clip starts on, -1 = not known yet */
    double own;                      /* beats played while Move is stopped, -1 = silent */
    int rec, play, ran;              /* Record still has to be pressed; Play first, if Move is stopped; Move has run since */
    uint8_t on[128];
    uint8_t q[256][4];               /* on its way to Move */
    unsigned qr, qw;
    int hold;
    int tick;                        /* where in the progression, -1 = silent */
} S;

/* ---------- to Move ---------- */
static int push(uint8_t cin, uint8_t st, uint8_t a, uint8_t b)
{
    if (S.qw - S.qr >= 256) return 0;
    uint8_t *p = S.q[S.qw++ % 256];
    p[0] = cin; p[1] = st; p[2] = a; p[3] = b;
    return 1;
}
static void press(uint8_t cc) { push(0x0B, 0xB0, cc, 127); push(0x0B, 0xB0, cc, 0); }      /* cable 0: Move's own buttons */
static void drain(void)
{
    if (S.hold) { S.hold--; return; }
    while (S.qr != S.qw) {
        uint8_t *p = S.q[S.qr % 256];
        if (!host || !host->midi_inject_to_move || !host->midi_inject_to_move(p, 4)) return;      /* full: next block */
        S.qr++;
        if (p[0] == 0x0B) { S.hold = HOLD; return; }
    }
}
/* cable 2: as from a keyboard on the USB port */
static void strike(int n, int v)
{
    if (v ? push(0x29, (uint8_t)(0x90 | S.ch), (uint8_t)n, (uint8_t)v) : push(0x28, (uint8_t)(0x80 | S.ch), (uint8_t)n, 0)) S.on[n] = v > 0;
}
static void all_off(void) { for (int n = 0; n < 128; n++) if (S.on[n]) strike(n, 0); }

/* Make Move sound what the progression has at this tick, whatever it was before. */
static void sound(double at)
{
    uint8_t want[128] = { 0 };
    S.tick = (int)at;
    if (at >= 0)
        for (int i = 0; i < S.notes; i++)
            if (at >= S.note[i].from && at < S.note[i].to - GAP) want[S.note[i].n] = S.note[i].v;
    for (int n = 0; n < 128; n++) if (S.on[n] && !want[n]) strike(n, 0);
    for (int n = 0; n < 128; n++) if (!S.on[n] && want[n]) strike(n, want[n]);
}

/* ---------- once per block ---------- */
static void frame(int samples)
{
    double beat = host && host->get_beat_position ? host->get_beat_position() : -1, at = -1;
    int running = beat >= 0;
    double t = beat * TICKS, in_bar = t - BAR * (double)(long long)(t / BAR);

    if (S.mode == LISTEN && S.len) {
        if (running) { S.own = -1; at = t - S.len * (double)(long long)(t / S.len); }
        else if (S.own >= 0) {                                /* once through on our own clock */
            float bpm = host && host->get_bpm ? host->get_bpm() : 120;
            at = S.own * TICKS;
            S.own += samples * (double)bpm / 60 / MOVE_SAMPLE_RATE;
            if (at >= S.len) S.own = at = -1;
        }
    } else if (S.mode == WAIT || S.mode == RECORD) {
        if (S.play && !running) press(CC_PLAY);
        S.play = 0;
        if (running && S.rec && in_bar >= BAR - EARLY && in_bar < BAR - EARLY / 2) { press(CC_REC); S.rec = 0; }
        if (running) S.ran = 1;
        else if (S.ran) S.mode = QUIET;                       /* stopped by hand, and the recording with it */
        if (running && S.start >= 0 && beat >= S.start) {
            at = t - S.start * TICKS;
            if (S.mode == WAIT) S.mode = RECORD;
            if (at >= S.len - STOP) { press(CC_REC); S.mode = DONE; }
            if (at >= S.len - LET_GO) at = -1;
        } else if (running) {
            at = in_bar < BAR - LET_GO ? in_bar : -1;         /* silent when the clip may start */
        }
    }
    sound(at);
    drain();
}

/* ---------- Schwung plugin interface ---------- */
static int num(const char **s)
{
    int n = 0;
    while (**s == ' ') (*s)++;
    while (**s >= '0' && **s <= '9') n = n * 10 + (*(*s)++ - '0');
    return n;
}
static int is(const char *a, const char *b)
{
    while (*a && *a == *b) { a++; b++; }
    return *a == *b;
}

static void *create(const char *dir, const char *json)
{
    (void)dir; (void)json;
    for (size_t i = 0; i < sizeof S; i++) ((volatile uint8_t *)&S)[i] = 0;
    S.start = S.own = S.tick = -1;
    return &S;
}
static void destroy(void *i) { (void)i; }
static void on_midi(void *i, const uint8_t *m, int len, int source) { (void)i; (void)m; (void)len; (void)source; }

static void set_param(void *i, const char *key, const char *val)
{
    (void)i;
    if (is(key, "seq")) {                                     /* length, then from, to, note, velocity of each note */
        if (S.mode == WAIT || S.mode == RECORD) return;
        all_off();
        S.len = num(&val);
        for (S.notes = 0; *val && S.notes < MAX_NOTES; S.notes++) {
            S.note[S.notes].from = num(&val);
            S.note[S.notes].to = num(&val);
            S.note[S.notes].n = num(&val) & 127;
            S.note[S.notes].v = num(&val) & 127;
        }
        if (S.len < BAR) S.len = BAR;
        S.own = 0;
        S.mode = LISTEN;
    } else if (is(key, "ch")) {
        if (S.mode == WAIT || S.mode == RECORD) return;
        all_off();
        S.ch = num(&val) & 15;
    } else if (is(key, "paste")) {
        if (!S.notes || S.mode == WAIT || S.mode == RECORD) return;
        all_off();
        S.play = S.rec = 1;
        S.ran = 0;
        S.start = -1;
        S.mode = WAIT;
    } else if (is(key, "start")) {                            /* in ticks */
        int at = num(&val), bar = (at + BAR / 2) / BAR * BAR;
        if (S.mode != WAIT && S.mode != RECORD) return;
        if (at < bar - EARLY || at > bar + EARLY) all_off();   /* off the bar all the same: strike again what began too soon */
        else at = bar;
        S.start = at / (double)TICKS;
    } else if (is(key, "quiet")) {                            /* also ends a paste halfway */
        if ((S.mode == WAIT || S.mode == RECORD) && !S.rec) press(CC_REC);
        S.mode = QUIET;
        S.own = -1;
        all_off();
    }
}

static int put(char *b, int o, int v)
{
    char d[12]; int n = 0;
    if (v < 0) { b[o++] = '-'; v = -v; }
    do d[n++] = (char)('0' + v % 10); while (v /= 10);
    while (n) b[o++] = d[--n];
    b[o++] = ' ';
    return o;
}
/* "state": mode, tick, still sending */
static int get_param(void *i, const char *key, char *buf, int len)
{
    (void)i;
    if (len < 48 || !is(key, "state")) return -1;
    int o = put(buf, 0, S.mode);
    o = put(buf, o, S.tick);
    o = put(buf, o, S.qr != S.qw || S.hold);
    buf[--o] = 0;
    return o;
}
static int get_error(void *i, char *b, int l) { (void)i; (void)b; (void)l; return 0; }

static void render(void *i, int16_t *out, int frames)
{
    (void)i;
    for (int n = 0; n < frames * 2; n++) ((volatile int16_t *)out)[n] = 0;
    frame(frames);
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
