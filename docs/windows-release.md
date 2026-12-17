# Windows x64 portable build

Download the Windows x64 portable ZIP and `SHA256SUMS.txt` from
[Releases](https://github.com/Serpens-HBC672/Audio-Processing-Misc/releases/latest).
In PowerShell, run `Get-FileHash -Algorithm SHA256 .\*.zip` and compare the
matching filename and hash with the published checksum. Extract the ZIP and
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
The [Windows workflow](https://github.com/Serpens-HBC672/Audio-Processing-Misc/actions/workflows/windows-portable.yml)
runs on pushes and pull requests to main except changes confined to
`tests/assets/MP4/`. CI retains the Audio-Processing-Misc-Windows-x64 artifact
for 30 days. Release builds use the verified artifact from the tagged commit.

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

## Preparing a release

After both main push workflows pass, create an empty draft for the version
tag with its target set to that exact commit SHA. Push the matching version
tag (for example, `v0.2.0`). The release workflow checks the two runs,
the Actions ZIP digest, Windows smoke result and executable checksum before
attaching the original ZIP, EXE and checksums. It never publishes the draft.
Compare the uploaded digests with the build before publishing. A maintainer
can retry the workflow on the same tag if the draft is still empty.
