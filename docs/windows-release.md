# Windows x64 portable build

The **Windows portable piano** workflow builds pushes and pull requests to
`main`. Use a successful [main push](https://github.com/Serpens-HBC672/Audio-Processing-Misc/actions/workflows/windows-portable.yml?query=branch%3Amain+event%3Apush) to download the
**Audio-Processing-Misc-Windows-x64** artifact. Extract the ZIP, optionally
compare the executable's hash to `SHA256SUMS.txt` using PowerShell
`Get-FileHash -Algorithm SHA256 .\Audio-Processing-Misc-Piano-Windows-x64-Portable.exe`,
then run the executable. No separate Python, Node.js, browser, or installer is
needed. This unsigned build may show a Windows publisher warning; verify the
hash from a trusted Actions run before starting it.

```sh
cd desktop
npm ci
npm run dist:win
npm run smoke:win
```

Use a Windows x64 runner for the reproducible build and verification. For a
local Electron developer session, run `npm start` from `desktop/`. Desktop
copies the web app and its local source files into staging, replacing the
documented CDN browser dependencies with pinned npm assets. Packaged audio-track decoding and WAV/MP3
processing and score generation need no external service. The 30 Salamander
Grand Piano MP3 samples are bundled with credits in licenses/Salamander.txt.
The lightweight synthesizer remains selectable. This is a Windows x64 artifact, not an Android APK.

CI checks FFmpeg, Node and Python tests before packaging. It launches the
portable EXE and checks its window and clean exit. In a separate pass, the
pinned Electron runtime loads the packaged `app.asar` with a CI-only driver:
synthetic MP4 (AAC audio plus video) and WAV inputs must produce notes, a
score SVG and valid MusicXML, PNG and PDF signatures. The test driver,
fixture and output-path switch are not part of the distributed application.
These are software smoke tests, not accuracy or device performance benchmarks.
The workflow publishes an Actions artifact, not a GitHub Release.

## MP3 encoder source notice

The ZIP includes `ABOUT.txt` and `licenses/` alongside the executable.
`lamejs-1.2.1.tgz` is an archive of the installed, lockfile-verified
`lamejs` package (LGPL-3.0),
which contains the JavaScript source and upstream build scripts for the MP3
encoder. LAME: https://lame.sourceforge.io/; lamejs upstream:
https://github.com/zhuker/lamejs. To replace the encoder, unpack the portable
EXE with 7-Zip, unpack its embedded x64 app archive to a persistent folder,
replace `resources/app.asar.unpacked/stage/vendor/lame.min.js` with a
compatible build, and start the inner app EXE from that folder.
