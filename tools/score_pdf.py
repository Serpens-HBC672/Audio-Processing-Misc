"""Local MusicXML → vector PDF with one page per engraved SVG."""
import io
import sys
from pathlib import Path
import verovio
import cairosvg
from pypdf import PdfWriter

source = Path(sys.argv[1])
toolkit = verovio.toolkit()
toolkit.setOptions({"inputFrom": "musicxml", "adjustPageHeight": False, "svgViewBox": True, "footer": "none"})
if not toolkit.loadData(source.read_text(encoding="utf-8")) or toolkit.getPageCount() < 1:
    raise ValueError("Verovio could not engrave this MusicXML")
writer = PdfWriter()
for i in range(1, toolkit.getPageCount() + 1):
    page = cairosvg.svg2pdf(bytestring=toolkit.renderToSVG(i).encode(),
                            output_width=794, output_height=1123)
    writer.append(io.BytesIO(page))
with source.with_suffix(".pdf").open("xb") as out:
    writer.write(out)
