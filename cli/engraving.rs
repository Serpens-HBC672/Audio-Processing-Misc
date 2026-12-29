//! Print-only transformations, kept in sync with tools/engraving.py.
use anyhow::{ensure, Context, Result};
use std::borrow::Cow;
use xmltree::{Element as E, XMLNode as N};

fn text<'a>(e: &'a E, tag: &str) -> Cow<'a, str> {
    e.get_child(tag).and_then(E::get_text).unwrap_or_default()
}
fn node(name: &str, value: &str) -> E {
    let mut e = E::new(name);
    e.children.push(N::Text(value.into()));
    e
}
fn attr<'a>(e: &'a E, key: &str) -> &'a str {
    e.attributes.get(key).map(String::as_str).unwrap_or("")
}
fn named(n: &N, name: &str) -> bool {
    n.as_element().is_some_and(|e| e.name == name)
}
fn kids(e: &E) -> impl Iterator<Item = &E> {
    e.children.iter().filter_map(N::as_element)
}
fn credit(root: &mut E, kind: &str, words: &str, size: &str, y: &str) {
    if words.is_empty() {
        return;
    }
    root.children.retain(|n| {
        !n.as_element().is_some_and(|e| {
            e.name == "credit"
                && matches!(attr(e, "page"), "" | "1")
                && text(e, "credit-type") == kind
        })
    });
    let mut c = E::new("credit");
    c.attributes.insert("page".into(), "1".into());
    c.children.push(N::Element(node("credit-type", kind)));
    let mut w = node("credit-words", words);
    for (key, value) in [
        ("justify", "center"),
        ("valign", "top"),
        ("default-x", "600"),
        ("default-y", y),
        ("font-size", size),
        ("font-family", "Noto Serif CJK JP"),
    ] {
        w.attributes.insert(key.into(), value.into());
    }
    c.children.push(N::Element(w));
    let pos = root
        .children
        .iter()
        .position(|n| named(n, "part-list"))
        .unwrap();
    root.children.insert(pos, N::Element(c));
}

fn degree(h: &mut E) -> Option<()> {
    if h.get_child("degree").is_some() || kids(h).filter(|e| e.name == "kind").count() != 1 {
        return None;
    }
    let k = h.get_child("kind")?;
    let (value, alter) = match (text(h, "kind").as_ref(), attr(k, "text")) {
        ("minor-seventh", "m7(11)") => ("11", "0"),
        ("minor-seventh", "m7(9)") | ("major-seventh", "M7(9)") | ("major", "add9") => ("9", "0"),
        ("dominant", "7(#9)") => ("9", "1"),
        _ => return None,
    };
    let i = h
        .children
        .iter()
        .rposition(|n| named(n, "kind") || named(n, "inversion") || named(n, "bass"))?;
    let mut d = E::new("degree");
    d.attributes.insert("print-object".into(), "no".into());
    for (tag, s) in [
        ("degree-value", value),
        ("degree-alter", alter),
        ("degree-type", "add"),
    ] {
        d.children.push(N::Element(node(tag, s)));
    }
    h.children.insert(i + 1, N::Element(d));
    Some(())
}

// Cursor immediately before each child. Leave unsupported timing (e.g. fractional divisions) alone.
fn times(m: &E) -> Option<Vec<i64>> {
    let mut t = 0i64;
    let mut result = Vec::new();
    for child in &m.children {
        result.push(t);
        if let Some(e) = child.as_element() {
            if matches!(e.name.as_str(), "note" | "forward" | "backup")
                && e.get_child("chord").is_none()
                && e.get_child("grace").is_none()
            {
                let d = text(e, "duration").parse::<u32>().ok()? as i64;
                t = t.checked_add(if e.name == "backup" { -d } else { d })?;
            }
        }
    }
    Some(result)
}

fn staff(e: &E) -> Cow<'_, str> {
    if e.get_child("staff").is_none() {
        "1".into()
    } else {
        text(e, "staff")
    }
}
fn shift(e: &E) -> Option<&E> {
    e.get_child("direction-type")?.get_child("octave-shift")
}

fn octave(m: &mut E, final_bar: bool) -> usize {
    let Some(t) = times(m) else { return 0 };
    for (i, n) in m.children.iter().enumerate() {
        let Some(dir) = n.as_element() else { continue };
        let Some(mark) = shift(dir) else { continue };
        if t[i] != 0
            || dir.name != "direction"
            || !matches!(attr(mark, "type"), "up" | "down")
            || dir.get_child("offset").is_some()
            || kids(dir)
                .filter(|e| e.name == "direction-type")
                .flat_map(kids)
                .count()
                != 1
        {
            continue;
        }
        let s = staff(dir);
        let mut notes = m
            .children
            .iter()
            .enumerate()
            .filter(|(_, n)| {
                n.as_element()
                    .is_some_and(|e| e.name == "note" && staff(e) == s)
            })
            .map(|(j, _)| j);
        let Some(first) = notes.next() else { continue };
        let last = notes.last().unwrap_or(first);
        if i <= last || t[first] != 0 {
            continue;
        }
        let stop = if final_bar
            && !kids(m)
                .any(|e| staff(e) == s && shift(e).is_some_and(|x| attr(x, "type") == "stop"))
        {
            let mut end = E::new("direction");
            let mut ty = E::new("direction-type");
            let mut close = mark.clone();
            close.attributes.insert("type".into(), "stop".into());
            ty.children.push(N::Element(close));
            end.children.push(N::Element(ty));
            end.children.push(N::Element(node("staff", &s)));
            Some(end)
        } else {
            None
        };
        let d = m.children.remove(i);
        if let Some(end) = stop {
            m.children.insert(last + 1, N::Element(end));
        }
        m.children.insert(first, d);
        return 1;
    }
    0
}

fn no_stem(e: &mut E) {
    e.children.retain(|n| !named(n, "stem"))
}

// Collapse only two contiguous, equal-length lanes with strictly matching attacks.
// Reject ties, tuplets, lyrics, notation, hidden pitches and any independent rhythm.
fn merge(m: &mut E) -> Option<()> {
    let t = times(m)?;
    let mut a = Vec::new();
    let mut b = Vec::new();
    for (i, n) in m.children.iter().enumerate() {
        let Some(e) = n.as_element() else { continue };
        if e.name != "note" {
            continue;
        }
        let v = text(e, "voice");
        if staff(e) != "2" {
            if matches!(v.as_ref(), "5" | "6") {
                return None;
            }
            continue;
        }
        if kids(e).any(|x| {
            !matches!(
                x.name.as_str(),
                "pitch"
                    | "rest"
                    | "voice"
                    | "duration"
                    | "type"
                    | "dot"
                    | "stem"
                    | "staff"
                    | "accidental"
            )
        }) || (e.get_child("pitch").is_none() && e.get_child("rest").is_none())
            || (e.get_child("pitch").is_some() && attr(e, "print-object") == "no")
            || text(e, "duration").parse::<u32>().ok()? == 0
        {
            return None;
        }
        match v.as_ref() {
            "5" => a.push(i),
            "6" => b.push(i),
            _ => return None,
        }
    }
    let start = *a.first()?;
    let second = *b.first()?;
    if a.len() < 2
        || second != start + a.len() + 1
        || *a.last()? + 2 != second
        || *b.last()? + 1 != second + b.len()
        || !named(&m.children[second - 1], "backup")
        || t[start] != t[second]
    {
        return None;
    }
    let get = |i: usize| m.children[i].as_element().unwrap();
    let last = *b.last()?;
    if t[last] + text(get(last), "duration").parse::<i64>().ok()? != t[second - 1] {
        return None;
    }
    let mut pairs = Vec::new();
    for &j in &b {
        let n = get(j);
        let Some(pitch) = n.get_child("pitch") else {
            continue;
        };
        let i = a[a.binary_search_by_key(&t[j], |&idx| t[idx]).ok()?];
        let base = get(i);
        let p = base.get_child("pitch")?;
        let dots = |e: &E| kids(e).filter(|x| x.name == "dot").count();
        if text(base, "duration") != text(n, "duration")
            || text(base, "type") != text(n, "type")
            || dots(base) != dots(n)
            || (text(p, "step") == text(pitch, "step")
                && text(p, "octave") == text(pitch, "octave"))
        {
            return None;
        }
        let mut chord = n.clone();
        no_stem(&mut chord);
        chord.children.insert(0, N::Element(E::new("chord")));
        *chord.get_mut_child("voice")? = node("voice", "5");
        pairs.push((i, chord));
    }
    if pairs.is_empty() {
        return None;
    }
    m.children.drain(second - 1..=last);
    for i in a {
        no_stem(m.children[i].as_mut_element().unwrap())
    }
    for (i, chord) in pairs.into_iter().rev() {
        m.children.insert(i + 1, N::Element(chord));
    }
    Some(())
}

pub fn prepare(data: &[u8], title: &str, artist: &str, literal: bool) -> Result<Vec<u8>> {
    let input = std::str::from_utf8(data).context("Use uncompressed UTF-8 MusicXML")?;
    ensure!(
        !input.contains("<!ENTITY") && !input.contains('\0'),
        "Unsupported XML entities or encoding"
    );
    let mut root = E::parse(data)?;
    ensure!(
        root.name == "score-partwise"
            && root.get_child("part-list").is_some()
            && root
                .get_child("part")
                .and_then(|e| e.get_child("measure"))
                .is_some(),
        "Expected score-partwise MusicXML"
    );
    let mut stack = vec![(&root, 0)];
    while let Some((e, depth)) = stack.pop() {
        ensure!(
            e.name != "image" && depth < 128,
            "External images and deeply nested XML are unsupported"
        );
        stack.extend(kids(e).map(|k| (k, depth + 1)));
    }
    credit(&mut root, "title", title, "20", "1500");
    credit(&mut root, "subtitle", artist, "14", "1445");
    let (mut degrees, mut anchors, mut merged) = (0, 0, 0);
    for part in root.children.iter_mut().filter_map(N::as_mut_element) {
        if part.name == "credit" {
            // Studio 4.7.8 can trim trailing kana when importing a display credit.
            for word in part
                .children
                .iter_mut()
                .filter_map(N::as_mut_element)
                .filter(|e| e.name == "credit-words")
            {
                if let Some(N::Text(s)) = word.children.last_mut() {
                    if matches!(s.chars().last(), Some('\u{3040}'..='\u{30ff}')) {
                        s.push('\u{200b}');
                    }
                }
            }
        }
        if literal || part.name != "part" {
            continue;
        }
        let last = part.children.iter().rposition(|n| named(n, "measure"));
        for (i, child) in part.children.iter_mut().enumerate() {
            let Some(m) = child.as_mut_element() else {
                continue;
            };
            if m.name != "measure" {
                continue;
            }
            for h in m
                .children
                .iter_mut()
                .filter_map(N::as_mut_element)
                .filter(|e| e.name == "harmony")
            {
                degrees += usize::from(degree(h).is_some());
            }
            anchors += octave(m, Some(i) == last);
            merged += usize::from(merge(m).is_some());
        }
    }
    eprintln!(
        "Print copy: {degrees} chord extensions, {anchors} octave anchors, {merged} combined bars"
    );
    let mut buf = Vec::new();
    root.write(&mut buf)?;
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_external_content_and_bad_roots() {
        for xml in [
            "<svg/>",
            "<!ENTITY bad>",
            "<score-partwise><part-list/><part><measure><image/></measure></part></score-partwise>",
        ] {
            assert!(prepare(xml.as_bytes(), "", "", false).is_err());
        }
    }
    #[test]
    fn escape_credit_text() -> Result<()> {
        let xml = b"<score-partwise><part-list/><part><measure/></part></score-partwise>";
        let data = prepare(xml, "A & B", "<Artist>", false)?;
        let parsed = E::parse(data.as_slice())?;
        assert_eq!(
            text(parsed.get_child("credit").unwrap(), "credit-words"),
            "A & B"
        );
        Ok(())
    }
}
