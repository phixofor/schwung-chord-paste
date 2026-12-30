# Chord Paste

A [Schwung](https://github.com/charlesvestal/schwung) tool for Ableton Move. Loop a voice or a beat on one track, turn the wheel through 195 chord progressions, and paste the one that feels right into a clip on another track.

You hear each progression at once, in time with what is playing, on the track you have selected and with its sound. Move itself records the chords, so they end up as normal notes in a normal clip.

> Tried on a real Move, and tested against a simulated one. Back up sets you care about first.

## Install

In Schwung Manager (`http://move.local:7700`), choose **Install Custom Module → From GitHub URL** and paste this repository's address. Then open Chord Paste from Schwung's Tools menu.

Needs Schwung 1.11.0 or newer, and Wi-Fi the first time.

## Controls

| Do this | What happens |
| --- | --- |
| Turn the wheel | Next progression |
| Click the wheel, or Record | Paste it into the selected track |
| Knob 1 | Mood |
| Knob 2 | Key. It starts in the key of your set, and follows when you open another |
| Knob 3 | Major, minor, modal or any |
| Knob 4 | Rhythm |
| Track buttons, Play | Move's own |
| Back | Stops a paste; otherwise leaves |

## Good to know

- **Only empty clips.** Nothing you have made is changed. If the selected track has a clip, pick another track or an empty slot first.
- **Pasting takes as long as the chords last**, because Move records them. It starts at the next place where they fit the loop on your other track: 4 bars of chords wait at most 4 bars, however long the loop is, unless Move's launch quantization is longer. Fewer bars go faster: try another rhythm with knob 4.
- **If Move is stopped**, pasting starts it.
- **Changing track stops a paste.**
- **Leave the volume knob alone during a paste.** A fast turn can make a note or two late.
- **Track 1 must listen to MIDI channel 1**, track 2 to channel 2 and so on, as they do from the start. If you have changed that on Move, the notes don't get there.
- **4/4 only**, on tracks 1 to 4, not on drum tracks.

## The chords

They are [Free MIDI Chords](https://github.com/ldrolez/free-midi-chords) by Ludovic Drolez, MIT licensed and free to use in your music. This repository holds none of them: the module downloads the [latest release](https://github.com/ldrolez/free-midi-chords/releases) from there, and fetches a new one when there is one.

## Build it yourself

You need Node, Python, curl and Schwung's sources.

```sh
pip install ziglang==0.13.0
git clone --depth 1 --branch v1.11.0 https://github.com/charlesvestal/schwung ../schwung
./build.sh ../schwung/src/
```

`build.sh` runs the real module against a simulated Move and the newest chords, then packs `chord-paste-module.tar.gz`.

To release, set `version` in `chord-paste/module.json` and push a tag with the same number, such as `v0.1.0`. GitHub builds, tests, attaches the package and updates `release.json`.

Pasting is the same code in both modules, and a release stops if they differ. So after a change there, push both repositories before the tags. `./tests/same.sh ../schwung-hum-paste` checks it.

## How it works

- `chord-paste/ui.js`: the screen, the controls, the download, and reading MIDI files out of the zip.
- `src/paste.h`: the timing. It presses Move's Record just before the next place where the bars fit the loop, plays them from the top, and presses Record again when all bars have gone by. The same file as in [Hum Paste](https://github.com/phixofor/schwung-hum-paste).
- `tests/`: a model of Move in C, and the tests.

## Credits

[SHMOVE](https://github.com/ClownBaby420/schwung-shmove) by clownbaby showed how a tool can see Move's clips and be tested without one. The header in `src/host/` is from Schwung, © Charles Vestal, MIT (see `src/host/LICENSE-schwung`).

MIT license.
