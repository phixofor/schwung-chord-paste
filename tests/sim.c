/* A small model of Move around the real dsp, one call per 128 samples. Built to wasm;
 * tests/test.mjs runs the real ui.js against it. The same file in schwung-chord-paste
 * and schwung-hum-paste; build.sh says which module it is built with. From Move's manual (14.1) and Schwung's
 * docs/MOVE_MODEL.md: Record waits for the bar (or not, by launch quantization), a new
 * clip grows while it records, and stopping in the second half of a bar keeps that bar. */
#define _Static_assert(...) extern int sim_no_assert      /* the size check in the header is for 64-bit */
#include MODULE
#undef _Static_assert
#define X __attribute__((visibility("default")))

static double beat, start, bpm = 100, quant;
static int playing, queued, recording, countin, deaf, exists, len_beats, sel, lag;
static int recs, plays, wrong_ch, struck, early;
static struct { double from, to; int n, v; } got[1024];
static int ngot, open_[128], ringing[128];
static uint8_t ring[256][4];
static unsigned rr, rw;
static char buf[16384];
static plugin_api_v2_t *P;
static int16_t audio[256];
static uint8_t mail[4096];           /* Schwung's mailbox: the microphone is in there */

static int inject(const uint8_t *m, int l) { (void)l; if (rw - rr >= 64) return 0; for (int i = 0; i < 4; i++) ring[rw % 256][i] = m[i]; rw++; return 4; }
/* Schwung counts Move's clock, 24 a beat, so it is never ahead */
static double get_beat(void) { return playing ? (double)(int)(beat * 24) / 24 : -1; }
static float get_bpm(void) { return (float)bpm; }
static host_api_v1_t H = { .midi_inject_to_move = inject, .get_beat_position = get_beat, .get_bpm = get_bpm, .mapped_memory = mail, .audio_in_offset = MOVE_AUDIO_IN_OFFSET };

static void end_note(int n) { ringing[n] = 0; if (open_[n]) { got[open_[n] - 1].to = beat - start; open_[n] = 0; } }
static void stop_rec(void)
{
    double at = beat - start;
    recording = 0;
    len_beats = 4 * (int)(at / 4 + .5);
    if (len_beats < 4) len_beats = 4;
    for (int n = 0; n < 128; n++) if (open_[n]) { got[open_[n] - 1].to = at; open_[n] = 0; }
}
static void mv(const uint8_t *p)
{
    int cable = p[0] >> 4, kind = p[1] & 0xF0, n = p[2];
    if (cable == 0 && kind == 0xB0 && p[3]) {
        if (n == 85) { plays++; if (playing) { if (recording) stop_rec(); playing = queued = 0; } else { playing = 1; beat = 0; } }
        if (n == 86) {
            recs++;
            if (deaf) return;
            if (recording) stop_rec();
            else if (queued) queued = 0;
            else if (!exists && playing) queued = 1 + countin;
        }
    }
    if (cable == 2) {
        if ((p[1] & 15) != sel) wrong_ch++;
        if (kind == 0x90 && p[3]) {
            struck++; ringing[n] = 1;
            if (recording && ngot < 1024) { got[ngot].from = beat - start; got[ngot].to = -1; got[ngot].n = n; got[ngot].v = p[3]; open_[n] = ++ngot; }
            else if (queued) early++;
        } else end_note(n);
    }
}

X void sim_reset(void)
{
    beat = start = 0; playing = queued = recording = exists = len_beats = sel = recs = plays = wrong_ch = struck = early = ngot = deaf = countin = lag = 0;
    quant = 4; rr = rw = 0;
    for (int i = 0; i < 128; i++) open_[i] = ringing[i] = 0;
    for (int i = 0; i < 4096; i++) mail[i] = 0;
    P = move_plugin_init_v2(&H); P->create_instance("", "");
}
X void frame_step(void)
{
    if (playing) {
        double was = beat;
        beat += 128 * bpm / 60 / 44100;
        if (queued && (!quant || (int)(beat / quant) != (int)(was / quant)) && !--queued) {
            recording = exists = 1; start = quant ? quant * (int)(beat / quant) : beat;
        }
        if (recording) len_beats = 4 * ((int)((beat - start) / 4) + 1);
    }
    if (++lag % 3 == 0) for (int i = 0; i < 8 && rr != rw; i++) mv(ring[rr++ % 256]);     /* now and then a few frames late */
    P->render_block(0, audio, 128);
}
X char *mem(void) { return buf; }
X int16_t *mic(void) { return (int16_t *)(mail + MOVE_AUDIO_IN_OFFSET); }
X void param(void) { char *v = buf; while (*v) v++; P->set_param(0, buf, v + 1); }
X int ask(void) { char key[32]; int i = 0; while (buf[i] && i < 31) { key[i] = buf[i]; i++; } key[i] = 0; return P->get_param(0, key, buf, sizeof buf); }
X double get(int w, int i)
{
    switch (w) {
    case 0: return playing; case 1: return beat; case 2: return exists; case 3: return start; case 4: return len_beats; case 5: return recording;
    case 6: return recs; case 7: return plays; case 8: return wrong_ch; case 9: return struck; case 10: return ngot; case 11: return got[i].from;
    case 12: return got[i].to; case 13: return got[i].n; case 14: { int c = 0; for (int n = 0; n < 128; n++) c += ringing[n]; return c; }
    case 15: return sel; case 16: return ringing[i]; case 17: return early; case 18: return got[i].v; case 19: return queued;
    }
    return 0;
}
X void put_(int w, double v)
{
    switch (w) {
    case 0: playing = v != 0; beat = 0; break; case 1: beat = v; break; case 2: quant = v; break; case 3: countin = (int)v; break;
    case 4: bpm = v; break; case 5: sel = (int)v; break; case 6: exists = (int)v; break; case 7: deaf = (int)v; break;
    }
}
X void inj(int a, int b, int c, int d) { uint8_t m[4] = { (uint8_t)a, (uint8_t)b, (uint8_t)c, (uint8_t)d }; inject(m, 4); }
