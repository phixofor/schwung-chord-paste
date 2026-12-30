/* node tests/test.mjs sim.wasm path/to/schwung/src/ pack.zip
 * The real ui.js + the real dsp + a model of Move + the real chords, as released by their author. */
import fs from 'fs'; import assert from 'assert'; import os from 'os'; import zlib from 'zlib';
const [, , WASM, R, ZIP] = process.argv, FR = 128 / 44.1, HOME = '/data/UserData/schwung/modules/tools/chord-paste/';
const mod = new WebAssembly.Module(fs.readFileSync(WASM)), imports = {};
for (const i of WebAssembly.Module.imports(mod)) (imports[i.module] ??= {})[i.name] = () => 0;
const W = new WebAssembly.Instance(mod, imports).exports; W._initialize?.();
const get = (w, i = 0) => W.get(w, i), put = (w, v) => W.put_(w, v), mem = () => new Uint8Array(W.memory.buffer, W.mem(), 16384);
const zip = fs.readFileSync(ZIP);

/* ---------- Schwung ---------- */
let setKey = [9, 'Minor'], T, files, said, shown, exits, mode, drum, ts, extraClips, web, asked, json, blind, lines, loops;
Date.now = () => Math.floor(T);
globalThis.files_ = {
    open: f => { const d = files[f]; if (!d) return null; let at = 0; return {
        seek(o, w) { at = w === 2 ? d.length + o : o; }, tell: () => at, close() {},
        read(b, p, n) { const k = Math.min(n, d.length - at); new Uint8Array(b, p, k).set(d.subarray(at, at + k)); at += k; return k; } }; },
    remove(f) { delete files[f]; }, rename(a, b) { files[b] = files[a]; delete files[a]; }
};
const model = () => {
    if (blind) return null;
    const slots = extraClips.map((s, i) => ({ slot: s, id: 100 + i, region: [0, 4], loop: [0, 4], loop_on: 1 })), here = get(2);
    if (here) slots.push({ slot: 7, id: 7, region: [0, get(4)], loop: [0, get(4)], loop_on: 1 });
    const none = { mode: 2, playing_slot: -1, start_beats: 0, drum_rack: 0, slots: [] };
    return '{"master_db":-inf,' + JSON.stringify({ valid: 1, ts, selected_track: get(15), tracks: [0, 1, 2, 3].map(i => i !== get(15) ? (loops[i] ? { mode: 1, playing_slot: 0, start_beats: loops[i][1], drum_rack: 0, slots: [{ slot: 0, id: 50 + i, region: [0, loops[i][0]], loop: [0, loops[i][0]], loop_on: 1 }] } : none) :
        { mode: here ? 1 : extraClips.length ? 1 : 2, playing_slot: here ? 7 : extraClips.length ? extraClips[0] : -1, start_beats: here ? get(3) : 0, drum_rack: drum, slots }) }).slice(1);
};
Object.assign(globalThis, {
    clear_screen() { lines = []; }, print(x, y, s) { assert(typeof s === 'string' && !/undefined|NaN|null/.test(s), 'prints ' + s); assert(x >= 0 && x + s.length * 6 <= 129, 'off screen: ' + s); lines.push([y, x, s]); shown = lines.map(l => l[2]).join('|'); },
    text_width: s => s.length * 6, fill_rect(x, y, w, h) { assert([x, y, w, h].every(Number.isInteger) && x >= 0 && y >= 0 && w > 0 && x + w <= 128 && y + h <= 54, 'off screen ' + [x, y, w, h]); },
    host_read_file(f) { if (f.endsWith('move_model.json')) return files['/data/UserData/schwung/move_model_on'] === undefined ? null : json; const d = files[f]; return d === undefined ? null : Buffer.from(d).toString(); },
    host_write_file(f, s) { files[f] = Buffer.from(s); return true; }, host_exit_module() { exits++; onUnload(); }, shadow_request_exit() {}, host_send_screenreader(t) { said.push(t); },
    host_announce_screenreader(t) { said.push(t); }, shadow_get_display_mode: () => 1, shadow_get_move_ui_mode: () => mode, host_get_move_info: () => ({ valid: true, rootNote: setKey[0], scale: setKey[1], selectedTrack: get(15) }),
    host_module_set_param_blocking(k, v) { assert.equal(typeof v, 'string'); const b = new TextEncoder().encode(k + '\0' + v + '\0'); assert(b.length < 16384); mem().set(b); W.param(); return true; },
    host_module_get_param(k) { mem().set(new TextEncoder().encode(k + '\0')); const n = W.ask(); return new TextDecoder().decode(mem().slice(0, n)); }, move_midi_inject_to_move(p) { W.inj(...p); },
    /* curl in the background: the file grows, and nobody says when it is done */
    host_http_download_background(url, to) {
        assert(to.startsWith(HOME)); asked.push(url);
        const r = url === 'https://api.github.com/repos/ldrolez/free-midi-chords/releases/latest' ? web.latest : web.zip;
        if (r) for (const k of [.1, .5, .97, 1]) setTimeout_(400 * k, () => { files[to] = Buffer.from(r).subarray(0, Math.floor(r.length * k)); });
    }
});
let timers = []; const setTimeout_ = (ms, f) => timers.push([T + ms, f]);
const latest = tag => JSON.stringify({ tag_name: tag, assets: [{ name: 'free-midi-chords-1.zip', browser_download_url: 'https://github.com/wrong' }, { name: 'free-midi-progressions-1.zip', browser_download_url: 'https://github.com/right' }] });
const src = fs.readFileSync(new URL('../chord-paste/ui.js', import.meta.url), 'utf8'), tmp = os.tmpdir() + '/chp_ui_' + process.pid + '.mjs';
fs.writeFileSync(tmp, src.replaceAll('/data/UserData/schwung/shared/', R + 'shared/').replace("import * as std from 'std';", 'const std = { SEEK_SET: 0, SEEK_END: 2, open: (f, m) => files_.open(f) };').replace("import * as os from 'os';", 'const os = files_;')
    + '\nexport { inflate, openPack, load, midi, RHYTHMS };');
const ui = await import(tmp); fs.unlinkSync(tmp);

/* ---------- playing it ---------- */
let F = 0;
const frame = () => { T += FR; timers = timers.filter(([t, f]) => t > T || f()); if (++F % 7 === 0) json = model(); W.frame_step(); if (exits === 0) tick(); };
const run = ms => { for (let i = 0; i < ms / FR; i++) frame(); }, beats = n => { for (const b = get(1) + n; get(1) < b;) frame(); };
const cc = (n, v) => onMidiMessageInternal([0xB0, n, v]), click = () => { cc(3, 127); cc(3, 0); }, back = () => { cc(51, 127); cc(51, 0); };
const wheel = (d = 1) => cc(14, d > 0 ? d : 128 + d), knob = (k, d = 1) => { for (let i = 0; i < 2 * Math.abs(d); i++) cc(71 + k, d > 0 ? 1 : 127); };
const open = (o = {}) => {
    T = 1e6; files = o.files || { [HOME + 'pack.zip']: zip, [HOME + 'config.json']: Buffer.from('{"tag":"v1","key":9,"scale":2,"rhythm":0,"pasted":1}') };
    said = []; shown = ''; exits = 0; mode = 2; drum = 0; ts = [4, 4]; extraClips = []; asked = []; timers = []; blind = 0; json = null; loops = o.loops || []; files.p = zip; web = o.web || { latest: latest('v1'), zip };
    W.sim_reset(); put(4, o.bpm || 100); put(5, o.track ?? 1); put(2, o.quant ?? 4); put(3, o.countin || 0);
    if (o.play) put(0, 1);
    init(); run(o.wait ?? 600);
};
const config = () => JSON.parse(files[HOME + 'config.json']);
/* what should be in the clip: the chosen file, from Node's own unzip and a plain reading of it */
const right = () => { const c = config(), x = pack.list.find(p => p.id === c.id); return ui.load(pack, x, c.rhythm, c.key); };
const gcd = (a, b) => b ? gcd(b, a % b) : a;
const clip = () => Array.from({ length: get(10) }, (_, i) => [get(11, i), get(12, i), get(13, i)]);
/* Each note is where it was heard: at the same place in the loop that plays. And the clip begins where that loop does. */
const pasted = (loop = 0, origin = 0) => {
    const at = Math.round(get(3) / 4) * 4, bars = right().len / 96; if (loop) assert.equal((at - origin) % gcd(loop, bars), 0, 'the clip starts at ' + at);
    /* a clip that starts a little before the bar has its notes that much later: on the bar all the same */
    const slack = .12, off = get(3) - Math.round(get(3) / 4) * 4; assert(off <= .01 && off > -.2, 'the clip starts at ' + get(3));
    const want = right().notes.map(([a, b, n]) => [a / 96, b / 96, n]).sort((x, y) => x[0] - y[0] || x[2] - y[2]), have = clip().map(([a, b, n]) => [a + off, b + off, n]).sort((x, y) => Math.round((x[0] - y[0]) * 8) || x[2] - y[2]);
    assert.equal(have.length, want.length, 'notes in the clip');
    want.forEach((w, i) => { const h = have[i]; assert.equal(h[2], w[2]); assert(h[0] - w[0] >= -.01 && h[0] - w[0] < slack, 'starts at ' + h[0] + ', not ' + w[0]); assert(Math.abs(h[1] - w[1]) < .45 && h[1] <= w[1] + .05, 'ends at ' + h[1] + ', not ' + w[1]); });
    assert.equal(get(4), right().len / 96, 'length'); assert.equal(get(5), 0, 'still recording'); assert.equal(get(14), 0, 'notes left on'); assert.equal(get(8), 0, 'wrong track'); assert.equal(get(6), 2, 'presses of Record');
};
const until_ = f => { for (let i = 0; i < 90000 && !f(); i++) frame(); };
const finish = () => { for (let i = 0; i < 60000 && !/^(Pasted|Got|No clip|Move didn't|Stopped)/.test(said.at(-1)); i++) frame(); };
let n = 0, bad = 0; const t = (name, f) => { try { f(); n++; console.log('ok  ', name); } catch (e) { bad++; console.log('FAIL', name, '|', e.message.split('\n')[0], process.env.V ? e.stack : ''); } };

files = { p: zip };
const pack = ui.openPack('p');

t('the pack: every progression in 12 keys and 5 rhythms, and a file Node unzips the same way', () => {
    assert(pack.list.length >= 195, pack.list.length + ' progressions'); let k = 0;
    for (const x of pack.list) for (let i = 0; i < 60; i++) { const w = x.at[i]; assert(w, x.id + ' lacks ' + i); if (++k % 23) continue;
        const from = w[0] + 30 + zip.readUInt16LE(w[0] + 26) + zip.readUInt16LE(w[0] + 28), raw = zip.subarray(from, from + w[1]); assert.deepEqual(Buffer.from(ui.inflate(raw)), zlib.inflateRawSync(raw)); }
});
t('inflate: stored, fixed and dynamic blocks', () => { for (const s of ['', 'a', 'abcabcabcabc'.repeat(90), Array.from({ length: 9000 }, (_, i) => String.fromCharCode(32 + i * i % 90)).join('')]) for (const o of [{ level: 0 }, { strategy: zlib.constants.Z_FIXED }, { level: 9 }]) { const b = Buffer.from(s); assert.deepEqual(Buffer.from(ui.inflate(zlib.deflateRawSync(b, o))), b); } });
t('every progression is sane: whole bars, 1 to 16, playable notes, in the key it says', () => { for (const x of pack.list) for (let r = 0; r < 5; r++) { const s = ui.load(pack, x, r, 9); assert(s.len % 384 === 0 && s.len >= 384 && s.len <= 16 * 384, x.id + ' ' + s.len); assert(s.notes.length && s.notes.length <= 128, x.id + ' ' + s.notes.length); for (const [a, b, m, v] of s.notes) assert(a >= 0 && b > a && b <= s.len && m > 20 && m < 100 && v > 0, x.id); } const am = pack.list.find(x => x.id.startsWith('Minor/i VI III VII - ')), s = ui.load(pack, am, 0, 9); assert.deepEqual([...new Set(s.notes.filter(q => q[0] === 0).map(q => q[2] % 12))].sort((a, b) => a - b), [0, 4, 9]); });
t('first time: fetches the latest release from the original repo and is ready', () => { open({ files: {}, wait: 100 }); assert(/Getting/.test(shown), shown); run(2500); assert.deepEqual(asked, ['https://api.github.com/repos/ldrolez/free-midi-chords/releases/latest', 'https://github.com/right']); assert(/A minor/.test(shown), shown); assert.equal(config().tag, 'v1'); assert(!files[HOME + 'next.zip']); assert(get(9) > 0, 'silent'); });
t('nothing fetched the first time, whatever the reason: says so, a click tries again', () => { for (const w of [{ latest: '{"message":"API rate limit exceeded"}' }, { latest: latest('v1'), zip: Buffer.from('not a zip') }, {}]) { open({ files: {}, web: w, wait: 200 }); assert(/Getting/.test(shown)); run(66000); assert(/Failed/.test(shown), shown); } web = { latest: latest('v1'), zip }; click(); run(2500); assert(/A minor/.test(shown), shown); });
t('no Wi-Fi later: works with what it has', () => { open({ web: {} }); assert(/A minor/.test(shown), shown); });
t('a new release is fetched, and the same progression stays chosen; a broken one is not used', () => { open(); wheel(5); run(100); const id = shown.split('|')[2]; back(); run(600); const keep = files; open({ files: keep, web: { latest: latest('v2'), zip }, wait: 2000 }); assert.equal(config().tag, 'v2'); assert.equal(shown.split('|')[2], id); open({ files: keep, web: { latest: latest('v3'), zip: zip.subarray(0, 9999) }, wait: 70000 }); assert.equal(config().tag, 'v2'); assert(/A minor/.test(shown)); });
t('Move stopped: each turn is heard once, on the selected track, and ends by itself', () => { open({ track: 2 }); assert(get(9) >= 3); assert.equal(get(8), 0); run(30000); assert.equal(get(14), 0); const s = get(9); wheel(); run(300); assert(get(9) > s); assert(get(14) >= 3); assert.equal(get(6) + get(7), 0); });
t('Move playing: follows its bars, and a turn is heard at once in the same place', () => { open({ play: 1 }); beats(9); const a = [...Array(128).keys()].filter(k => get(16, k)); wheel(3); run(200); const b = [...Array(128).keys()].filter(k => get(16, k)), at = get(1), s = right.length; assert(a.length >= 3 && b.length >= 3); back(); run(300); const c = config(), q = ui.load(pack, pack.list.find(p => p.id === c.id), 0, 9), tk = at * 96 % q.len; assert.deepEqual(b, q.notes.filter(m => tk >= m[0] && tk < m[1]).map(m => m[2]).sort((x, y) => x - y)); });
t('spinning the wheel fast makes one sound, not twenty', () => { open({ play: 1 }); const s = get(9); for (let i = 0; i < 20; i++) { wheel(); run(20); } run(250); assert(get(9) - s <= 6, get(9) - s + ' notes'); });
for (const o of [{}, { countin: 1 }, { quant: 0 }, { quant: 1 }, { quant: 8 }, { quant: 32 }, { quant: .25 }, { bpm: 60 }, { bpm: 174 }, { bpm: 174, quant: 0 }, { loops: [[16, 0]] }, { loops: [[16, 8]] }, { loops: [[32, 4]] }, { loops: [[4, 4], null, [8, 12]] }, { loops: [[16, 4]], quant: 0 }, { loops: [[5, 0]] }])
    t('paste while playing ' + JSON.stringify(o), () => { for (const w of [0, .1, 1.7, 3.6, 3.9, 3.97]) { open({ play: 1, ...o }); beats(16 + w - get(1) % 4); click(); finish(); const r = right(); assert.equal(said.at(-1), 'Pasted: ' + r.len / 384 + ' bars', 'at ' + w); const l = (o.loops || []).filter(x => x && x[0] % 4 === 0).sort((a, b) => b[0] - a[0])[0]; pasted(l?.[0], l?.[1]); assert.equal(get(7), 0); assert.equal(get(0), 1); run(4000); assert.equal(get(14), 0); } });
t('a long loop is not waited for: starts at the next place where the chords fit', () => { for (const [loop, origin, r] of [[64, 0, 0], [64, 4, 1], [32, 8, 0], [4, 0, 0], [8, 4, 0], [12, 0, 0]]) for (const w of [1, 7, 13]) { open({ play: 1, loops: [[loop, origin]] }); knob(3, r); run(200); beats(20 + w - get(1) % 4); const from = get(1); click(); finish(); pasted(loop, origin); const fit = gcd(loop, right().len / 96); assert(get(3) - from <= fit + .5, loop + ': waited ' + (get(3) - from) + ' beats, not ' + fit); } });
t('two loops of different lengths: in step with both', () => { for (const [a, b] of [[24, 16], [20, 16], [28, 16], [12, 8], [8, 12]]) for (const w of [1, 5, 9, 13]) { open({ play: 1, loops: [[a, 0], null, [b, 0]] }); beats(20 + w - get(1) % 4); click(); finish(); pasted(a); pasted(b); } });
t('paste while stopped: starts Move itself', () => { for (const c of [0, 1]) { open({ countin: c }); run(9000); click(); finish(); assert(/^Pasted/.test(said.at(-1)), said.at(-1)); pasted(); assert.equal(get(7), 1); } });
t('paste right after turning the wheel takes the new one', () => { open({ play: 1 }); wheel(7); click(); finish(); pasted(); });
t('every rhythm, and progressions of all lengths', () => { const seen = new Set(); for (let r = 0; r < 5; r++) for (const x of pack.list) { const len = ui.load(pack, x, r, 9).len, id = r + ':' + len; if (seen.has(id)) continue; seen.add(id); open({ play: 1, bpm: 170, files: { [HOME + 'pack.zip']: zip, [HOME + 'config.json']: Buffer.from(JSON.stringify({ tag: 'v1', key: 9, scale: 0, rhythm: r, set: '9 Minor', id: x.id, pasted: 1 })) } }); assert.equal(config().id, x.id); click(); finish(); assert(/^Pasted/.test(said.at(-1)), x.id + ' ' + r + ': ' + said.at(-1)); pasted(); } assert(seen.size >= 12, seen.size + ''); });
t('the Record button pastes too, and the wheel does nothing meanwhile', () => { open({ play: 1 }); const id = shown.split('|')[2]; cc(86, 127); cc(86, 0); run(300); wheel(4); knob(1); knob(3); finish(); pasted(); run(100); assert.equal(shown.split('|')[2], id); });
t('after a paste it is quiet until the wheel is turned', () => { open({ play: 1 }); click(); finish(); const s = get(9); run(8000); assert.equal(get(9), s); wheel(); run(300); assert(get(9) > s); });
const refuses = (name, set, text) => t(name, () => { open({ play: 1 }); set(); run(300); click(); run(400); assert.equal(said.at(-1), text); assert(shown.includes(text), shown); assert.equal(get(6), 0, 'pressed Record'); });
refuses('a clip in use is left alone', () => { extraClips = [2]; }, 'Pick an empty clip');
refuses('drum track', () => { drum = 1; }, 'That is a drum track');
refuses('Session view', () => { mode = 1; }, 'Open a track first');
refuses('other time signatures', () => { ts = [3, 4]; }, 'Only in 4/4');
refuses("Schwung can't read the set", () => { blind = 1; }, "Can't see the clips");
t('a drum track is not played', () => { open(); drum = 1; run(200); const s = get(9); wheel(); run(400); assert.equal(get(9), s); });
t('Move does not record: says so, and is quiet', () => { open({ play: 1 }); put(7, 1); click(); finish(); assert.equal(said.at(-1), "Move didn't record"); run(3000); assert.equal(get(14), 0); });
t('Back in a paste stops it, at any moment; Back again leaves', () => { for (const w of [0, 30, 500, 2600, 5000, 9000]) { open({ play: 1 }); click(); run(w); back(); run(400); assert.equal(said.at(-1), 'Stopped'); assert.equal(get(5) + get(19), 0, 'still recording after ' + w); assert.equal(get(14), 0); assert.equal(exits, 0); run(5000); assert.equal(get(5) + get(19), 0, 'recording later'); back(); run(600); assert.equal(exits, 1); } });
t('Play stops Move in a paste: ends, and Record is not pressed again', () => { open({ play: 1 }); click(); beats(6); const r = get(6); W.inj(0x0B, 0xB0, 85, 127); run(2500); assert.equal(said.at(-1), 'Stopped'); assert.equal(get(6), r); assert.equal(get(14), 0); assert.equal(get(0), 0); });
t('Back leaves: nothing rings, files are gone, choice is remembered', () => { for (const play of [0, 1]) { open({ play }); wheel(9); knob(1, 3); knob(3, 2); run(300); back(); run(700); assert.equal(exits, 1); for (let i = 0; i < 50; i++) W.frame_step(); assert.equal(get(14), 0); assert(!Object.keys(files).some(f => f.includes('move_model'))); const c = config(), keep = files; assert.equal(c.key, 0); assert.equal(c.rhythm, 2); open({ files: keep }); assert.equal(config().id, c.id); assert(/C minor/.test(shown), shown); } });
t('closed from outside: nothing rings, Move does not go on recording', () => { for (const w of [-1, 300, 5000]) { open({ play: 1 }); if (w >= 0) { click(); run(w); } exits = 1; onUnload(); W.sim_unload?.(); for (let i = 0; i < 60; i++) W.frame_step(); if (w > 1000) assert.equal(get(5), 0); } });
t('changing track moves the chords there', () => { open({ play: 1, track: 0 }); run(500); put(5, 3); run(1500); assert.equal(get(8) > 0 && get(8) < 12, true, get(8) + ''); const w = get(8); run(6000); assert.equal(get(8), w); });
t('all the knobs, all the way round, both ways', () => { open(); for (const k of [0, 1, 2, 3]) for (const d of [1, -1]) for (let i = 0; i < 30; i++) { knob(k, d); run(70); assert(/\d+\/\d+/.test(shown), shown); wheel(d); run(70); } });
t('begins in the key of the set, also when the set is another; else in the one chosen', () => { open({ files: { [HOME + 'pack.zip']: zip } }); assert(/^A minor/.test(shown), shown); knob(1, 3); run(200); assert(/^C minor/.test(shown), shown); back(); run(700); let keep = files; open({ files: keep }); assert(/^C minor/.test(shown), shown); back(); run(700); keep = files; setKey = [6, 'Major']; try { open({ files: keep }); assert(/^F# major/.test(shown), shown); } finally { setKey = [9, 'Minor']; } });
/* the button on Move, or a change that only shows in what Schwung reads of the set */
const track = (n, button) => { if (button) cc(43 - n, 127); put(5, n); };
t('another track in the middle of a paste: stops, and Record is not pressed on that one', () => { for (const button of [1, 0]) for (const w of [40, 700, 2400, 6000, -1]) { open({ play: 1 }); click(); if (w < 0) until_(() => get(19) > 0); else run(w); if (!/^(WAIT|RECORD)$/.test(['', '', 'WAIT', 'RECORD'][+host_module_get_param('state').split(' ')[0]] || 'no')) assert.fail('no paste at ' + w); const r = get(6); track(3, button); run(9000); assert.equal(get(6), r, 'pressed Record at ' + w); assert.equal(get(5) + get(19), 0); assert.equal(get(14), 0); assert.equal(said.at(-1), 'Stopped: other track'); } });
t('another track, and Schwung does not answer at first: stops all the same', () => { const g = host_module_set_param_blocking; open({ play: 1 }); click(); run(700); const r = get(6); let n = 3; globalThis.host_module_set_param_blocking = (k, v) => k === 'drop' && n-- > 0 ? false : g(k, v); try { track(3, 1); run(9000); } finally { globalThis.host_module_set_param_blocking = g; } assert.equal(get(6), r); assert.equal(said.at(-1), 'Stopped: other track'); });
t('the same track again changes nothing; another one after the paste is no fault', () => { open({ play: 1 }); click(); run(700); track(1, 1); finish(); assert(/^Pasted/.test(said.at(-1)), said.at(-1)); open({ play: 1 }); click(); until_(() => get(6) === 2); run(100); track(3, 1); run(3000); assert(!/No clip|Stopped/.test(said.at(-1)), said.at(-1)); });
t('closed from outside when Record is pressed but Move still waits: it does not begin later', () => { for (const o of [{ quant: 32 }, { countin: 1 }]) { open({ play: 1, ...o }); click(); until_(() => get(19) > 0); run(30); exits = 1; onUnload(); for (let i = 0; i < 9000; i++) W.frame_step(); assert.equal(get(5) + get(19), 0, JSON.stringify(o)); } });
/* Schwung goes on saying Session view when a track button is pressed: it doesn't look while a tool is open */
t('opened in Session view: a track button is enough', () => { open({ play: 1 }); mode = 1; click(); run(300); assert.equal(said.at(-1), 'Open a track first'); track(1, 1); run(300); click(); finish(); pasted(); mode = 3; put(6, 0); run(300); click(); run(300); assert.equal(said.at(-1), 'Open a track first'); });
/* Shift + volume + Back: ui.js is gone, without onUnload, and dsp.so runs on */
const aside = ms => { for (let i = 0; i < ms / FR; i++) W.frame_step(); };
t('put aside: goes quiet, and Move does not go on recording', () => { open({ play: 1 }); run(1000); aside(2500); const s = get(9); aside(20000); assert.equal(get(9), s); assert.equal(get(14), 0); for (const begun of [() => get(19) > 0, () => get(5), () => +host_module_get_param('state')[0] === 3]) { open({ play: 1 }); click(); until_(begun); aside(30000); assert.equal(get(5) + get(19), 0); assert.equal(get(14), 0); assert.equal(get(6), 2); } });
t('closed from outside: the choice is remembered, and the logs are gone', () => { open(); wheel(9); knob(1, 3); knob(3, 2); run(300); const id = config().id, now = shown; const L = '/data/UserData/schwung/'; for (const l of ['move_model.log', 'phase_model.log']) files[L + l] = 'x'; onUnload(); assert(!Object.keys(files).some(f => f.endsWith('.log'))); const keep = files; open({ files: keep }); assert.equal(shown, now); assert.notEqual(config().id, id); });
t('2000 random events: nothing rings or records afterwards', () => { let s = 11; const r = k => { s = s + 0x6D2B79F5 | 0; let x = Math.imul(s ^ s >>> 15, 1 | s); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) % k; }; open({ play: 1, bpm: 170 });
    for (let i = 0; i < 2000; i++) { const a = r(10); if (a < 4) wheel(r(2) ? 1 : -1); else if (a < 6) knob(r(4), r(2) ? 1 : -1); else if (a === 6) click(); else if (a === 7 && r(4) === 0) W.inj(0x0B, 0xB0, 85, 127); else if (a === 8 && r(3) === 0) put(6, 0); else if (a === 9 && r(6) === 0) track(r(4), 1); run(r(400)); }
    finish(); back(); run(300); if (!exits) { back(); run(700); } assert.equal(exits, 1); for (let i = 0; i < 80; i++) W.frame_step(); assert.equal(get(14), 0); assert.equal(get(5) + get(19), 0); });
console.log(n, 'passed', bad, 'failed'); process.exit(bad ? 1 : 0);
