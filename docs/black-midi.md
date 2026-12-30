# Black MIDI

Run from the repository root with current stable Rust, FFmpeg (libx264 and AAC) and the included Salamander samples.

```sh
cargo build --release --locked
target/release/piano black-midi "tests/assets/MIDI/Opus - Pi - 3.14 Million Notes - Black MIDI - TSMB2.midi" --keys 128 -o Pi.mp4
```

This dedicated command renders a 1920×1080 60 fps MP4 with a two-second lead and a one-second tail. No models, hand reduction or particles. Existing output files are never overwritten. Other commands do not enable these settings.

* The default view is MIDI 0–127. Use `--keys 88` for A0–C8, or specify a count and starting MIDI pitch, e.g. `--keys 61 --first 36`. Notes outside the view remain audible.
* Active track/channel pairs in track order and then channel order get stable colors. The first 16 hues follow the [Piano From Above defaults](https://github.com/brian-pantano/PianoFromAbove/blob/master/PianoFromAbove/Config.cpp). Later banks shift 11 degrees each. This is an approximation of the visual style. Override the first colors with `--palette 22AAFF,FF8833,FF4499`. Note visibility is independent of velocity.
* Intended for piano SMF 0/1 with PPQ timing up to 15 minutes. Uses tempo changes, pitch, velocity and FIFO note-off pairing per track/channel. Unmatched releases are counted and ignored. Missing releases use one tick. Program changes, bends, controller automation and pedal events are ignored. The isolated piano mix uses nonlinear velocity, short releases for quiet notes, resampling beyond the 88-key library and global peak normalization. Memory grows with duration and note count.

Dense patterns can flash rapidly. Avoid watching if sensitive to flashing imagery.
