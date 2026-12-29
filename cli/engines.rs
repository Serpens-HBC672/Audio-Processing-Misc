//! Portable MuseScore Studio. No global installation or PATH changes.
#[cfg(any(windows, target_os = "macos"))]
use crate::download::hash;
use crate::download::Asset;
use anyhow::{bail, ensure, Context, Result};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use wait_timeout::ChildExt;

const VERSION: &str = "4.7.8";
fn package() -> Result<Asset> {
    Ok(match (env::consts::OS, env::consts::ARCH) {
        ("linux", "aarch64") => Asset {
            name: "MuseScore-Studio-4.7.8.261202124-aarch64.AppImage",
            bytes: 188664328,
            sha256: "384b02f16147eb1dcdf7f75fd41f6dbee8faaa1cd7aa0d2b9e396e1b6b204eba",
        },
        ("linux", "x86_64") => Asset {
            name: "MuseScore-Studio-4.7.8.261202124-x86_64.AppImage",
            bytes: 192752120,
            sha256: "afd44bd4917225b6ec6e7030ed2e9085250ac5f33e5ff617d7f9cdab7b4d5979",
        },
        ("windows", "x86_64") => Asset {
            name: "MuseScore-Studio-4.7.8.261202124-x86_64.msi",
            bytes: 134897664,
            sha256: "1c0e0b3d25c5ca67aaffef0e6930a04c52e1e2c75c94170902bcff8b33c12dad",
        },
        ("macos", "x86_64" | "aarch64") => Asset {
            name: "MuseScore-Studio-4.7.8.261202124.dmg",
            bytes: 207020503,
            sha256: "9d6f24d9cdf7293a1c6e9c5486e8f281ea18c91bf6794c48bc20ded255e63207",
        },
        _ => bail!("No pinned package for this platform. Set PIANO_MUSESCORE to an absolute path."),
    })
}

pub fn cache() -> Result<PathBuf> {
    let path = if let Some(p) = env::var_os("PIANO_MODELS") {
        PathBuf::from(p).join("tools")
    } else if cfg!(windows) {
        PathBuf::from(env::var_os("LOCALAPPDATA").context("Missing LOCALAPPDATA")?).join("piano")
    } else {
        let home = PathBuf::from(env::var_os("HOME").context("Set HOME or PIANO_MODELS")?);
        if cfg!(target_os = "macos") {
            home.join("Library/Caches/piano")
        } else {
            env::var_os("XDG_CACHE_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".cache"))
                .join("piano")
        }
    };
    // Windows Installer rejects mixed / and \\ separators, even on valid file paths.
    Ok(env::current_dir()?
        .join(path)
        .join("musescore")
        .join(VERSION)
        .components()
        .collect())
}

pub fn execute(cmd: &mut Command) -> Result<()> {
    let mut child = cmd
        .spawn()
        .with_context(|| format!("Cannot launch {:?}", cmd.get_program()))?;
    let Some(status) = child.wait_timeout(Duration::from_secs(300))? else {
        let _ = child.kill();
        let _ = child.wait();
        bail!("Timeout running {:?}", cmd.get_program());
    };
    ensure!(
        status.success(),
        "{:?} exited with {status}",
        cmd.get_program()
    );
    Ok(())
}

#[cfg(target_os = "macos")]
fn extract(package: &Path, dir: &Path) -> Result<()> {
    let mount = tempfile::tempdir()?;
    execute(
        Command::new("/usr/bin/hdiutil")
            .args(["attach", "-readonly", "-nobrowse", "-mountpoint"])
            .arg(mount.path())
            .arg(package),
    )?;
    let result = (|| -> Result<()> {
        let app = fs::read_dir(mount.path())?
            .filter_map(Result::ok)
            .map(|e| e.path())
            .find(|p| p.extension().is_some_and(|ext| ext == "app") && !p.is_symlink())
            .context("No app in DMG")?;
        execute(
            Command::new("/usr/bin/ditto")
                .arg(app)
                .arg(dir.join("Studio.app")),
        )
    })();
    let detach = execute(
        Command::new("/usr/bin/hdiutil")
            .arg("detach")
            .arg(mount.path()),
    );
    if detach.is_err() {
        let _ = mount.keep();
    }
    detach?;
    result
}

#[cfg(windows)]
fn extract(package: &Path, dir: &Path) -> Result<()> {
    let installer = PathBuf::from(env::var_os("SystemRoot").context("SystemRoot")?)
        .join("System32/msiexec.exe");
    use std::os::windows::process::CommandExt;
    // msiexec expects TARGETDIR="path with spaces", not "TARGETDIR=path with spaces".
    ensure!(
        !dir.to_string_lossy().contains('"'),
        "Invalid MSI target directory"
    );
    let mut target = std::ffi::OsString::from("TARGETDIR=\"");
    target.push(dir);
    target.push("\"");
    eprintln!("Extracting Studio into {}", dir.display());
    execute(
        Command::new(installer)
            .arg("/a")
            .arg(package)
            .args(["/qn", "/norestart"])
            .raw_arg(target),
    )
    .context("MSI extraction blocked. Use an installed Studio via PIANO_MUSESCORE.")?;
    Ok(())
}

#[cfg(any(windows, target_os = "macos"))]
fn unpack(archive: &Path, dir: &Path) -> Result<PathBuf> {
    let root = dir.join("portable");
    let rel = if cfg!(windows) {
        "MuseScore 4/bin/MuseScore4.exe"
    } else {
        "Studio.app/Contents/MacOS/mscore"
    };
    ensure!(!root.is_symlink(), "Refusing linked extraction directory");
    if !root.try_exists()? {
        let staging = tempfile::tempdir_in(dir)?;
        extract(archive, staging.path())?;
        fs::write(
            staging.path().join(".exe.sha256"),
            hash(&staging.path().join(rel))?,
        )?;
        fs::rename(staging.path(), &root)?;
    }
    let bin = root.join(rel);
    ensure!(
        hash(&bin)? == fs::read_to_string(root.join(".exe.sha256"))?,
        "Damaged Studio executable. Move {} aside to re-extract.",
        root.display()
    );
    Ok(bin)
}

fn pinned(offline: bool) -> Result<PathBuf> {
    let asset = package()?;
    let dir = cache()?;
    fs::create_dir_all(&dir)?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(".lock"))?;
    lock.try_lock()
        .context("Studio cache busy. Retry when the other download completes.")?;
    let url = format!(
        "https://github.com/musescore/MuseScore/releases/download/v{VERSION}/{}",
        asset.name
    );
    let path = asset.fetch(&dir, &url, offline)?;
    #[cfg(any(windows, target_os = "macos"))]
    return unpack(&path, &dir);
    #[cfg(not(any(windows, target_os = "macos")))]
    Ok(path)
}

fn installed() -> Option<PathBuf> {
    let mut paths = Vec::new();
    if cfg!(windows) {
        for key in ["ProgramFiles", "LOCALAPPDATA"] {
            if let Some(root) = env::var_os(key) {
                for sub in ["", "Programs"] {
                    paths.push(
                        PathBuf::from(&root)
                            .join(sub)
                            .join("MuseScore 4/bin/MuseScore4.exe"),
                    );
                }
            }
        }
    } else if cfg!(target_os = "macos") {
        paths.push(PathBuf::from(
            "/Applications/MuseScore 4.app/Contents/MacOS/mscore",
        ));
        if let Some(home) = env::var_os("HOME") {
            paths.push(
                PathBuf::from(home).join("Applications/MuseScore 4.app/Contents/MacOS/mscore"),
            );
        }
    }
    if let Some(path) = env::var_os("PATH") {
        for dir in env::split_paths(&path).filter(|p| p.is_absolute()) {
            for cmd in ["MuseScore4", "mscore4", "musescore4", "mscore", "musescore"] {
                paths.push(dir.join(format!("{cmd}{}", env::consts::EXE_SUFFIX)));
            }
        }
    }
    paths.into_iter().find(|p| p.is_file())
}

pub fn resolve(explicit: Option<PathBuf>, install: bool, offline: bool) -> Result<PathBuf> {
    if let Some(path) = explicit.or_else(|| env::var_os("PIANO_MUSESCORE").map(PathBuf::from)) {
        ensure!(
            path.is_absolute() && path.is_file(),
            "Expected absolute Studio executable path"
        );
        return Ok(path);
    }
    if !install {
        if let (Ok(dir), Ok(asset)) = (cache(), package()) {
            if dir.join(asset.name).is_file() {
                return pinned(offline);
            }
        }
        if let Some(path) = installed() {
            return Ok(path);
        }
    }
    pinned(offline)
}

#[derive(clap::Subcommand)]
pub enum Engines {
    /// List pinned version and local status. Does not download.
    List,
    /// Download and unpack a verified official build.
    Install {
        #[arg(value_parser=["musescore"])]
        name: String,
    },
    /// Sync the engine to this CLI's pinned release. Does not follow upstream main.
    Update {
        #[arg(value_parser=["musescore"])]
        name: String,
    },
}

pub fn manage(action: Engines) -> Result<()> {
    match action {
        Engines::List => {
            let a = package()?;
            println!(
                "musescore {VERSION} ({} bytes) {}",
                a.bytes,
                cache()?.display()
            );
            println!("Cached package: {}", cache()?.join(a.name).is_file());
            if let Some(bin) = installed() {
                println!("System: {}", bin.display())
            }
        }
        Engines::Install { .. } | Engines::Update { .. } => {
            println!("{}", pinned(false)?.display())
        }
    }
    Ok(())
}

pub fn doctor() -> Result<()> {
    manage(Engines::List)?;
    #[cfg(target_os = "linux")]
    {
        let noto = Command::new("fc-list")
            .args([":lang=ja", "family"])
            .output()
            .ok()
            .is_some_and(|v| String::from_utf8_lossy(&v.stdout).contains("Noto Serif CJK JP"));
        println!("Noto Serif CJK JP: {noto}");
        if !noto {
            eprintln!("For Japanese credits install fonts-noto-cjk.")
        }
        if env::var_os("DISPLAY").is_none() {
            println!("Headless: install xvfb and xauth for X11 emulation.");
        }
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        #[cfg(windows)]
        let dirs = [
            env::var_os("SystemRoot").map(|p| PathBuf::from(p).join("Fonts")),
            env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("Microsoft/Windows/Fonts")),
        ];
        #[cfg(target_os = "macos")]
        let dirs = [
            Some(PathBuf::from("/Library/Fonts")),
            Some(PathBuf::from("/System/Library/Fonts")),
            env::var_os("HOME").map(|p| PathBuf::from(p).join("Library/Fonts")),
        ];
        let found = dirs
            .into_iter()
            .flatten()
            .filter_map(|path| fs::read_dir(path).ok())
            .flatten()
            .flatten()
            .any(|entry| {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                ["notoserifcjk", "notoserifjp", "yumin", "meiryo", "msgothic", "ヒラギノ"]
                    .iter().any(|prefix| name.starts_with(*prefix))
            });
        println!("Common Japanese font file detected: {found}");
        if !found {
            eprintln!("For Japanese credits check Noto Serif CJK JP or a compatible font.");
        }
    }
    println!("Offline Studio: {}", resolve(None, false, true)?.display());
    Ok(())
}

pub fn render(bin: &Path, source: &Path, pdf: &Path, style: &Path) -> Result<()> {
    let mut cmd = Command::new(bin);
    #[cfg(target_os = "linux")]
    {
        if env::var_os("DISPLAY").is_none() && env::var_os("WAYLAND_DISPLAY").is_none() {
            if ["/usr/bin/xvfb-run", "/usr/bin/xauth"]
                .iter()
                .all(|p| Path::new(p).is_file())
            {
                cmd = Command::new("/usr/bin/xvfb-run");
                cmd.arg("-a").arg(bin).env("QT_QPA_PLATFORM", "xcb");
            } else {
                cmd.env("QT_QPA_PLATFORM", "offscreen");
            }
            cmd.env("LIBGL_ALWAYS_SOFTWARE", "1")
                .env("QT_QUICK_BACKEND", "software");
        }
        if bin.extension().is_some_and(|x| x == "AppImage") {
            cmd.env("APPIMAGE_EXTRACT_AND_RUN", "1");
        }
    }
    eprintln!("MuseScore Studio: {}", bin.display());
    execute(
        cmd.current_dir(source.parent().unwrap())
            .arg("-S")
            .arg(style)
            .arg("-o")
            .arg(pdf)
            .arg(source),
    )
}
