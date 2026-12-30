# Black MIDI

Run from the repository root with current stable Rust, FFmpeg (libx264, AAC and drawtext with DejaVu fonts, optionally libx265) and the included Salamander samples.

```sh
cargo build --release --locked
target/release/piano black-midi "tests/assets/MIDI/Opus - Pi - 3.14 Million Notes - Black MIDI - TSMB2.midi" --keys 128 --title "π   Pi — 3.14 Million Notes" --artist TheSuperMarioBros2 --max-mbps 18 -o Pi.mp4
```

This dedicated command renders a 1920×1080 60 fps MP4 with a 750 ms lead and a one-second tail. No models, hand reduction or particles. Existing output files are never overwritten. Other commands do not enable these settings.

* `--fall-ms 750` sets the time between entering the roll and hitting the key, from 100 to 10000 ms. The mix, keys and statistics share the same strike times. This changes only the lead-in and scroll rate. The sample mixer trims near-silent prefixes before pitch conversion.
* The header shows title, artist, played/total note count and NPS over the last second, including off-screen pitches. Use `--no-header` to hide it and skip the drawtext dependency.
* The default codec is H.264 slow CRF 21. `--codec hevc` uses H.265 medium CRF 24. Optional `--crf` and `--max-mbps` tune quality and rate. Preview a dense section with `--start 171 --seconds 5` (output seconds including the lead-in).
* The default view is MIDI 0–127. Use `--keys 88` for A0–C8, or specify a count and starting MIDI pitch, e.g. `--keys 61 --first 36`. Notes outside the view remain audible.
* Active track/channel pairs in track order and then channel order get stable colors. The first 16 hues follow the [Piano From Above defaults](https://github.com/brian-pantano/PianoFromAbove/blob/master/PianoFromAbove/Config.cpp). Later banks shift 11 degrees each. This is an approximation of the visual style. Override the first colors with `--palette 22AAFF,FF8833,FF4499`. Note visibility is independent of velocity.
* Intended for piano SMF 0/1 with PPQ timing up to 15 minutes. Uses tempo changes, pitch, velocity and FIFO note-off pairing per track/channel. Unmatched releases are counted and ignored. Missing releases use one tick. Program changes, bends, controller automation and pedal events are ignored. The isolated piano mix uses nonlinear velocity, short releases for quiet notes, resampling beyond the 88-key library and global peak normalization. Memory grows with duration and note count.

Dense patterns can flash rapidly. Avoid watching if sensitive to flashing imagery.
