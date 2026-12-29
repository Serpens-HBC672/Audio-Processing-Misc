//! Download a pinned upstream artifact into a private cache. Caller holds the cache lock.
use anyhow::{bail, ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

pub struct Asset {
    pub name: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
}

pub fn hash(path: &Path) -> Result<String> {
    ensure!(
        fs::symlink_metadata(path)?.is_file(),
        "Expected a regular file: {}",
        path.display()
    );
    let mut digest = Sha256::new();
    io::copy(&mut File::open(path)?, &mut digest)?;
    Ok(format!("{:x}", digest.finalize()))
}

impl Asset {
    pub fn verify(&self, path: &Path) -> Result<()> {
        ensure!(
            path.metadata()?.len() == self.bytes && hash(path)? == self.sha256,
            "Bad size or SHA-256 for {}. Move the damaged file out of the cache before retrying.",
            path.display()
        );
        Ok(())
    }

    fn transfer(&self, agent: &ureq::Agent, url: &str, partial: &Path) -> Result<()> {
        let mut offset = 0;
        if partial.try_exists()? {
            let info = fs::symlink_metadata(partial)?;
            ensure!(info.is_file(), "Invalid partial file");
            offset = info.len();
            ensure!(offset <= self.bytes, "Oversized partial file");
        } else {
            File::create_new(partial)?;
        }
        if offset == self.bytes {
            return Ok(());
        }
        let mut request = agent.get(url).set("Accept-Encoding", "identity");
        if offset > 0 {
            eprintln!("Resuming {} at byte {offset}", self.name);
            request = request.set("Range", &format!("bytes={offset}-"));
        }
        let response = request.call().context("Studio download failed")?;
        ensure!(
            response.get_url().starts_with("https://"),
            "Insecure redirect"
        );
        match response.status() {
            200 => offset = 0, // Some CDNs ignore Range. Never append a full response.
            206 => {
                let expected = format!("bytes {offset}-{}/{}", self.bytes - 1, self.bytes);
                ensure!(
                    response.header("Content-Range") == Some(expected.as_str()),
                    "Unexpected download range"
                );
            }
            code => bail!("Unexpected HTTP {code}"),
        }
        if let Some(length) = response.header("Content-Length") {
            ensure!(
                length.parse::<u64>()? == self.bytes - offset,
                "Unexpected package length"
            );
        }
        self.copy(partial, offset, response.into_reader())
    }

    fn copy(&self, path: &Path, offset: u64, mut src: impl Read) -> Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .truncate(offset == 0)
            .append(offset != 0)
            .open(path)?;
        let mut done = offset;
        let mut buffer = [0u8; 65536];
        while done < self.bytes {
            let n = src.read(&mut buffer)?;
            ensure!(n != 0, "Interrupted at {done}/{}", self.bytes);
            ensure!(
                n as u64 <= self.bytes - done,
                "Package larger than expected"
            );
            file.write_all(&buffer[..n])?;
            let last = done;
            done += n as u64;
            if done * 20 / self.bytes > last * 20 / self.bytes {
                eprintln!(
                    "{}: {}% ({done}/{} bytes)",
                    self.name,
                    done * 100 / self.bytes,
                    self.bytes
                );
            }
        }
        file.sync_all()?;
        Ok(())
    }

    pub fn fetch(&self, dir: &Path, url: &str, offline: bool) -> Result<PathBuf> {
        let target = dir.join(self.name);
        if target.try_exists()? {
            self.verify(&target)?;
            return Ok(target);
        }
        ensure!(
            !offline,
            "No cached Studio package. Run piano engines install musescore online first."
        );
        let part = dir.join(format!("{}.part", self.name));
        ensure!(
            !part.is_symlink() && !target.is_symlink(),
            "Refusing a symlink in cache"
        );
        let agent = ureq::AgentBuilder::new()
            .https_only(true)
            .timeout_connect(Duration::from_secs(25))
            .timeout_read(Duration::from_secs(90))
            .user_agent("piano-cli/0.3")
            .build();
        eprintln!("Downloading {url}");
        for attempt in 0..3 {
            if let Err(e) = self.transfer(&agent, url, &part) {
                if attempt == 2 {
                    return Err(e);
                }
                eprintln!("{e:#}. Retrying...");
                std::thread::sleep(Duration::from_secs(1 << attempt));
                continue;
            }
            if let Err(e) = self.verify(&part) {
                // A stale prefix must not poison the next retry.
                fs::remove_file(&part)?;
                if attempt == 2 {
                    return Err(e);
                }
                eprintln!("SHA-256 mismatch. Restarting from byte zero.");
                continue;
            }
            #[cfg(unix)]
            if self.name.ends_with(".AppImage") {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&part, fs::Permissions::from_mode(0o755))?;
            }
            fs::rename(&part, &target)?;
            eprintln!("SHA-256 verified: {}", target.display());
            return Ok(target);
        }
        bail!("Cannot fetch {}", self.name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn interrupted_restart_resume_and_reject_corrupt() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("test");
        let artifact = Asset {
            name: "test",
            bytes: 3,
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        };
        File::create_new(&file)?;
        assert!(artifact.copy(&file, 0, &b"a"[..]).is_err());
        artifact.copy(&file, 1, &b"bc"[..])?;
        artifact.verify(&file)?;
        artifact.copy(&file, 0, &b"bad"[..])?;
        assert!(artifact.fetch(dir.path(), "", true).is_err());
        assert_eq!(fs::read(&file)?, b"bad");
        Ok(())
    }
}
