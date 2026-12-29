"""Inspect and rasterize the ChoQMay fixture. Review all pages in the run artifact."""
from pathlib import Path
import subprocess
import sys
import unicodedata

import fitz


def inspect(path):
    studio = path.stem == "Studio"
    with fitz.open(path) as doc:
        print(path, len(doc), "pages")
        text = "".join(page.get_text() for page in doc)
        first = unicodedata.normalize("NFKC", "".join(doc[0].get_text().split()))
        print("Header", repr(first[:60]))
        for page in doc:
            pix = page.get_pixmap(matrix=fitz.Matrix(2.5, 2.5), colorspace=fitz.csGRAY)
            pix.save(path.with_name(f"{path.stem}-{page.number+1:02}.png"))
            assert 594 < page.rect.width < 596 and 841 < page.rect.height < 843
            assert pix.samples.count(255) < pix.width * pix.height * .99, "Nearly blank page"
        fonts = subprocess.check_output(["pdffonts", str(path)], text=True).splitlines()[2:]
        assert any("NotoSerifCJKjp" in f and f.split()[-5] == "yes" for f in fonts)
        music = "Leland" if studio else "Leipzig"
        assert any(music in f and f.split()[-5] == "yes" for f in fonts)
        assert text.count("add11" if studio else "(11)") == 20
        assert "(11)(add11)" not in text
        assert all(label in first.replace("\u200b", "") for label in ("貴方の恋人になりたい", "チョーキューメイ"))


if __name__ == "__main__":
    for filename in sys.argv[1:]:
        inspect(Path(filename))
