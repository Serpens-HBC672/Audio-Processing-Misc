#[path = "../cli/engraving.rs"]
mod engraving;

#[test]
fn unchanged_piano_print_semantics() {
    let Some(source) = std::env::var_os("PIANO_TEST_XML") else {
        return;
    };
    let xml = std::fs::read(&source).unwrap();
    let prepared = engraving::prepare(&xml, "", "", false).unwrap();
    let mut python = std::process::Command::new("python");
    let status = python
        .args([
            "-c",
            r#"
import sys
import tempfile
from pathlib import Path
import xml.etree.ElementTree as ET
from tools import engraving
def structure(e):
    return (e.tag, e.attrib, (e.text or '').strip(), [structure(c) for c in e])
with tempfile.TemporaryDirectory() as tmp:
    dest = Path(tmp) / 'expected.xml'
    engraving.prepare(sys.argv[1], dest)
    expected = ET.parse(dest).getroot()
    actual = ET.fromstring(sys.stdin.buffer.read())
    for a,b in zip(actual.findall('.//measure'),expected.findall('.//measure'),strict=True):
        assert engraving.events(a)==engraving.events(b), a.attrib
        assert structure(a)==structure(b), a.attrib
    assert structure(actual)==structure(expected)
"#,
        ])
        .arg(source)
        .stdin(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    use std::io::Write;
    let mut child = status;
    child.stdin.take().unwrap().write_all(&prepared).unwrap();
    assert!(child.wait().unwrap().success());
}
