# Windows x64 portable build

The **Windows portable piano** Actions workflow builds the developer branch
`collab/transcription-pipeline`. Open the successful run and download the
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
```

Use a Windows x64 runner for the reproducible build and verification. For a
local Electron developer session, run `npm start` from `desktop/`. Desktop
copies the web app and its local source files into staging, replacing the
documented CDN browser dependencies with pinned npm assets. Packaged audio-track decoding and WAV/MP3
processing and score generation need no external service; the optional
Salamander network piano samples are not bundled, and built-in synth voices
remain available. This is a Windows x64 artifact, not an Android APK.

CI runs the actual packaged executable with synthetic MP4 (AAC audio plus video) and WAV inputs and
checks detected notes, a rendered score SVG, plus the signatures of the PNG
and PDF exported by the application. This is a Windows software smoke test,
not a reference accuracy benchmark or a physical-device performance test.
The collaboration branch workflow does not publish a GitHub Release.

## MP3 encoder source notice

The download includes the unmodified `lamejs-1.2.1.tgz` package (LGPL-3.0),
which contains the JavaScript source and upstream build scripts for the MP3
encoder. LAME: https://lame.sourceforge.io/; lamejs upstream:
https://github.com/zhuker/lamejs. To replace the encoder, unpack the portable
EXE with 7-Zip, unpack its embedded x64 app archive to a persistent folder,
replace `resources/app.asar.unpacked/stage/vendor/lame.min.js` with a
compatible build, and start the inner app EXE from that folder.
