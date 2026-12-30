/*
 * Plays a few bars on a Move track, in time with Move, and gets Move to record them
 * into an empty clip. The same file in schwung-chord-paste and schwung-hum-paste.
 *
 * Everything is played where it belongs in the song: tick 0 falls where the loop that is
 * already playing begins ("origin"). So what is heard before, during and after a paste is
 * the same, and the new clip starts together with that loop.
 *
 * Pasting: press Record just before the next place where the bars fit the loop ("cycle",
 * the longest that goes into both), play them from the top, and press Record again when
 * all have gone by. The clip starts at once or, by Move's launch quantization, some bars
 * later. ui.js sees when, and tells ("start"). Until then the first cycle is played over
 * and over, so it is in place in any case. Move does the recording, so nothing of the set
 * is touched by us.
 *
 * With no loop playing ("solo") there is nothing to wait for: it starts on the next bar.
 *
 * Runs on Schwung's audio callback, once per 128 samples: no allocation, no I/O.
 */
#ifndef PASTE_H
#define PASTE_H
#include "host/plugin_api_v1.h"

#define TICKS     96                 /* per beat, as in ui.js */
#define BAR       (4 * TICKS)
#define GAP       5                  /* a note ends this early, so the next one is struck anew */
#define EARLY     15                 /* Record is pressed this long before a bar */
#define STOP      24                 /* ...and this long before the end: Move keeps the last bar */
#define LET_GO    28                 /* notes are let go just before it is pressed */
#define MAX_NOTES 256
#define CC_PLAY   85
#define CC_REC    86
#define HOLD      3                  /* blocks between presses of buttons */
#define ALONE     700                /* blocks, 2 s: then ui.js is gone. Shift+Vol+Back does that, and tells nobody */

enum { QUIET, LISTEN, WAIT, RECORD, DONE, HEAR };              /* HEAR: hum_paste.c only */

static const host_api_v1_t *host;

static struct {
    struct { int from, to; uint8_t n, v; } note[MAX_NOTES];
    int notes, len;                  /* len in ticks, whole bars */
    int ch, mode;
    int origin, cycle, solo;         /* in ticks */
    double start;                    /* the tick the new clip starts on, -1 = not known yet */
    double own;                      /* beats played while Move is stopped, -1 = silent */
    int rec, play, ran;              /* Record still has to be pressed; Play first, if Move is stopped; Move has run since */
    uint8_t on[128];
    uint8_t q[512][4];               /* on its way to Move */
    unsigned qr, qw;
    int hold;
    int tick;                        /* where in the notes, -1 = silent */
    int alone;                       /* blocks since ui.js last asked for "state" */
} S;

/* ---------- to Move ---------- */
static int push(uint8_t cin, uint8_t st, uint8_t a, uint8_t b)
{
    if (S.qw - S.qr >= 512) return 0;
    uint8_t *p = S.q[S.qw++ % 512];
    p[0] = cin; p[1] = st; p[2] = a; p[3] = b;
    return 1;
}
static void press(uint8_t cc) { push(0x0B, 0xB0, cc, 127); push(0x0B, 0xB0, cc, 0); }      /* cable 0: Move's own buttons */
static void drain(void)
{
    if (S.hold) { S.hold--; return; }
    while (S.qr != S.qw) {
        uint8_t *p = S.q[S.qr % 512];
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

/* Make Move sound what there is at this tick, whatever it was before. */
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

static void paste_param(const char *key, const char *val);

/* ---------- once per block ---------- */
static double within(double t, int len) { double r = t - len * (double)(long long)(t / len); return r < 0 ? r + len : r; }
static int pasting(void) { return S.mode == WAIT || S.mode == RECORD; }
static int pressed(void) { return pasting() && !S.rec; }      /* Move records, or is about to */

static void paste_frame(int samples)
{
    double beat = host && host->get_beat_position ? host->get_beat_position() : -1, t = beat * TICKS, at = -1;
    int running = beat >= 0;
    if (S.mode != QUIET && ++S.alone > ALONE) paste_param("quiet", "");

    if (S.mode == LISTEN && S.len) {
        if (running) { S.own = -1; at = within(t - S.origin, S.len); }
        else if (S.own >= 0) {                                /* once through on our own clock */
            float bpm = host && host->get_bpm ? host->get_bpm() : 120;
            at = S.own * TICKS;
            S.own += samples * (double)bpm / 60 / MOVE_SAMPLE_RATE;
            if (at >= S.len) S.own = at = -1;
        }
    } else if (pasting()) {
        if (S.play && !running) { press(CC_PLAY); S.origin = 0; }              /* every clip starts over */
        S.play = 0;
        if (running) {
            double c = within(t - S.origin, S.cycle);
            S.ran = 1;
            at = within(t - S.origin, S.len);
            if (S.rec && c >= S.cycle - EARLY && c < S.cycle - EARLY / 2) {
                press(CC_REC);
                S.rec = 0;
            }
            if (!S.rec && S.start < 0) at = within(t - S.origin, S.cycle);
            if (S.start >= 0 && t >= S.start) {
                S.mode = RECORD;
                if (t >= S.start + S.len - LET_GO) at = -1;
                if (t >= S.start + S.len - STOP) { press(CC_REC); S.mode = DONE; }
            } else if (c >= S.cycle - LET_GO) at = -1;        /* silent when the clip may start */
        } else if (S.ran) S.mode = QUIET;                     /* stopped by hand, and the recording with it */
    }
    sound(at);
    drain();
}

/* ---------- from ui.js ---------- */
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

static void paste_reset(void)
{
    for (size_t i = 0; i < sizeof S; i++) ((volatile uint8_t *)&S)[i] = 0;
    S.start = S.own = S.tick = -1;
    S.len = S.cycle = BAR;
}

static void paste_param(const char *key, const char *val)
{
    if (is(key, "start")) {                                   /* in ticks */
        int at = num(&val), bar = (at + BAR / 2) / BAR * BAR;
        if (!pasting()) return;
        if (at >= bar - EARLY && at <= bar + EARLY) at = bar;
        S.start = at;
        S.origin = S.solo ? at : at - (int)within(at - S.origin, S.cycle);
        if (at % BAR || within(at - S.origin, S.len) >= 1) all_off();         /* strike again what began before the clip did */
    } else if (is(key, "quiet") || is(key, "drop")) {         /* also ends a paste halfway; drop: Move has let go of Record by itself */
        if (*key == 'q' && pressed()) press(CC_REC);
        S.mode = QUIET;
        S.own = -1;
        all_off();
    } else if (pasting() || S.mode == HEAR) return;
    else if (is(key, "seq")) {                                /* length, then from, to, note, velocity of each note */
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
        all_off();
        S.ch = num(&val) & 15;
    } else if (is(key, "origin")) S.origin = num(&val);
    else if (is(key, "paste")) {                              /* the cycle, 0 = solo */
        if (!S.notes) return;
        S.cycle = num(&val);
        S.solo = !S.cycle;
        if (S.solo) S.cycle = BAR;
        S.play = S.rec = 1;
        S.ran = 0;
        S.start = -1;
        S.mode = WAIT;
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
/* mode, tick, still sending, Record is pressed */
static int paste_state(char *buf)
{
    S.alone = 0;
    int o = put(buf, 0, S.mode);
    o = put(buf, o, S.tick);
    o = put(buf, o, S.qr != S.qw || S.hold);
    return put(buf, o, pressed());
}
#endif
