"""Print local MusicXML through an external engraver. No transcription or inference."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

if __package__:
    from . import engraving, musescore
else:
    import engraving, musescore


def verovio_pdf(xml, dest):
    try:
        import verovio
        from playwright.sync_api import sync_playwright
    except ImportError:
        raise ValueError("Install tools/requirements-verovio.txt and run python -m playwright install chromium") from None
    toolkit = verovio.toolkit()
    toolkit.setOptions(dict(inputFrom="musicxml", svgViewBox=True, footer="none",
                            adjustPageHeight=False, spacingLinear=.27, spacingBraceGroup=15,
                            spacingStaff=15, spacingSystem=10, pageMarginLeft=100,
                            pageMarginRight=100, pageMarginTop=100, pageMarginBottom=100))
    if not toolkit.loadData(xml.read_text(encoding="utf-8")) or toolkit.getPageCount() < 1:
        raise ValueError("Cannot engrave this MusicXML")
    pages = []
    for i in range(1, toolkit.getPageCount()+1):
        svg = toolkit.renderToSVG(i)
        root = ET.fromstring(svg)
        for g in root.iter():
            if "octave" in g.get("class", "").split() and not len(g):
                raise ValueError("Unresolved octave line in SVG. Use MuseScore for this score.")
        pages.append("<section>" + svg[svg.index("<svg"):] + "</section>")
    html = """<!doctype html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:">
    <style>@page{size:A4;margin:0}body{margin:0}section{break-after:page;height:296.95mm;width:210mm}
    section>svg{height:100%;width:100%;display:block}section:last-child{break-after:auto}
    .pgHead text,.pgHead tspan{font-family:"Noto Serif CJK JP",serif!important}</style>"""
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("PIANO_CHROME") or shutil.which("google-chrome"))
        page = browser.new_page()
        page.route("**/*", lambda route: route.abort())
        page.set_content(html + "".join(pages))
        page.evaluate("""async () => {
            for (const node of document.querySelectorAll('svg tspan')) {
                if (/[\u3000-\u9fff]/.test(node.textContent))
                    node.style.setProperty('font-family', 'Noto Serif CJK JP, serif', 'important')
            }
            const headers = document.querySelectorAll('section:first-child .pgHead text')
            if (headers.length >= 2 && headers[0].getBBox().y < headers[1].getBBox().y)
                headers[0].style.transform = 'translateY(-75px)'
            await document.fonts.ready
        }""")
        page.pdf(path=str(dest), prefer_css_page_size=True, print_background=True)
        browser.close()


def export(args):
    if args.engine not in ("verovio", "musescore"):
        raise ValueError("Unknown PDF engine")
    source = args.input.resolve(strict=True)
    target = (args.out or source.with_suffix(".pdf")).absolute()
    if target.suffix.lower() != ".pdf" or target.exists() or target.is_symlink():
        raise ValueError(f"Choose a new .pdf destination: {target}")
    if args.engine == "verovio" and (args.musescore or args.style or args.install):
        raise ValueError("--musescore, --style and --install require the MuseScore engine")
    style = args.style.resolve(strict=True) if args.style else Path(__file__).resolve().with_name("piano.mss")
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        folder = Path(tmp).resolve()
        xml, pdf = folder / "print.musicxml", folder / "print.pdf"
        engraving.prepare(source, xml, args.title, args.artist, args.literal,
                          studio=args.engine == "musescore")
        if args.engine == "musescore":
            binary = musescore.locate(args.musescore, args.install)
            musescore.export(xml, pdf, binary, style)
        else:
            verovio_pdf(xml, pdf)
        if not pdf.is_file() or pdf.stat().st_size < 100:
            raise ValueError("No valid PDF produced")
        with pdf.open("rb") as stream:
            magic = stream.read(5)
            stream.seek(max(0, pdf.stat().st_size - 1024))
            if magic != b"%PDF-" or b"%%EOF" not in stream.read():
                raise ValueError("Invalid or truncated PDF")
        # The destination must remain untouched if another writer won the race.
        os.link(pdf, target)
    print(target)


def main(argv=None):
    p = argparse.ArgumentParser(prog="piano pdf", description=__doc__)
    p.add_argument("input", type=Path, help="Uncompressed .musicxml or .xml")
    p.add_argument("--out", "-o", type=Path, help="New PDF (default: beside the source)")
    p.add_argument("--engine", choices=["musescore", "verovio"], default=os.getenv("PIANO_PDF_ENGINE", "musescore"))
    p.add_argument("--install", action="store_true", help="Fetch and verify the pinned official Studio build")
    p.add_argument("--musescore", type=Path, help="Explicit absolute path to a Studio executable")
    p.add_argument("--style", type=Path, help="Custom MuseScore .mss print style")
    p.add_argument("--literal", action="store_true", help="Do not normalize chord, voice or octave notation")
    p.add_argument("--title", default="")
    p.add_argument("--artist", default="")
    export(p.parse_args(argv))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, ET.ParseError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error)) from None
