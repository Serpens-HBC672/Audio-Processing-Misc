"""Conservative MusicXML print preparation. The source is never overwritten."""
from collections import Counter
from pathlib import Path
import xml.etree.ElementTree as ET


# Only spell out exact, known display strings. Never guess an ambiguous harmony.
EXTENSIONS = {
    ("minor-seventh", "m7(11)"): (11, 0),
    ("minor-seventh", "m7(9)"): (9, 0),
    ("major-seventh", "M7(9)"): (9, 0),
    ("major", "add9"): (9, 0),
    ("dominant", "7(#9)"): (9, 1),
}


def degrees(root):
    total = 0
    for h in root.iter("harmony"):
        kind = h.find("kind")
        if kind is None or len(h.findall("kind")) != 1 or h.find("degree") is not None:
            continue
        extra = EXTENSIONS.get((kind.text, kind.get("text")))
        if extra is None:
            continue
        index = max(i for i, e in enumerate(h) if e.tag in ("kind", "inversion", "bass"))
        degree = ET.Element("degree", {"print-object": "no"})
        for tag, value in zip(("value", "alter", "type"), (*extra, "add")):
            ET.SubElement(degree, "degree-" + tag).text = str(value)
        h.insert(index + 1, degree)
        total += 1
    return total


def timing(measure):
    """Absolute onsets within this measure, independent of voice serialization."""
    cursor = last = 0
    for elem in measure:
        duration = int(elem.findtext("duration", "0"))
        if elem.tag == "backup":
            cursor -= duration
        elif elem.tag == "forward":
            cursor += duration
        elif elem.tag == "note":
            if elem.find("chord") is None:
                last = cursor
                cursor += duration
            yield elem, last, duration


def events(m):
    return Counter((n.findtext("staff"), start, duration, n.findtext("pitch/step"),
                    n.findtext("pitch/alter"), n.findtext("pitch/octave"),
                    tuple(t.get("type") for t in n.findall("tie")))
                   for n, start, duration in timing(m) if n.find("pitch") is not None)


def simplify_lower_staff(m):
    """Only collapse two plain, full-bar lanes if ALL secondary attacks coincide."""
    children = list(m)
    lane5, lane6 = [[n for n in m.findall("note") if n.findtext("voice") == v] for v in ("5", "6")]
    if not lane5 or not lane6 or len(lane5) < 2:
        return False
    if any(n.findtext("staff") != "2" or n.findtext("voice") not in ("5", "6")
           for n in m.findall("note") if n.findtext("staff") == "2" or n in lane5 + lane6):
        return False
    if any(any(e.tag not in ("pitch", "rest", "voice", "duration", "type", "dot", "stem",
                              "staff", "accidental") for e in n)
           or (n.find("pitch") is None and n.find("rest") is None)
           or (n.find("pitch") is not None and n.get("print-object") == "no")
           for n in lane5 + lane6):
        return False
    i, j = children.index(lane5[0]), children.index(lane6[0])
    if (j != i + len(lane5) + 1 or children[j-1].tag != "backup"
            or children[i:j-1] != lane5 or children[j:j+len(lane6)] != lane6):
        return False
    span = int(children[j-1].findtext("duration"))
    if not all(sum(int(n.findtext("duration")) for n in lane) == span for lane in (lane5, lane6)):
        return False
    primary, secondary = {}, {}
    for n, t, d in timing(m):
        if n.find("pitch") is not None and n in lane5 + lane6:
            key = (t, d, n.findtext("type"), len(n.findall("dot")))
            (primary if n in lane5 else secondary)[key] = n
    if not secondary or not secondary.keys() <= primary.keys():
        return False
    for k, n in secondary.items():
        base = primary[k]
        if (base.findtext("pitch/step"), base.findtext("pitch/octave")) == (
                n.findtext("pitch/step"), n.findtext("pitch/octave")):
            return False
    before = events(m)
    for n in [children[j-1], *lane6]:
        m.remove(n)
    for n in [*lane5, *secondary.values()]:
        if n.find("stem") is not None:
            n.remove(n.find("stem"))
    for k, n in secondary.items():
        n.insert(0, ET.Element("chord"))
        n.find("voice").text = "5"
        m.insert(list(m).index(primary[k]) + 1, n)
    if events(m) != before:
        raise ValueError("Refusing a change to note timing or pitch")
    return True


def octaves(part):
    """Resolve the specific late direction form used by the piano score exporter."""
    count = 0
    measures = part.findall("measure")
    for m in measures:
        for direction in list(m.findall("direction")):
            mark = direction.find("direction-type/octave-shift")
            if (mark is None or mark.get("type") not in ("up", "down")
                    or direction.find("offset") is not None or len(direction.findall("direction-type/*")) != 1):
                continue
            staff = direction.findtext("staff", "1")
            notes = [(n,t) for n,t,_ in timing(m) if n.findtext("staff", "1") == staff]
            if not notes or notes[0][1] != 0 or list(m).index(direction) < list(m).index(notes[-1][0]):
                continue
            cursor = 0
            for e in m:
                if e is direction:
                    break
                if e.tag in ("backup", "forward", "note") and e.find("chord") is None:
                    cursor += (-1 if e.tag == "backup" else 1) * int(e.findtext("duration", "0"))
            if cursor != 0:
                continue
            m.remove(direction)
            m.insert(list(m).index(notes[0][0]), direction)
            count += 1
            if m is measures[-1] and not any(
                    d.findtext("staff", "1") == staff and
                    d.find("direction-type/octave-shift[@type='stop']") is not None
                    for d in m.findall("direction")):
                end = ET.Element("direction")
                ET.SubElement(ET.SubElement(end, "direction-type"), "octave-shift",
                              dict(mark.attrib, type="stop"))
                ET.SubElement(end, "staff").text = staff
                m.insert(list(m).index(notes[-1][0]) + 1, end)
    return count


def header(root, title, artist):
    # Only override credits supplied by the caller. Preserve other metadata.
    for kind, words, size, y in (("title", title, 20, 1500), ("subtitle", artist, 14, 1445)):
        if not words:
            continue
        for e in list(root.findall("credit")):
            if e.get("page", "1") == "1" and e.findtext("credit-type") == kind:
                root.remove(e)
        credit = ET.Element("credit", page="1")
        ET.SubElement(credit, "credit-type").text = kind
        ET.SubElement(credit, "credit-words", {"justify": "center", "valign": "top",
                      "default-x": "600", "default-y": str(y), "font-size": str(size),
                      "font-family": "Noto Serif CJK JP"}).text = words
        root.insert(list(root).index(root.find("part-list")), credit)


def prepare(source, dest, title="", artist="", literal=False, *, studio=True):
    raw = Path(source).read_bytes()
    if len(raw) > 32 * 1024**2 or b"<!ENTITY" in raw.upper():
        raise ValueError("Expected an uncompressed MusicXML file up to 32 MiB without entities")
    root = ET.fromstring(raw)
    if root.tag != "score-partwise" or root.find("part-list") is None or root.find("part/measure") is None:
        raise ValueError("Expected score-partwise MusicXML")
    if root.find(".//image") is not None:
        raise ValueError("External images are not supported")
    header(root, title, artist)
    if studio:
        # Studio 4.7.8 can strip trailing kana (e.g. イ) from the displayed
        # credit during MusicXML import, even while retaining the metadata.
        # A zero-width boundary protects the printed text without adding width.
        for words in root.findall("credit/credit-words"):
            value = words.text or ""
            if value and "\u3040" <= value[-1] <= "\u30ff":
                words.text = value + "\u200b"
    if not literal:
        extra = degrees(root) if studio else 0
        moved = sum(octaves(part) for part in root.findall("part"))
        merged = sum(simplify_lower_staff(m) for m in root.findall("part/measure"))
        print(f"Print copy: {extra} chord extensions, {moved} octave anchors, {merged} combined bars")
    ET.ElementTree(root).write(dest, encoding="utf-8", xml_declaration=True)
