/*
 * Chord Paste -- turn the wheel through chord progressions while your track plays,
 * click to paste one into an empty clip.
 *
 *   Wheel          next progression, heard at once on the selected track
 *   Click, Record  paste it
 *   Knobs 1-4      mood, key, major/minor, rhythm
 *   Track, Play    Move's own
 *   Back           stop a paste, else leave
 *
 * The progressions are "Free MIDI Chords" by Ludovic Drolez. The module has none of
 * its own: it downloads the latest release from the original repository and reads the
 * MIDI files straight out of the zip. The timing is in dsp.so (src/chord_paste.c).
 *
 * One file on purpose: Schwung keeps imported modules in memory, so after an update a
 * second file could stay the old one until Move is restarted.
 */

import * as std from 'std';
import * as os from 'os';
import {
    MidiCC, MoveBack, MoveRec, MoveMainButton, MoveMainKnob, MoveKnob1, MoveRow1, MoveRow4
} from '/data/UserData/schwung/shared/constants.mjs';
import { decodeDelta } from '/data/UserData/schwung/shared/input_filter.mjs';
import { announce } from '/data/UserData/schwung/shared/screen_reader.mjs';

const LATEST = 'https://api.github.com/repos/ldrolez/free-midi-chords/releases/latest';
const ASSET = /free-midi-progressions.*\.zip$/;
const HOME = '/data/UserData/schwung/modules/tools/chord-paste/';
const PACK = HOME + 'pack.zip', NEXT = HOME + 'next.zip', REPLY = HOME + 'reply.json';
const CONFIG = HOME + 'config.json';                 /* the name Schwung keeps when the module is updated */
/* Schwung writes what it reads of Move's set to MODEL while MODEL_ON exists: which track is
 * selected, which slots hold clips, and the beat a clip started on. */
const MODEL_ON = '/data/UserData/schwung/move_model_on';
const MODEL = '/data/UserData/schwung/move_model.json';
const MODEL_LOGS = ['/data/UserData/schwung/move_model.log', '/data/UserData/schwung/phase_model.log'];      /* it writes these too, and they only grow */

const TICKS = 96, BAR = 4 * TICKS;                   /* per beat, as in dsp.so */
const KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const PITCH = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SCALES = ['Any', 'Major', 'Minor', 'Modal'];
const RHYTHMS = [['long', ''], ['pop', 'pop'], ['pop 2', 'pop2'], ['hip hop', 'hiphop2'], ['soul', 'soul']];
const WAIT = 2, RECORD = 3, DONE = 4;                /* what dsp.so is doing */
const POLL_MS = 40, DRAW_MS = 60, SETTLE_MS = 90;    /* the wheel rests this long before a new sound */
const CHECK_MS = 1500, NOTE_MS = 3500, LEAVE_MS = 500, SYNC_MS = 65000;

/* ---------- the pack: a zip of MIDI files ---------- */
/* Deflate, RFC 1951. The files are a few hundred bytes each. */
function inflate(src) {
    const out = [];
    let at = 0, bit = 0;
    const bits = n => { let v = 0; for (let i = 0; i < n; i++) { v |= (src[at] >> bit & 1) << i; if (++bit === 8) { bit = 0; at++; } } return v; };
    const table = lens => {
        const count = new Array(16).fill(0), first = [], syms = [];
        lens.forEach(l => { if (l) count[l]++; });
        for (let l = 1; l < 16; l++) { first[l] = syms.length; lens.forEach((x, s) => { if (x === l) syms.push(s); }); }
        return () => {
            let code = 0, start = 0;
            for (let l = 1; l < 16; l++) {
                code |= bits(1);
                if (code - start < count[l]) return syms[first[l] + code - start];
                start = (start + count[l]) << 1; code <<= 1;
            }
            throw new Error('bad zip');
        };
    };
    const span = (n, base, step) => { const b = [], x = []; for (let i = 0, v = base; i < n; i++) { const e = step(i); b.push(v); x.push(e); v += 1 << e; } return [b, x]; };
    const [lenBase, lenBits] = span(28, 3, i => i < 8 ? 0 : (i >> 2) - 1), [dBase, dBits] = span(30, 1, i => i < 4 ? 0 : (i >> 1) - 1);
    lenBase.push(258); lenBits.push(0);
    for (let last = 0; !last;) {
        last = bits(1);
        const type = bits(2);
        if (type === 3) throw new Error('bad zip');
        if (type === 0) {
            if (bit) { bit = 0; at++; }
            const n = src[at] | src[at + 1] << 8;
            at += 4;
            for (let i = 0; i < n; i++) out.push(src[at++]);
            continue;
        }
        let lit, dist;
        if (type === 1) {
            lit = table(Array.from({ length: 288 }, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8));
            dist = table(new Array(30).fill(5));
        } else {
            const nl = bits(5) + 257, nd = bits(5) + 1, nc = bits(4) + 4, cl = new Array(19).fill(0), lens = [];
            [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(0, nc).forEach(i => { cl[i] = bits(3); });
            const code = table(cl);
            while (lens.length < nl + nd) {
                const s = code();
                if (s < 16) lens.push(s);
                else { const v = s === 16 ? lens[lens.length - 1] : 0; for (let n = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7); n--;) lens.push(v); }
            }
            lit = table(lens.slice(0, nl)); dist = table(lens.slice(nl));
        }
        for (;;) {
            if (at > src.length) throw new Error('bad zip');
            const s = lit();
            if (s < 256) out.push(s);
            else if (s === 256) break;
            else { let n = lenBase[s - 257] + bits(lenBits[s - 257]); const d = dist(), from = out.length - dBase[d] - bits(dBits[d]); for (let i = 0; i < n; i++) out.push(out[from + i]); }
        }
    }
    return out;
}

function readBytes(f, at, n) {
    const b = new Uint8Array(n);
    f.seek(at, std.SEEK_SET);
    if (f.read(b.buffer, 0, n) !== n) throw new Error('short file');
    return b;
}
const u16 = (b, i) => b[i] | b[i + 1] << 8, u32 = (b, i) => (u16(b, i) | u16(b, i + 2) << 16) >>> 0;

/* The list of progressions, with where in the zip each key and rhythm of it is. */
function openPack(path) {
    const f = std.open(path, 'rb');
    if (!f) return null;
    try {
        f.seek(0, std.SEEK_END);
        const size = f.tell(), tail = readBytes(f, Math.max(0, size - 65557), Math.min(size, 65557));
        let e = tail.length - 22;
        while (e >= 0 && u32(tail, e) !== 0x06054b50) e--;
        if (e < 0) return null;
        const n = u16(tail, e + 10), dir = readBytes(f, u32(tail, e + 16), u32(tail, e + 12)), all = {};
        for (let i = 0, p = 0; i < n; i++) {
            const len = u16(dir, p + 28);
            const m = /^(Major|Minor|Modal)\/(?:(\w+) style\/)?([A-G])([#b]?) - (.+) - (.+)\.mid$/.exec(String.fromCharCode(...dir.subarray(p + 46, p + 46 + len)));
            const r = m ? RHYTHMS.findIndex(x => x[1] === (m[2] || '')) : -1;
            if (r >= 0) {
                const id = m[1] + '/' + m[5] + ' - ' + m[6], key = (PITCH[m[3]] + (m[4] === '#' ? 1 : m[4] === 'b' ? 11 : 0)) % 12;
                const x = all[id] = all[id] || { id, scale: m[1], chords: m[5], moods: m[6].split(' ').filter(w => w !== 'New'), at: [] };
                x.at[r * 12 + key] = [u32(dir, p + 42), u32(dir, p + 20), u16(dir, p + 10)];
            }
            p += 46 + len + u16(dir, p + 30) + u16(dir, p + 32);
        }
        const list = Object.values(all);
        return list.length ? { path, list } : null;
    } catch (e) { return null; } finally { f.close(); }
}

/* One file of it: { len, notes: [from, to, note, velocity] }, in ticks. */
function load(from, x, rhythm, key) {
    const w = x.at[rhythm * 12 + key] || x.at[key];
    if (!w) return null;
    const f = std.open(from.path, 'rb');
    if (!f) return null;
    try {
        const h = readBytes(f, w[0], 30), raw = readBytes(f, w[0] + 30 + u16(h, 26) + u16(h, 28), w[1]);
        return midi(w[2] === 8 ? inflate(raw) : raw);
    } catch (e) { return null; } finally { f.close(); }
}

function midi(b) {
    const be = (i, n) => { let v = 0; while (n--) v = v * 256 + b[i++]; return v; };
    const div = be(12, 2), notes = [];
    for (let i = 14; i < b.length;) {
        const end = i + 8 + be(i + 4, 4), down = {};
        let p = i + 8, t = 0, st = 0;
        const vlq = () => { let v = 0, c; do { c = b[p++]; v = v << 7 | c & 127; } while (c & 128); return v; };
        while (p < end) {
            t += vlq();
            if (b[p] & 128) st = b[p++];
            if (st === 0xFF || st >= 0xF0) { if (st === 0xFF) p++; const n = vlq(); p += n; continue; }
            const kind = st >> 4, n = b[p++], v = kind === 12 || kind === 13 ? 0 : b[p++];
            if (kind === 9 && v) down[n] = [t, v];
            else if ((kind === 8 || kind === 9) && down[n]) {
                notes.push([Math.round(down[n][0] * TICKS / div), Math.round(t * TICKS / div), n, down[n][1]]);
                delete down[n];
            }
        }
        i = end;
    }
    const stop = Math.max(...notes.map(n => n[1])), len = Math.ceil(stop / BAR) * BAR;
    /* some rhythms end in the middle of a bar: hold the last chord */
    notes.forEach(n => { if (n[1] === stop) n[1] = len; });
    return { len, notes };
}

/* ---------- getting it ---------- */
/* Schwung's download follows GitHub's redirects but doesn't tell when it is done, so a file
 * is there once it can be read to its end. */
let sync = '', syncEnd = 0, syncAt = 0, newTag = '';           /* '', 'ask' or 'get' */
function forget(path) { try { os.remove(path); } catch (e) { /* not there */ } }
function fetch_(what, url, to) {
    forget(to);
    host_http_download_background(url, to);
    sync = what; syncEnd = Date.now() + SYNC_MS;
}
function getPack() { if (!sync) { problem = ''; fetch_('ask', LATEST, REPLY); dirty = true; } }
function failed() { sync = ''; if (!pack) problem = 'Failed. Click wheel'; dirty = true; }
function watchSync(t) {
    if (!sync || t - syncAt < 300) return;
    syncAt = t;
    if (sync === 'ask') {
        let reply;
        try { reply = JSON.parse(host_read_file(REPLY)); } catch (e) { /* not all of it yet */ }
        if (!reply) { if (t > syncEnd) failed(); return; }
        forget(REPLY);
        const zip = (reply.assets || []).find(a => ASSET.test(a.name));
        if (!zip) { failed(); return; }
        if (pack && reply.tag_name === config.tag) { sync = ''; return; }
        newTag = reply.tag_name;
        fetch_('get', zip.browser_download_url, NEXT);
    } else {
        if (pasting()) return;
        if (!openPack(NEXT)) { if (t > syncEnd) { forget(NEXT); failed(); } return; }
        sync = '';
        os.rename(NEXT, PACK);
        pack = openPack(PACK);
        config.tag = newTag;
        problem = '';
        filter(config.id);                           /* the same one stays chosen */
        choose();
        save();
    }
}

/* ---------- what is chosen ---------- */
let pack = null, list = [], moods = [], seq = null;
let config = {};
let problem = '';                                    /* instead of the chords */
let note = '', noteAt = 0;                           /* on the bottom line for a while */
let dirty = true, soundAt = 0;
const now = () => list[config.n];

function save() { host_write_file(CONFIG, JSON.stringify(config)); }

function filter(id) {
    const inScale = pack.list.filter(x => !config.scale || x.scale === SCALES[config.scale]), count = {};
    inScale.forEach(x => x.moods.forEach(m => { count[m] = (count[m] || 0) + 1; }));
    moods = ['Any mood', ...Object.keys(count).sort((a, b) => count[b] - count[a])];
    if (!moods.includes(config.mood)) config.mood = moods[0];
    list = inScale.filter(x => config.mood === moods[0] || x.moods.includes(config.mood));
    config.n = Math.max(0, list.findIndex(x => x.id === id));
}
/* Show it now, sound it when the wheel rests. */
function choose() {
    seq = now() ? load(pack, now(), config.rhythm, config.key) : null;
    problem = seq ? '' : "Can't read these chords";
    config.id = now() && now().id;
    soundAt = Date.now() + SETTLE_MS;
    dirty = true;
}
const wrap = (v, n) => ((v % n) + n) % n;

function turn(knob, d) {
    if (!pack || pasting()) return;
    const id = config.id;
    let said;
    if (knob < 0) { config.n = wrap(config.n + d, list.length); said = now().chords + ', ' + now().moods.join(' '); }
    if (knob === 0) { config.mood = moods[wrap(moods.indexOf(config.mood) + d, moods.length)]; said = config.mood; }
    if (knob === 1) { config.key = wrap(config.key + d, 12); said = KEYS[config.key]; }
    if (knob === 2) { config.scale = wrap(config.scale + d, SCALES.length); said = SCALES[config.scale]; }
    if (knob === 3) { config.rhythm = wrap(config.rhythm + d, RHYTHMS.length); said = RHYTHMS[config.rhythm][0]; }
    if (knob === 0 || knob === 2) filter(id);
    note = knob === 0 ? 'Mood: ' + said : '';
    noteAt = Date.now();
    choose();
    announce(said);
}

/* ---------- Move ---------- */
let mode = 0, tick = -1, busy = 0, pressed = 0;      /* what dsp.so last said */
let told = {};
let paste = null;                                    /* { track, had: clips there before, until, start, over } */
const pasting = () => mode === WAIT || mode === RECORD || (paste && !paste.over);

function tell(key, v) { return host_module_set_param_blocking(key, String(v), 100); }
function tellIfNew(key, v) { if (told[key] !== v && tell(key, v)) told[key] = v; }
function poll() {
    const s = String(host_module_get_param('state') || '').split(' ').map(Number);
    if (s.length !== 4) return false;
    if (s[0] !== mode || s[1] !== tick) dirty = true;
    [mode, tick, busy, pressed] = s;
    return true;
}

/* ---------- pasting: from here to the screen the same in schwung-chord-paste and schwung-hum-paste ---------- */
/* The selected track and the longest loop that plays on another, or null when Schwung can't see them. */
function look() {
    try {
        /* a fader all the way down is written as -inf, which isn't JSON */
        const m = JSON.parse(host_read_file(MODEL).replace(/-?\b(inf|nan)\b/g, 'null')), t = m.valid && m.tracks[m.selected_track];
        if (!t || m.selected_track > 3) return null;
        const here = t.slots.find(s => s.slot === t.playing_slot);
        const loops = [];
        let loop = 0, origin = 0;
        m.tracks.forEach((o, i) => {
            const c = i !== m.selected_track && o.mode === 1 && o.slots.find(s => s.slot === o.playing_slot);
            if (!c) return;
            const [a, b] = c.loop_on ? c.loop : c.region, bars = (b - a) / 4, on = Math.round(o.start_beats / 4) * 4;
            if (!(bars > 0 && bars <= 16) || bars !== Math.round(bars) || Math.abs(on - o.start_beats) >= .2) return;
            loops.push(bars);
            if (bars > loop) { loop = bars; origin = on * TICKS; }
        });
        return {
            track: m.selected_track, t, here, loops, loop, origin,
            /* no slot is current when an empty one was picked (mode 2), or before anything was played */
            empty: t.playing_slot < 0 ? t.mode === 2 || !t.slots.length : !here,
            four: m.ts[0] === 4 && m.ts[1] === 4
        };
    } catch (e) { return null; }
}
let seen = null, seenAt = 0;
let onTrack = false;                                 /* a track button was pressed: Schwung doesn't notice while a tool is open */

function say(text) { note = text; noteAt = Date.now(); dirty = true; announce(text); }

function startPaste() {
    if (!seq || pasting()) return;
    const s = seen = look(), view = shadow_get_move_ui_mode(), m = host_get_move_info(), bars = seq.len / BAR;
    if (!s) return say("Can't see the clips");
    if (view === 3 || (view === 1 && !onTrack)) return say('Open a track first');      /* Move records in Note mode only */
    if (s.t.drum_rack === 1) return say('That is a drum track');
    if (!s.four) return say('Only in 4/4');
    if (!s.empty) return say('Pick an empty clip');
    tellIfNew('ch', s.track);
    tellIfNew('origin', s.origin);
    if (soundAt) sound();
    /* start at the first bar that fits every loop that plays as well as its beginning does: 4 bars go on bar 5 of 16 too */
    const gcd = (a, b) => b ? gcd(b, a % b) : a;
    let cycle = s.loops.length && 1;
    while (s.loops.some(l => cycle % gcd(l, bars))) cycle++;
    if (!tell('paste', cycle * BAR)) return say('Try again');
    /* it can take twice round, and Move's own launch quantization, before it starts */
    paste = { track: s.track, had: s.t.slots.map(c => c.id), until: Date.now() + (2 * cycle + 10) * 240000 / (m && m.tempo > 0 ? m.tempo : 60), start: -1, over: 0 };
    config.pasted = 1;
    save();
    note = '';
    announce('Pasting');
    poll();
}

/* Another track was picked. Move stops recording by itself then, and Record would now go to that track.
 * If dsp.so doesn't answer, watchPaste() asks again. */
function strayed() { if (!tell('drop', 1)) return; paste = null; told.origin = undefined; say('Stopped: other track'); }

function watchPaste(t) {
    if (!paste) return;
    if (seen && seen.track !== paste.track) { if (paste.over) paste = null; else strayed(); return; }
    const clip = seen && seen.here && !paste.had.includes(seen.here.id) ? seen.here : null;
    if (paste.over) {                                /* did Move keep what it should? */
        if (t - paste.over < CHECK_MS) return;
        const bars = clip ? (clip.loop[1] - clip.loop[0]) / 4 : 0;
        say(!clip ? 'No clip. Check Move' : bars === seq.len / BAR ? 'Pasted: ' + bars + (bars > 1 ? ' bars' : ' bar') : 'Got ' + bars + ' bars, not ' + seq.len / BAR);
        paste = null;
        return;
    }
    if (clip && seen.t.mode === 1) {
        const start = Math.round(seen.t.start_beats * TICKS);
        if (start !== paste.start && start >= 0 && tell('start', start)) paste.start = start;
    }
    if (mode === DONE) { paste.over = t; told.origin = undefined; }
    else if (mode !== WAIT && mode !== RECORD) { paste = null; told.origin = undefined; say('Stopped'); }
    else if (mode === WAIT && t > paste.until) { tell('quiet', 1); paste = null; say("Move didn't record"); }
}

function sound() {
    if (tell('seq', [seq.len, ...seq.notes.flat()].join(' '))) soundAt = 0;
}

/* Closed from outside: what waits in dsp.so is thrown away, so let go of Record and the notes from here. */
function letGo() {
    poll();
    if (pressed) [127, 0].forEach(v => move_midi_inject_to_move([0x0B, 0xB0, MoveRec, v]));
    tell('drop', 1);
    if (seq && told.ch !== undefined) new Set(seq.notes.map(n => n[2])).forEach(n => move_midi_inject_to_move([0x28, 0x80 | told.ch, n, 0]));
}

/* ---------- the screen ---------- */
let drawnAt = 0;
const fit = (s, w) => { while (text_width(s) > w) s = s.slice(0, -1); return s; };
const right = (s, y) => print(127 - text_width(s), y, s, 1);

function draw() {
    clear_screen();
    if (!pack || !seq) {
        print(2, 4, 'Chord Paste', 1);
        print(2, 24, problem || (sync ? 'Getting the chords...' : 'One moment...'), 1);
        if (sync === 'get') print(2, 36, 'Only the first time', 1);
        return;
    }
    const x = now();
    print(0, 0, KEYS[config.key] + ' ' + x.scale.toLowerCase(), 1);
    right(RHYTHMS[config.rhythm][0], 0);
    print(0, 10, fit(config.pasted ? x.chords : 'Click wheel to paste', 128), 1);
    /* the notes, as in a clip */
    const top = 21, high = 30, lo = Math.min(...seq.notes.map(n => n[2])), hi = Math.max(...seq.notes.map(n => n[2]));
    for (const [from, to, n] of seq.notes) {
        const a = Math.floor(from * 128 / seq.len), b = Math.floor(to * 128 / seq.len);
        fill_rect(a, top + Math.round((hi - n) * (high - 2) / Math.max(1, hi - lo)), Math.max(1, b - a - 1), 2, 1);
    }
    if (tick >= 0) fill_rect(Math.min(127, Math.floor(tick * 128 / seq.len)), top - 1, 1, high + 2, 1);
    const low = 55, bar = Math.floor(tick / BAR) + 1;
    if (mode === WAIT) print(0, low, 'Get ready...', 1);
    else if (mode === RECORD) print(0, low, 'Pasting ' + Math.max(1, bar) + '/' + seq.len / BAR, 1);
    else if (note && !note.startsWith('Mood')) print(0, low, fit(note, 128), 1);
    else {
        const place = (config.n + 1) + '/' + list.length;
        print(0, low, fit(note || x.moods.join(' '), 124 - text_width(place)), 1);
        right(place, low);
    }
}

/* ---------- Schwung's hooks ---------- */
let ready = false, polledAt = 0, leaving = 0, left = false, turned = [];

globalThis.init = function () {
    told = {}; mode = 0; tick = -1; busy = 0; pressed = 0; paste = null; seen = null; seenAt = 0; onTrack = false; ready = false;
    polledAt = 0; syncAt = 0; leaving = 0; left = false; turned = []; note = ''; problem = ''; sync = ''; drawnAt = 0; dirty = true;
    try { config = JSON.parse(host_read_file(CONFIG)) || {}; } catch (e) { config = {}; }
    config = { key: 0, scale: 0, rhythm: 0, ...config };
    const move = host_get_move_info(), set = move && move.valid && move.rootNote >= 0 ? move.rootNote + ' ' + move.scale : config.set;
    if (set !== config.set) {                        /* another set, or it has a new key: begin in that */
        config.set = set;
        config.key = move.rootNote;
        config.scale = Math.max(0, SCALES.indexOf(move.scale));
    }
    [MODEL, ...MODEL_LOGS].forEach(forget);          /* an old MODEL would be out of date; the logs grew if Move was turned off with this open */
    host_write_file(MODEL_ON, '');
    pack = openPack(PACK);
    if (pack) { filter(config.id); choose(); }
    fetch_('ask', LATEST, REPLY);
};

globalThis.tick = function () {
    const t = Date.now();
    if (!ready) ready = poll();                      /* dsp.so is loaded in the background */
    if (leaving) {
        if (left || (t - leaving < LEAVE_MS && (busy || t - leaving < 60))) { if (!left) poll(); return; }
        left = true;
        host_exit_module();                          /* ends in Schwung's Tools menu... */
        if (typeof shadow_request_exit === 'function') shadow_request_exit();      /* ...so go on to Move */
        return;
    }
    watchSync(t);
    if (ready && t - polledAt >= POLL_MS) { polledAt = t; poll(); }
    if (t - seenAt >= (paste ? 20 : 100)) {
        seenAt = t;
        seen = look();
    }
    const move = host_get_move_info();
    if (ready && move && move.selectedTrack >= 0 && !pasting()) tellIfNew('ch', move.selectedTrack);
    if (ready && seen && !pasting()) tellIfNew('origin', seen.origin);
    if (told.ch !== undefined && soundAt && t >= soundAt && seq && !pasting() && !(seen && seen.t.drum_rack === 1)) sound();
    watchPaste(t);
    if (note && t - noteAt > NOTE_MS) { note = ''; dirty = true; }
    if (dirty && t - drawnAt >= DRAW_MS) { drawnAt = t; dirty = false; draw(); }
};

globalThis.onMidiMessageInternal = function (data) {
    if (!data || leaving || (data[0] & 0xF0) !== MidiCC) return;
    const cc = data[1], v = data[2];
    if (cc === MoveBack) {
        if (!v) return;
        if (pasting()) { tell('quiet', 1); paste = null; told.origin = undefined; say('Stopped'); return; }
        leaving = Date.now();
        if (pack) save();
        tell('quiet', 1);
    } else if (cc === MoveMainButton || cc === MoveRec) { if (v) pack ? startPaste() : getPack(); }
    else if (cc >= MoveRow4 && cc <= MoveRow1) { if (v) { onTrack = true; if (paste && !paste.over && MoveRow1 - cc !== paste.track) strayed(); } }      /* sooner than MODEL tells */
    else if (cc === MoveMainKnob) { const d = decodeDelta(v); if (d) turn(-1, d); }
    else if (cc >= MoveKnob1 && cc < MoveKnob1 + 4) {
        const k = cc - MoveKnob1;
        turned[k] = (turned[k] || 0) + Math.sign(decodeDelta(v));
        if (Math.abs(turned[k]) >= 2) { turn(k, Math.sign(turned[k])); turned[k] = 0; }       /* two clicks a step: calmer */
    }
};
globalThis.onMidiMessageExternal = function () {};

globalThis.onUnload = function () {
    if (!left) { letGo(); if (pack) save(); }
    forget(MODEL_ON);
    MODEL_LOGS.forEach(forget);
};
