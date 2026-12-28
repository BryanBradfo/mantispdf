//! One paragraph of styled spans (own fonts, size, spacing each) broken into
//! lines: the text engine of slides. Same steps as `layout_text` (fallback,
//! shaping, bidi, UAX 14 breaking), plus tab stops, a first line of its own
//! width, letter spacing, horizontal scaling and justification.

use super::bidi::Paragraph;

/// Characters one paragraph of a slide may hold.
const MAX_RICH_CHARS: usize = 200_000;
use super::breaks::EPS;
use super::layout::{Missing, assign_faces, split_runs, to_glyphs};
use super::shape::{shape, shape_with};
use super::{Face, Glyph, LayoutError, Run, ShapeBudget};
use rustybuzz::Feature;
use rustybuzz::ttf_parser::Tag;
use std::ops::Range;

/// A styled piece of a paragraph. `\n` in the text forces a line break.
#[derive(Debug, Clone)]
pub(crate) struct RichSpan {
    pub text: String,
    /// Indexes into the faces given to `layout_rich`, family first.
    pub chain: Vec<usize>,
    pub size: f64,
    /// Points added after every character.
    pub spacing: f64,
    /// Horizontal stretch (1 = as designed).
    pub hscale: f64,
    /// Line box in em, above and below the baseline, when the text stands for
    /// a font other than its face's.
    pub line_box: Option<(f64, f64)>,
    /// Not text but a box in the line (a picture, a formula): `spacing` wide,
    /// `line_box` high for a size of 1. Its text is one U+FFFC.
    pub object: bool,
    /// Blanks of this span stay at the end of a line (underlined ones show).
    pub keep_blanks: bool,
    /// Its forced breaks end a line like any other: justified text fills it.
    pub full_breaks: bool,
    /// Letter pairs are not drawn closer.
    pub no_kerning: bool,
    /// "fi" stays two letters.
    pub no_ligatures: bool,
}

impl RichSpan {
    fn features(&self) -> Vec<Feature> {
        let off = |tag: &[u8; 4]| Feature::new(Tag::from_bytes(tag), 0, ..);
        let mut out = Vec::new();
        if self.no_kerning {
            out.push(off(b"kern"));
        }
        if self.no_ligatures {
            out.extend([off(b"liga"), off(b"clig")]);
        }
        out
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TabAlign {
    Left,
    Center,
    Right,
    /// The first decimal mark stands on the stop, or the text ends there.
    Decimal,
}

/// `pos` is measured from the left edge of the text box.
#[derive(Debug, Clone, Copy)]
pub(crate) struct TabStop {
    pub pos: f64,
    pub align: TabAlign,
}

#[derive(Debug, Clone)]
pub(crate) struct RichParams {
    /// Room for the first line and for the others.
    pub first_width: f64,
    pub width: f64,
    /// Where those lines start in the box (tab stops count from the box).
    pub first_x: f64,
    pub x: f64,
    /// Width and start of the leading lines, when they differ line by line
    /// (text beside a picture); the lines after them take `width` and `x`.
    pub slots: Vec<(f64, f64)>,
    pub tabs: Vec<TabStop>,
    /// Distance between the stops past the last one of `tabs`.
    pub default_tab: f64,
    /// `None`: from the first strong character.
    pub rtl: Option<bool>,
    pub justify: bool,
    /// Share of its width a space of justified text gives up to let one more
    /// word in.
    pub shrink: f64,
}

#[derive(Debug, Clone)]
pub(crate) struct RichRun {
    pub span: usize,
    /// From the line's start.
    pub x: f64,
    pub width: f64,
    /// Face index into the caller's faces; no glyphs for a tab or an object.
    pub run: Run,
    pub tab: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct RichLine {
    pub runs: Vec<RichRun>,
    pub width: f64,
    /// Line box around the baseline, both positive.
    pub ascent: f64,
    pub descent: f64,
    pub rtl: bool,
}

pub(crate) fn layout_rich(
    faces: &[&Face],
    spans: &[RichSpan],
    p: &RichParams,
    budget: &mut ShapeBudget,
    missing: &mut Missing,
) -> Result<Vec<RichLine>, LayoutError> {
    let positive = |v: f64| v.is_finite() && v > 0.0;
    let valid = [p.first_width, p.width].iter().all(|w| w.is_finite() && *w >= 0.0)
        && [p.first_x, p.x].iter().all(|v| v.is_finite())
        && p.slots.iter().all(|(w, x)| w.is_finite() && *w >= 0.0 && x.is_finite())
        && positive(p.default_tab)
        && p.tabs.iter().all(|t| t.pos.is_finite())
        && !spans.is_empty()
        && spans.iter().all(|s| positive(s.size) && s.spacing.is_finite() && positive(s.hscale));
    if !valid {
        return Err(LayoutError::Params);
    }
    if let Some(bad) = spans.iter().flat_map(|s| s.chain.iter().copied()).find(|&f| f >= faces.len()) {
        return Err(LayoutError::BadFont(bad));
    }
    if spans.iter().any(|s| s.chain.is_empty()) {
        return Err(LayoutError::BadFont(0));
    }
    if spans.iter().map(|s| s.text.chars().count()).sum::<usize>() > MAX_RICH_CHARS {
        return Err(LayoutError::TooLong);
    }

    // The paragraph's text, and the span and face of every byte of it.
    let mut text = String::new();
    let mut span_at: Vec<usize> = Vec::new();
    let mut face_at: Vec<usize> = Vec::new();
    for (i, span) in spans.iter().enumerate() {
        let piece: String = span.text.chars().map(|c| if c.is_ascii_control() && c != '\t' && c != '\n' { ' ' } else { c }).collect();
        if span.object {
            face_at.extend(std::iter::repeat_n(span.chain[0], piece.len()));
        } else {
            let chain: Vec<&Face> = span.chain.iter().map(|&f| faces[f]).collect();
            face_at.extend(assign_faces(&chain, &piece, missing).into_iter().map(|f| span.chain[f]));
        }
        span_at.extend(std::iter::repeat_n(i, piece.len()));
        text.push_str(&piece);
    }
    let bidi_rtl = p.rtl.unwrap_or_else(|| Paragraph::new(&text.replace('\n', " ")).rtl());

    let mut lines = Vec::new();
    let mut at = 0;
    loop {
        let end = text[at..].find('\n').map_or(text.len(), |i| at + i);
        let part = Part { faces, spans, p, text: &text[at..end], span_at: &span_at[at..end], face_at: &face_at[at..end], rtl: bidi_rtl };
        // An empty line is as tall as the text around it.
        let around = span_at.get(at).or(span_at.last()).copied().unwrap_or(spans.len() - 1);
        part.lines(&mut lines, around, budget)?;
        if end == text.len() {
            break;
        }
        if p.justify && spans[span_at[end]].full_breaks {
            let (width, _) = part.slot(lines.len() - 1);
            if let Some(line) = lines.last_mut() {
                stretch(line, width);
            }
        }
        at = end + 1;
    }
    Ok(lines)
}

/// The text between two forced breaks.
struct Part<'a, 'f> {
    faces: &'a [&'a Face<'f>],
    spans: &'a [RichSpan],
    p: &'a RichParams,
    text: &'a str,
    span_at: &'a [usize],
    face_at: &'a [usize],
    rtl: bool,
}

impl Part<'_, '_> {
    fn is_tab(&self, b: usize) -> bool {
        self.text.as_bytes()[b] == b'\t'
    }

    fn is_object(&self, b: usize) -> bool {
        self.spans[self.span_at[b]].object
    }

    /// The room and the start of line `n`.
    fn slot(&self, n: usize) -> (f64, f64) {
        match self.p.slots.get(n) {
            Some(&slot) => slot,
            None if n == 0 => (self.p.first_width, self.p.first_x),
            None => (self.p.width, self.p.x),
        }
    }

    /// The next tab stop after `x` (both from the box's left edge).
    fn next_stop(&self, x: f64) -> TabStop {
        let set = self.p.tabs.iter().filter(|t| t.pos > x + EPS).min_by(|a, b| a.pos.total_cmp(&b.pos));
        set.copied().unwrap_or_else(|| TabStop { pos: ((x + EPS) / self.p.default_tab).floor() * self.p.default_tab + self.p.default_tab, align: TabAlign::Left })
    }

    fn lines(&self, out: &mut Vec<RichLine>, around: usize, budget: &mut ShapeBudget) -> Result<(), LayoutError> {
        let text = self.text;
        if text.is_empty() {
            out.push(self.finish(Vec::new(), 0..0, around));
            return Ok(());
        }
        let bidi = Paragraph::directed(text, Some(self.rtl));

        // Width of each shaping cluster, on its first byte.
        let mut advance = vec![0.0; text.len()];
        let mut starts = vec![false; text.len()];
        for run in split_runs(text, 0..text.len(), |b| (self.span_at[b], self.face_at[b], bidi.rtl_at(b), self.is_tab(b))) {
            starts[run.start] = true;
            if self.is_tab(run.start) {
                run.clone().for_each(|b| starts[b] = true);
                continue;
            }
            let (span, face) = (&self.spans[self.span_at[run.start]], self.face_at[run.start]);
            if span.object {
                advance[run.start] = span.spacing;
                continue;
            }
            let scale = span.size / self.faces[face].units_per_em() * span.hscale;
            for g in shape_with(self.faces[face], text, run.clone(), 0..text.len(), bidi.rtl_at(run.start), &span.features(), budget)? {
                if g.cluster < text.len() {
                    advance[g.cluster] += f64::from(g.x_advance) * scale;
                    starts[g.cluster] = true;
                }
            }
            if span.spacing != 0.0 {
                run.filter(|&b| starts[b]).for_each(|b| advance[b] += span.spacing);
            }
        }

        let mut can_break = vec![false; text.len() + 1];
        // Presentation programs keep "and/or" whole; a word too long still breaks anywhere.
        unicode_linebreak::linebreaks(text).filter(|&(pos, _)| !text[..pos].ends_with('/')).for_each(|(pos, _)| can_break[pos] = true);

        let mut from = 0;
        loop {
            let (width, x) = self.slot(out.len());
            let next = self.break_line(from, width, x, &advance, &starts, &can_break);
            let kept = text[from..next]
                .char_indices()
                .rev()
                .find(|&(i, c)| !matches!(c, ' ' | '\t' | '\u{3000}') || self.spans[self.span_at[from + i]].keep_blanks)
                .map_or(0, |(i, c)| i + c.len_utf8());
            // A line of blanks only keeps its height, not its blanks.
            let range = from..from + kept;
            let runs = self.shape_line(&bidi, range.clone(), x, budget)?;
            let mut line = self.finish(runs, range, self.span_at[from]);
            if next < text.len() {
                if text[..next].ends_with('\u{AD}') {
                    self.hyphen(&mut line, next - '\u{AD}'.len_utf8(), budget)?;
                }
                if self.p.justify {
                    stretch(&mut line, width);
                }
            } else if self.p.justify && line.width > width + EPS {
                // A last line that fits with its spaces narrowed.
                stretch(&mut line, width);
            }
            out.push(line);
            if next >= text.len() {
                return Ok(());
            }
            from = next;
        }
    }

    /// Where the line starting at `from` ends (and the next one starts).
    fn break_line(&self, from: usize, width: f64, x0: f64, advance: &[f64], starts: &[bool], can_break: &[bool]) -> usize {
        let (mut x, mut cut, mut cluster) = (0.0, None, from);
        // Room left of a centred or right-aligned stop, which the text after the tab fills first.
        let (mut slack, mut lean) = (0.0, 1.0);
        // What the spaces of a line without tabs may give up.
        let mut give = 0.0;
        let mut width = width;
        let mut shrink = if self.p.justify { self.p.shrink } else { 0.0 };
        for (i, c) in self.text[from..].char_indices() {
            let b = from + i;
            if starts[b] {
                cluster = b;
            }
            if c == '\t' {
                (give, shrink) = (0.0, 0.0);
                let stop = self.next_stop(x0 + x - slack);
                let at = stop.pos - x0;
                // Text may be lined up on a stop past the edge (a page number in the margin).
                if stop.align != TabAlign::Left {
                    width = width.max(at);
                }
                (slack, lean) = match stop.align {
                    TabAlign::Left => (0.0, 1.0),
                    TabAlign::Center => (at - x + slack, 0.5),
                    TabAlign::Right | TabAlign::Decimal => (at - x + slack, 1.0),
                };
                x = at;
            } else {
                // Until the slack is used up, the text moves left and (centred) its end half as fast right.
                let used = (advance[b] * lean).min(slack);
                slack -= used;
                x += advance[b] - used;
            }
            // Blanks may hang over the edge.
            if x > width + give + EPS && !matches!(c, ' ' | '\t' | '\u{3000}') {
                if let Some(cut) = cut {
                    return cut;
                }
                if cluster > from {
                    return cluster;
                }
            }
            if c == ' ' {
                give += shrink * advance[b];
            }
            let end = b + c.len_utf8();
            if can_break[end] {
                cut = Some(end);
            }
        }
        self.text.len()
    }

    /// The runs of a line, left to right, tabs resolved.
    fn shape_line(&self, bidi: &Paragraph, range: Range<usize>, x0: f64, budget: &mut ShapeBudget) -> Result<Vec<RichRun>, LayoutError> {
        let mut runs: Vec<RichRun> = Vec::new();
        for (visual, rtl) in bidi.visual_runs(range.clone()) {
            // Every object is a run of its own, wherever it comes from.
            let mut pieces = split_runs(self.text, visual, |b| (self.span_at[b], self.face_at[b], self.is_tab(b)));
            if rtl {
                pieces.reverse();
            }
            for piece in pieces {
                let (span, face) = (self.span_at[piece.start], self.face_at[piece.start]);
                let style = &self.spans[span];
                if self.is_tab(piece.start) {
                    for _ in piece {
                        runs.push(RichRun { span, x: 0.0, width: 0.0, run: Run { face, rtl, glyphs: Vec::new() }, tab: true });
                    }
                    continue;
                }
                if self.is_object(piece.start) {
                    runs.push(RichRun { span, x: 0.0, width: style.spacing, run: Run { face, rtl, glyphs: Vec::new() }, tab: false });
                    continue;
                }
                let shaped = shape_with(self.faces[face], self.text, piece.clone(), range.clone(), rtl, &style.features(), budget)?;
                let mut glyphs = to_glyphs(self.text, piece, &shaped, rtl, style.size / self.faces[face].units_per_em());
                if style.spacing != 0.0 {
                    // Once per cluster; undone by the stretch it is drawn with.
                    glyphs.iter_mut().filter(|g| !g.cluster_text.is_empty()).for_each(|g| g.x_advance += style.spacing / style.hscale);
                }
                let width = glyphs.iter().map(|g| g.x_advance).sum::<f64>() * style.hscale;
                runs.push(RichRun { span, x: 0.0, width, run: Run { face, rtl, glyphs }, tab: false });
            }
        }
        let mut x = 0.0;
        for i in 0..runs.len() {
            if runs[i].tab {
                let stop = self.next_stop(x0 + x);
                let room = stop.pos - x0 - x;
                let next = runs[i + 1..].iter().take_while(|r| !r.tab);
                let after: f64 = next.clone().map(|r| r.width).sum();
                let width = match stop.align {
                    TabAlign::Left => room,
                    TabAlign::Center => (room - after / 2.0).max(0.0),
                    TabAlign::Right => (room - after).max(0.0),
                    TabAlign::Decimal => (room - self.before_mark(next)).max(0.0),
                };
                runs[i].width = width;
            }
            runs[i].x = x;
            x += runs[i].width;
        }
        Ok(runs)
    }

    /// Width of the text up to its decimal mark: the first point or comma with a digit before it.
    fn before_mark<'r>(&self, runs: impl Iterator<Item = &'r RichRun>) -> f64 {
        let (mut x, mut digit) = (0.0, false);
        for r in runs {
            let hscale = self.spans[r.span].hscale;
            for g in &r.run.glyphs {
                if digit && matches!(g.cluster_text.as_str(), "." | ",") {
                    return x;
                }
                digit = g.cluster_text.chars().any(|c| c.is_ascii_digit());
                x += g.x_advance * hscale;
            }
            if r.run.glyphs.is_empty() {
                x += r.width;
            }
        }
        x
    }

    /// Shows the hyphen of a word cut at a soft hyphen (at byte `at`).
    fn hyphen(&self, line: &mut RichLine, at: usize, budget: &mut ShapeBudget) -> Result<(), LayoutError> {
        let (span, face) = (self.span_at[at], self.face_at[at]);
        let style = &self.spans[span];
        let shaped = shape(self.faces[face], "-", 0..1, 0..1, false, budget)?;
        let glyphs = to_glyphs("-", 0..1, &shaped, false, style.size / self.faces[face].units_per_em());
        let width = glyphs.iter().map(|g| g.x_advance).sum::<f64>() * style.hscale;
        line.runs.push(RichRun { span, x: line.width, width, run: Run { face, rtl: false, glyphs }, tab: false });
        line.width += width;
        Ok(())
    }

    /// The line's size: every span on it counts, with its family's line box.
    fn finish(&self, runs: Vec<RichRun>, range: Range<usize>, around: usize) -> RichLine {
        let (mut ascent, mut descent) = (0f64, 0f64);
        let mut add = |span: usize| {
            let s = &self.spans[span];
            let (up, down) = s.line_box.unwrap_or_else(|| self.faces[s.chain[0]].line_box());
            ascent = ascent.max(up * s.size);
            descent = descent.max(down * s.size);
        };
        if range.is_empty() {
            add(around);
        } else {
            split_runs(self.text, range, |b| self.span_at[b]).into_iter().for_each(|r| add(self.span_at[r.start]));
        }
        let width = runs.last().map_or(0.0, |r| r.x + r.width);
        RichLine { runs, width, ascent, descent, rtl: self.rtl }
    }
}

/// Characters justified text may be spread after, besides blanks.
fn is_ideograph(g: &Glyph) -> bool {
    g.cluster_text.chars().next().is_some_and(|c| matches!(c, '\u{3000}'..='\u{30FF}' | '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}' | '\u{FF00}'..='\u{FFEF}'))
}

/// Widens the line's spaces so it fills `width` (a line without any stays).
/// After a tab only what follows the last one moves: tabs place the rest.
fn stretch(line: &mut RichLine, width: f64) {
    // Only spaces get narrower.
    let wide = line.width > width;
    let open = |g: &Glyph| matches!(g.cluster_text.as_str(), " " | "\u{A0}") || (!wide && is_ideograph(g));
    let first = line.runs.iter().rposition(|r| r.tab).map_or(0, |i| i + 1);
    let mut count = line.runs[first..].iter().flat_map(|r| &r.run.glyphs).filter(|g| open(g)).count();
    // Nothing opens after the line's last character.
    if line.runs[first..].last().and_then(|r| r.run.glyphs.last()).is_some_and(open) {
        count -= 1;
    }
    let room = width - line.width;
    // After a tab the text may stand past the edge.
    if count == 0 || room.abs() < EPS || (wide && first > 0) {
        return;
    }
    let extra = room / count as f64;
    let mut left = count;
    let mut x = line.runs[first].x;
    for r in &mut line.runs[first..] {
        let hscale = {
            let natural: f64 = r.run.glyphs.iter().map(|g| g.x_advance).sum();
            if natural > 0.0 { r.width / natural } else { 1.0 }
        };
        for g in r.run.glyphs.iter_mut().filter(|g| open(g)) {
            if left == 0 {
                break;
            }
            left -= 1;
            g.x_advance += extra / hscale;
            r.width += extra;
        }
        r.x = x;
        x += r.width;
    }
    line.width = x;
}
