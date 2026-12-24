//! One paragraph of styled spans (own fonts, size, spacing each) broken into
//! lines: the text engine of slides. Same steps as `layout_text` (fallback,
//! shaping, bidi, UAX 14 breaking), plus tab stops, a first line of its own
//! width, letter spacing, horizontal scaling and justification.

use super::bidi::Paragraph;

/// Characters one paragraph of a slide may hold.
const MAX_RICH_CHARS: usize = 200_000;
use super::breaks::EPS;
use super::layout::{Missing, assign_faces, split_runs, to_glyphs};
use super::shape::shape;
use super::{Face, Glyph, LayoutError, Run, ShapeBudget};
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
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TabAlign {
    Left,
    Center,
    Right,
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
    pub tabs: Vec<TabStop>,
    /// Distance between the stops past the last one of `tabs`.
    pub default_tab: f64,
    /// `None`: from the first strong character.
    pub rtl: Option<bool>,
    pub justify: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct RichRun {
    pub span: usize,
    /// From the line's start.
    pub x: f64,
    pub width: f64,
    /// Face index into the caller's faces; no glyphs for a tab.
    pub run: Run,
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
        let chain: Vec<&Face> = span.chain.iter().map(|&f| faces[f]).collect();
        face_at.extend(assign_faces(&chain, &piece, missing).into_iter().map(|f| span.chain[f]));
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
            let scale = span.size / self.faces[face].units_per_em() * span.hscale;
            for g in shape(self.faces[face], text, run.clone(), 0..text.len(), bidi.rtl_at(run.start), budget)? {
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
            let (width, x) = if out.is_empty() { (self.p.first_width, self.p.first_x) } else { (self.p.width, self.p.x) };
            let next = self.break_line(from, width, x, &advance, &starts, &can_break);
            let kept = text[from..next].trim_end_matches([' ', '\t', '\u{3000}']).len();
            // A line of blanks only keeps its height, not its blanks.
            let range = from..from + kept;
            let runs = self.shape_line(&bidi, range.clone(), x, budget)?;
            let mut line = self.finish(runs, range, self.span_at[from]);
            if self.p.justify && next < text.len() {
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
        for (i, c) in self.text[from..].char_indices() {
            let b = from + i;
            if starts[b] {
                cluster = b;
            }
            x = if c == '\t' { self.next_stop(x0 + x).pos - x0 } else { x + advance[b] };
            // Blanks may hang over the edge.
            if x > width + EPS && !matches!(c, ' ' | '\t' | '\u{3000}') {
                if let Some(cut) = cut {
                    return cut;
                }
                if cluster > from {
                    return cluster;
                }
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
        let mut runs: Vec<(RichRun, bool)> = Vec::new();
        for (visual, rtl) in bidi.visual_runs(range.clone()) {
            let mut pieces = split_runs(self.text, visual, |b| (self.span_at[b], self.face_at[b], self.is_tab(b)));
            if rtl {
                pieces.reverse();
            }
            for piece in pieces {
                let (span, face) = (self.span_at[piece.start], self.face_at[piece.start]);
                let style = &self.spans[span];
                if self.is_tab(piece.start) {
                    for _ in piece {
                        runs.push((RichRun { span, x: 0.0, width: 0.0, run: Run { face, rtl, glyphs: Vec::new() } }, true));
                    }
                    continue;
                }
                let shaped = shape(self.faces[face], self.text, piece.clone(), range.clone(), rtl, budget)?;
                let mut glyphs = to_glyphs(self.text, piece, &shaped, rtl, style.size / self.faces[face].units_per_em());
                if style.spacing != 0.0 {
                    // Once per cluster; undone by the stretch it is drawn with.
                    glyphs.iter_mut().filter(|g| !g.cluster_text.is_empty()).for_each(|g| g.x_advance += style.spacing / style.hscale);
                }
                let width = glyphs.iter().map(|g| g.x_advance).sum::<f64>() * style.hscale;
                runs.push((RichRun { span, x: 0.0, width, run: Run { face, rtl, glyphs } }, false));
            }
        }
        let mut x = 0.0;
        for i in 0..runs.len() {
            if runs[i].1 {
                let stop = self.next_stop(x0 + x);
                let room = stop.pos - x0 - x;
                let after: f64 = runs[i + 1..].iter().take_while(|(_, tab)| !tab).map(|(r, _)| r.width).sum();
                runs[i].0.width = match stop.align {
                    TabAlign::Left => room,
                    TabAlign::Center => (room - after / 2.0).max(0.0),
                    TabAlign::Right => (room - after).max(0.0),
                };
            }
            runs[i].0.x = x;
            x += runs[i].0.width;
        }
        Ok(runs.into_iter().map(|(r, _)| r).collect())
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

/// Widens the line's spaces so it fills `width` (a line without any stays).
fn stretch(line: &mut RichLine, width: f64) {
    let blank = |g: &Glyph| matches!(g.cluster_text.as_str(), " " | "\u{A0}");
    let count = line.runs.iter().flat_map(|r| &r.run.glyphs).filter(|g| blank(g)).count();
    let room = width - line.width;
    // Tabs already place the text.
    if count == 0 || room <= 0.0 || line.runs.iter().any(|r| r.run.glyphs.is_empty()) {
        return;
    }
    let extra = room / count as f64;
    let mut x = 0.0;
    for r in &mut line.runs {
        let hscale = {
            let natural: f64 = r.run.glyphs.iter().map(|g| g.x_advance).sum();
            if natural > 0.0 { r.width / natural } else { 1.0 }
        };
        for g in r.run.glyphs.iter_mut().filter(|g| blank(g)) {
            g.x_advance += extra / hscale;
            r.width += extra;
        }
        r.x = x;
        x += r.width;
    }
    line.width = x;
}
