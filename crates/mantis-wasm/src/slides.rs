//! PDF pages drawn from scratch, for slides and Word documents (`src/lib/pptx`
//! and `src/lib/word` decide what to draw). The caller writes vector drawing as content operators; what needs
//! the PDF's object model or the text engine lives here: paragraphs of styled
//! text, images, gradients, transparency, links and bookmarks.
//!
//! Pages are recorded, then built by `finish`: the subset fonts can only be
//! written once every glyph is known.

use crate::page_content::{flate_stream, fmt_num};
use crate::pdf_util::save_pdf_with_capacity;
use crate::stamp::engine::ImageData;
use crate::stamp::image::{BuiltImage, build_image};
use crate::unifont::{Embedder, Face, Line, MAX_CHAIN, Missing, RichLine, RichParams, RichSpan, ShapeBudget, TabAlign, TabStop, layout_rich};
use lopdf::{Dictionary, Document, Object, ObjectId, StringFormat, dictionary};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use wasm_bindgen::prelude::*;

/// Fonts one deck may use, and their bytes together (CJK files are 6 to 10 MB).
const MAX_FONTS: usize = 40;
const MAX_FONT_BYTES: usize = 128 * 1024 * 1024;
const MAX_SHAPED_CHARS: usize = 200_000_000;
const MAX_PAGES: usize = 5000;
const MAX_BOOKMARKS: usize = 50_000;
/// Content operators of a whole deck, uncompressed.
const MAX_OPS_BYTES: usize = 256 * 1024 * 1024;
/// Most pixels in one image, as for Images to PDF.
const MAX_IMAGE_PIXELS: u64 = 100_000_000;
/// Largest page side in points (the PDF limit without UserUnit).
const MAX_SIDE: f64 = 14_400.0;
/// Slant of a synthetic italic (fonts without an italic file).
const SKEW: f64 = 0.21;

fn invalid(what: &str) -> String {
    format!("Invalid slide: {what}")
}

struct Font {
    id: String,
    face: Face<'static>,
}

struct Paragraph {
    lines: Vec<RichLine>,
    styles: Vec<SpanStyle>,
}

#[derive(Clone, Copy)]
struct SpanStyle {
    size: f64,
    hscale: f64,
    rise: f64,
    fake_bold: bool,
    fake_italic: bool,
}

enum Item {
    Ops(String),
    Text { paragraph: usize, line: usize, x: f64, y: f64, colours: Vec<String> },
}

#[derive(Default)]
struct Page {
    size: [f64; 2],
    items: Vec<Item>,
    /// Names used on the page, by resource category.
    used: BTreeSet<(&'static str, usize)>,
    links: Vec<([f64; 4], Target)>,
    title: String,
}

enum Target {
    Url(String),
    Page(usize),
    /// A page and the height on it to show at the top.
    Place(usize, f64),
}

struct Bookmark {
    title: String,
    level: usize,
    page: usize,
    y: f64,
}

/// Writes one PDF. Font files are kept for the life of the process (the
/// parsed faces borrow them): use one worker per deck, as `pptx.worker.ts` does.
#[wasm_bindgen]
pub struct SlideWriter {
    fonts: Vec<Font>,
    font_bytes: usize,
    paragraphs: Vec<Paragraph>,
    pages: Vec<Page>,
    bookmarks: Vec<Bookmark>,
    doc: Document,
    images: Vec<ObjectId>,
    shadings: Vec<ObjectId>,
    states: Vec<ObjectId>,
    alphas: HashMap<(u16, u16), usize>,
    budget: ShapeBudget,
    missing: Missing,
    ops_bytes: usize,
    stream_bytes: usize,
}

impl Default for SlideWriter {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl SlideWriter {
    #[wasm_bindgen(constructor)]
    pub fn new() -> SlideWriter {
        SlideWriter {
            fonts: Vec::new(),
            font_bytes: 0,
            paragraphs: Vec::new(),
            pages: Vec::new(),
            bookmarks: Vec::new(),
            doc: Document::with_version("1.7"),
            images: Vec::new(),
            shadings: Vec::new(),
            states: Vec::new(),
            alphas: HashMap::new(),
            budget: ShapeBudget::new(MAX_SHAPED_CHARS),
            missing: Missing::default(),
            ops_bytes: 0,
            stream_bytes: 0,
        }
    }

    /// Index of the font `id`, parsed on its first call.
    pub fn add_font(&mut self, id: &str, bytes: Vec<u8>) -> Result<usize, JsValue> {
        self.font(id, bytes).map_err(|e| JsValue::from_str(&e))
    }

    /// Lays a paragraph out. Per span: its text, its fonts (indexes joined by
    /// commas, family first) and seven numbers: size, letter spacing, horizontal
    /// scale, rise, flags (1 synthetic bold, 2 synthetic italic, 4 a box in the
    /// line instead of text, 8 blanks kept at a line's end,
    /// 16 justified up to its forced breaks, 32 no kerning, 64 no ligatures), line box above and
    /// below the baseline in em (0 for the font's own). A box is one U+FFFC of
    /// size 1: its width is the letter spacing, its height the line box.
    /// `frame`: first width, width, first x, x, default tab distance, then the
    /// width and x of each leading line when they differ.
    /// `tabs`: position and alignment (0 left, 1 centre, 2 right, 3 decimal) pairs.
    /// `rtl`: -1 from the text, 0 left to right, 1 right to left.
    ///
    /// Returns `[id, lines, then per line: width, ascent, descent, rtl, runs,
    /// then per run: span, x, width]`.
    #[allow(clippy::too_many_arguments)]
    pub fn layout(
        &mut self,
        texts: Vec<String>,
        chains: Vec<String>,
        numbers: &[f64],
        frame: &[f64],
        tabs: &[f64],
        rtl: i32,
        justify: f64,
    ) -> Result<Vec<f64>, JsValue> {
        self.paragraph(texts, &chains, numbers, frame, tabs, rtl, justify).map_err(|e| JsValue::from_str(&e))
    }

    pub fn begin_page(&mut self, width: f64, height: f64, title: &str) -> Result<(), JsValue> {
        self.page(width, height, title).map_err(|e| JsValue::from_str(&e))
    }

    /// Appends content operators to the page.
    pub fn ops(&mut self, ops: &str) -> Result<(), JsValue> {
        self.push_ops(ops).map_err(|e| JsValue::from_str(&e))
    }

    /// Draws a laid-out line, its baseline starting at `x`, `y`; `colours` are
    /// the colour operators of each span.
    pub fn text(&mut self, paragraph: usize, line: usize, x: f64, y: f64, colours: Vec<String>) -> Result<(), JsValue> {
        self.push_text(paragraph, line, x, y, colours).map_err(|e| JsValue::from_str(&e))
    }

    /// The same with the colour operators of each run of the line: for paragraphs of many spans.
    pub fn text_runs(&mut self, paragraph: usize, line: usize, x: f64, y: f64, colours: Vec<String>) -> Result<(), JsValue> {
        self.push_runs(paragraph, line, x, y, colours).map_err(|e| JsValue::from_str(&e))
    }

    /// Embeds a JPEG file as it is; its index for `use_image`.
    pub fn add_jpeg(&mut self, bytes: Vec<u8>) -> Result<usize, JsValue> {
        self.image(&ImageData::Jpeg(bytes)).map_err(|e| JsValue::from_str(&e))
    }

    pub fn add_rgba(&mut self, width: u32, height: u32, pixels: Vec<u8>) -> Result<usize, JsValue> {
        if u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS {
            return Err(JsValue::from_str(&invalid("image pixels")));
        }
        self.image(&ImageData::Rgba { width, height, pixels }).map_err(|e| JsValue::from_str(&e))
    }

    /// The image's resource name on the current page (drawn in the unit square).
    pub fn use_image(&mut self, index: usize) -> Result<String, JsValue> {
        self.name("XObject", index, self.images.len()).map_err(|e| JsValue::from_str(&e))
    }

    /// A gradient: `coords` holds 4 numbers (axial) or 6 (radial); `stops` a
    /// position (0 to 1, ascending) and its colour per stop: red, green, blue,
    /// or one grey level when `grey`.
    pub fn add_shading(&mut self, coords: &[f64], stops: &[f64], grey: bool) -> Result<usize, JsValue> {
        self.shading(coords, stops, grey).map_err(|e| JsValue::from_str(&e))
    }

    pub fn use_shading(&mut self, index: usize) -> Result<String, JsValue> {
        self.name("Shading", index, self.shadings.len()).map_err(|e| JsValue::from_str(&e))
    }

    /// Graphics state name on the current page for a fill and stroke opacity.
    pub fn use_alpha(&mut self, fill: f64, stroke: f64) -> Result<String, JsValue> {
        self.alpha(fill, stroke).map_err(|e| JsValue::from_str(&e))
    }

    /// Graphics state name on the current page masking what follows by the
    /// grey gradient `shading` (white shows), in the coordinates of the page.
    pub fn use_mask(&mut self, shading: usize) -> Result<String, JsValue> {
        self.mask(shading).map_err(|e| JsValue::from_str(&e))
    }

    pub fn link_url(&mut self, rect: &[f64], url: &str) -> Result<(), JsValue> {
        self.link(rect, Target::Url(url.to_string())).map_err(|e| JsValue::from_str(&e))
    }

    /// `page` counts from 0 and may come later in the deck.
    pub fn link_page(&mut self, rect: &[f64], page: usize) -> Result<(), JsValue> {
        self.link(rect, Target::Page(page)).map_err(|e| JsValue::from_str(&e))
    }

    /// `y` is the height on the page (from its bottom) to show at the top.
    pub fn link_place(&mut self, rect: &[f64], page: usize, y: f64) -> Result<(), JsValue> {
        self.link(rect, Target::Place(page, y)).map_err(|e| JsValue::from_str(&e))
    }

    /// An entry of the document's outline, under the last one of a lower
    /// `level`. With any of these, page titles are not listed.
    pub fn add_bookmark(&mut self, title: &str, level: usize, page: usize, y: f64) -> Result<(), JsValue> {
        self.bookmark(title, level, page, y).map_err(|e| JsValue::from_str(&e))
    }

    /// How many paragraphs are laid out, and forgetting those from `count` on:
    /// a document may be laid out twice before it is drawn.
    pub fn paragraph_count(&self) -> usize {
        self.paragraphs.len()
    }

    pub fn forget_paragraphs(&mut self, count: usize) {
        self.paragraphs.truncate(count);
    }

    /// Characters no font covered, once each.
    pub fn missing(&self) -> String {
        self.missing.order.iter().collect()
    }

    /// The PDF. The writer is spent.
    pub fn finish(self) -> Result<Vec<u8>, JsValue> {
        self.build().map_err(|e| JsValue::from_str(&e))
    }
}

impl SlideWriter {
    fn font(&mut self, id: &str, bytes: Vec<u8>) -> Result<usize, String> {
        if let Some(i) = self.fonts.iter().position(|f| f.id == id) {
            return Ok(i);
        }
        if self.fonts.len() >= MAX_FONTS || self.font_bytes + bytes.len() > MAX_FONT_BYTES {
            return Err(invalid("too many fonts"));
        }
        self.font_bytes += bytes.len();
        let data: &'static [u8] = Box::leak(bytes.into_boxed_slice());
        let face = Face::parse(data).ok_or_else(|| invalid("font"))?;
        self.fonts.push(Font { id: id.to_string(), face });
        Ok(self.fonts.len() - 1)
    }

    #[allow(clippy::too_many_arguments)]
    fn paragraph(
        &mut self,
        texts: Vec<String>,
        chains: &[String],
        numbers: &[f64],
        frame: &[f64],
        tabs: &[f64],
        rtl: i32,
        justify: f64,
    ) -> Result<Vec<f64>, String> {
        let n = texts.len();
        if n == 0 || chains.len() != n || numbers.len() != 7 * n || !tabs.len().is_multiple_of(2) {
            return Err(invalid("spans"));
        }
        let &[first_width, width, first_x, x, default_tab, ref slots @ ..] = frame else { return Err(invalid("frame")) };
        if !slots.len().is_multiple_of(2) {
            return Err(invalid("frame"));
        }
        let mut spans = Vec::with_capacity(n);
        let mut styles = Vec::with_capacity(n);
        for ((text, chain), num) in texts.into_iter().zip(chains).zip(numbers.chunks_exact(7)) {
            let chain: Vec<usize> = chain.split(',').map(|i| i.parse().map_err(|_| invalid("fonts"))).collect::<Result<_, _>>()?;
            if chain.len() > MAX_CHAIN {
                return Err(invalid("fonts"));
            }
            let flags = num[4] as u32;
            if !num[3].is_finite() {
                return Err(invalid("rise"));
            }
            let object = flags & 4 != 0;
            if object && text != "\u{FFFC}" {
                return Err(invalid("object"));
            }
            if !num[5..].iter().all(|v| (0.0..=if object { 2.0 * MAX_SIDE } else { 10.0 }).contains(v)) {
                return Err(invalid("line box"));
            }
            let line_box = (object || num[5] > 0.0).then_some((num[5], num[6]));
            spans.push(RichSpan { text, chain, size: num[0], spacing: num[1], hscale: num[2], line_box, object, keep_blanks: flags & 8 != 0, full_breaks: flags & 16 != 0, no_kerning: flags & 32 != 0, no_ligatures: flags & 64 != 0 });
            styles.push(SpanStyle { size: num[0], hscale: num[2], rise: num[3], fake_bold: flags & 1 != 0, fake_italic: flags & 2 != 0 });
        }
        let tabs = tabs
            .chunks_exact(2)
            .map(|t| TabStop { pos: t[0], align: if t[1] == 1.0 { TabAlign::Center } else if t[1] == 2.0 { TabAlign::Right } else if t[1] == 3.0 { TabAlign::Decimal } else { TabAlign::Left } })
            .collect();
        let slots = slots.chunks_exact(2).map(|s| (s[0], s[1])).collect();
        let params = RichParams { first_width, width, first_x, x, slots, tabs, default_tab, rtl: match rtl { 0 => Some(false), 1 => Some(true), _ => None }, justify: justify >= 0.0, shrink: justify.clamp(0.0, 0.5) };
        let faces = self.fonts.iter().map(|f| &f.face).collect::<Vec<_>>();
        let lines = layout_rich(&faces, &spans, &params, &mut self.budget, &mut self.missing).map_err(|e| invalid(e.field()))?;
        let mut out = vec![self.paragraphs.len() as f64, lines.len() as f64];
        for line in &lines {
            out.extend([line.width, line.ascent, line.descent, f64::from(u8::from(line.rtl)), line.runs.len() as f64]);
            for r in &line.runs {
                out.extend([r.span as f64, r.x, r.width]);
            }
        }
        self.paragraphs.push(Paragraph { lines, styles });
        Ok(out)
    }

    fn page(&mut self, width: f64, height: f64, title: &str) -> Result<(), String> {
        if self.pages.len() >= MAX_PAGES {
            return Err(invalid("too many pages"));
        }
        if ![width, height].iter().all(|v| v.is_finite() && *v >= 1.0 && *v <= MAX_SIDE) {
            return Err(invalid("page size"));
        }
        self.pages.push(Page { size: [width, height], title: title.chars().take(200).collect(), ..Page::default() });
        Ok(())
    }

    fn current(&mut self) -> Result<&mut Page, String> {
        self.pages.last_mut().ok_or_else(|| invalid("no page"))
    }

    fn push_ops(&mut self, ops: &str) -> Result<(), String> {
        self.ops_bytes += ops.len();
        if self.ops_bytes > MAX_OPS_BYTES {
            return Err(invalid("too much drawing"));
        }
        let page = self.current()?;
        match page.items.last_mut() {
            Some(Item::Ops(last)) => last.push_str(ops),
            _ => page.items.push(Item::Ops(ops.to_string())),
        }
        Ok(())
    }

    fn push_text(&mut self, paragraph: usize, line: usize, x: f64, y: f64, colours: Vec<String>) -> Result<(), String> {
        let p = self.paragraphs.get(paragraph).ok_or_else(|| invalid("paragraph"))?;
        if line >= p.lines.len() || colours.len() != p.styles.len() {
            return Err(invalid("line"));
        }
        let runs = p.lines[line].runs.iter().map(|r| colours[r.span].clone()).collect();
        self.push_runs(paragraph, line, x, y, runs)
    }

    fn push_runs(&mut self, paragraph: usize, line: usize, x: f64, y: f64, colours: Vec<String>) -> Result<(), String> {
        let p = self.paragraphs.get(paragraph).ok_or_else(|| invalid("paragraph"))?;
        if line >= p.lines.len() || colours.len() != p.lines[line].runs.len() || !x.is_finite() || !y.is_finite() {
            return Err(invalid("line"));
        }
        self.current()?.items.push(Item::Text { paragraph, line, x, y, colours });
        Ok(())
    }

    fn image(&mut self, data: &ImageData) -> Result<usize, String> {
        let BuiltImage { mut image, smask } = build_image(data)?;
        self.stream_bytes += image.content.len();
        if let Some(mask) = smask {
            self.stream_bytes += mask.content.len();
            let mask = self.doc.add_object(mask);
            image.dict.set("SMask", mask);
        }
        self.images.push(self.doc.add_object(image));
        Ok(self.images.len() - 1)
    }

    fn name(&mut self, category: &'static str, index: usize, len: usize) -> Result<String, String> {
        if index >= len {
            return Err(invalid("resource"));
        }
        self.current()?.used.insert((category, index));
        Ok(resource_name(category, index))
    }

    fn shading(&mut self, coords: &[f64], stops: &[f64], grey: bool) -> Result<usize, String> {
        let width = if grey { 2 } else { 4 };
        let list: Vec<&[f64]> = stops.chunks_exact(width).collect();
        let fine = matches!(coords.len(), 4 | 6)
            && coords.iter().chain(stops).all(|v| v.is_finite())
            && list.len() >= 2
            && list.len() <= 256
            && stops.len().is_multiple_of(width)
            && list.windows(2).all(|w| w[0][0] <= w[1][0]);
        if !fine {
            return Err(invalid("gradient"));
        }
        let reals = |v: &[f64]| Object::Array(v.iter().map(|&x| real(x)).collect());
        let functions: Vec<Object> = list
            .windows(2)
            .map(|w| {
                Object::Dictionary(dictionary! {
                    "FunctionType" => 2,
                    "Domain" => vec![0.into(), 1.into()],
                    "C0" => reals(&w[0][1..]),
                    "C1" => reals(&w[1][1..]),
                    "N" => 1,
                })
            })
            .collect();
        let inner = &list[1..list.len() - 1];
        let (first, last) = (list[0][0], list[list.len() - 1][0]);
        // A gradient of no length would be an invalid domain.
        let domain = [first, if last > first { last } else { first + 1.0 }];
        let encode: Vec<Object> = functions.iter().flat_map(|_| [0.into(), 1.into()]).collect();
        let function = dictionary! {
            "FunctionType" => 3,
            "Domain" => reals(&domain),
            "Bounds" => Object::Array(inner.iter().map(|s| real(s[0])).collect()),
            "Encode" => encode,
            "Functions" => functions,
        };
        let id = self.doc.add_object(dictionary! {
            "ShadingType" => if coords.len() == 4 { 2 } else { 3 },
            "ColorSpace" => if grey { "DeviceGray" } else { "DeviceRGB" },
            "Coords" => reals(coords),
            "Domain" => reals(&domain),
            "Function" => function,
            "Extend" => vec![true.into(), true.into()],
        });
        self.shadings.push(id);
        Ok(self.shadings.len() - 1)
    }

    fn alpha(&mut self, fill: f64, stroke: f64) -> Result<String, String> {
        let step = |v: f64| (v.clamp(0.0, 1.0) * 1000.0).round() as u16;
        let key = (step(fill), step(stroke));
        let index = match self.alphas.get(&key) {
            Some(&i) => i,
            None => {
                let level = |k: u16| real(f64::from(k) / 1000.0);
                let id = self.doc.add_object(dictionary! { "Type" => "ExtGState", "ca" => level(key.0), "CA" => level(key.1) });
                self.states.push(id);
                self.alphas.insert(key, self.states.len() - 1);
                self.states.len() - 1
            }
        };
        self.name("ExtGState", index, self.states.len())
    }

    fn mask(&mut self, shading: usize) -> Result<String, String> {
        let id = *self.shadings.get(shading).ok_or_else(|| invalid("resource"))?;
        let [w, h] = self.current()?.size;
        let group = self.doc.add_object(flate_stream(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => vec![0.into(), 0.into(), real(w), real(h)],
                "Group" => dictionary! { "S" => "Transparency", "CS" => "DeviceGray" },
                "Resources" => dictionary! { "Shading" => dictionary! { "Sh" => id } },
            },
            b"/Sh sh",
        ));
        let state = self.doc.add_object(dictionary! {
            "Type" => "ExtGState",
            "SMask" => dictionary! { "Type" => "Mask", "S" => "Luminosity", "G" => group },
        });
        self.states.push(state);
        self.name("ExtGState", self.states.len() - 1, self.states.len())
    }

    fn link(&mut self, rect: &[f64], target: Target) -> Result<(), String> {
        let &[a, b, c, d] = rect else { return Err(invalid("link")) };
        if !rect.iter().all(|v| v.is_finite()) {
            return Err(invalid("link"));
        }
        self.current()?.links.push(([a.min(c), b.min(d), a.max(c), b.max(d)], target));
        Ok(())
    }

    fn bookmark(&mut self, title: &str, level: usize, page: usize, y: f64) -> Result<(), String> {
        if self.bookmarks.len() >= MAX_BOOKMARKS || !y.is_finite() {
            return Err(invalid("bookmark"));
        }
        self.bookmarks.push(Bookmark { title: title.chars().take(200).collect(), level, page, y });
        Ok(())
    }

    fn build(self) -> Result<Vec<u8>, String> {
        let SlideWriter { fonts, paragraphs, pages, bookmarks, mut doc, images, shadings, states, stream_bytes, .. } = self;
        if pages.is_empty() {
            return Err(invalid("no page"));
        }
        let faces: Vec<Face> = fonts.into_iter().map(|f| f.face).collect();
        let mut embedder = Embedder::new(&faces);
        let pages_id = doc.new_object_id();
        let page_ids: Vec<ObjectId> = pages.iter().map(|_| doc.new_object_id()).collect();
        let mut titles: Vec<Entry> = Vec::with_capacity(pages.len());
        for (page, &page_id) in pages.iter().zip(&page_ids) {
            let mut content = String::new();
            let mut fonts: BTreeMap<usize, ObjectId> = BTreeMap::new();
            for item in &page.items {
                match item {
                    Item::Ops(ops) => {
                        content.push_str(ops);
                        content.push('\n');
                    }
                    Item::Text { paragraph, line, x, y, colours } => {
                        let p = &paragraphs[*paragraph];
                        for (r, colour) in p.lines[*line].runs.iter().zip(colours).filter(|(r, _)| !r.run.glyphs.is_empty()) {
                            let s = p.styles[r.span];
                            let line = Line { x: 0.0, baseline_y: 0.0, width: 0.0, rtl: r.run.rtl, runs: vec![r.run.clone()] };
                            let drawn = embedder
                                .show_line(&mut doc, &line, (0.0, 0.0), s.size, &|_| s.fake_bold, &mut |face, id| {
                                    fonts.insert(face, id);
                                    format!("F{face}")
                                })
                                .map_err(|e| invalid(e.field()))?;
                            let skew = if s.fake_italic { SKEW } else { 0.0 };
                            let m = [s.hscale, 0.0, skew, 1.0, x + r.x, y + s.rise].map(fmt_num).join(" ");
                            content.push_str(&format!("q {}\n{m} cm\n{drawn}Q\n", colour));
                        }
                    }
                }
            }
            let mut resources = Dictionary::new();
            for category in ["XObject", "Shading", "ExtGState"] {
                let ids = match category {
                    "XObject" => &images,
                    "Shading" => &shadings,
                    _ => &states,
                };
                let dict: Dictionary = page
                    .used
                    .iter()
                    .filter(|(c, _)| *c == category)
                    .map(|&(c, i)| (resource_name(c, i).into_bytes(), Object::Reference(ids[i])))
                    .collect();
                if !dict.is_empty() {
                    resources.set(category, dict);
                }
            }
            if !fonts.is_empty() {
                let dict: Dictionary = fonts.iter().map(|(face, id)| (format!("F{face}").into_bytes(), Object::Reference(*id))).collect();
                resources.set("Font", dict);
            }
            let contents = doc.add_object(flate_stream(Dictionary::new(), content.as_bytes()));
            let mut dict = dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "MediaBox" => vec![0.into(), 0.into(), real(page.size[0]), real(page.size[1])],
                "Resources" => resources,
                "Contents" => contents,
                // Blending in RGB: without it readers may convert transparent pages through CMYK.
                "Group" => dictionary! { "S" => "Transparency", "CS" => "DeviceRGB" },
            };
            let links: Vec<Object> = page
                .links
                .iter()
                .filter_map(|(rect, target)| {
                    let mut annot = dictionary! {
                        "Type" => "Annot",
                        "Subtype" => "Link",
                        "Rect" => rect.iter().map(|&v| real(v)).collect::<Vec<_>>(),
                        "Border" => vec![0.into(), 0.into(), 0.into()],
                    };
                    match target {
                        Target::Url(url) => annot.set(
                            "A",
                            dictionary! { "S" => "URI", "URI" => Object::String(url.as_bytes().to_vec(), StringFormat::Literal) },
                        ),
                        Target::Page(p) => annot.set("Dest", vec![Object::Reference(*page_ids.get(*p)?), "Fit".into()]),
                        Target::Place(p, y) => annot.set("Dest", place(*page_ids.get(*p)?, *y)),
                    }
                    Some(Object::Reference(doc.add_object(annot)))
                })
                .collect();
            if !links.is_empty() {
                dict.set("Annots", links);
            }
            doc.objects.insert(page_id, Object::Dictionary(dict));
            if bookmarks.is_empty() && !page.title.is_empty() {
                titles.push(Entry { title: &page.title, level: 0, dest: vec![Object::Reference(page_id), "Fit".into()] });
            }
        }
        embedder.finish(&mut doc).map_err(|e| invalid(e.field()))?;
        let kids: Vec<Object> = page_ids.iter().map(|&id| Object::Reference(id)).collect();
        let count = kids.len() as i64;
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => count }));
        let mut catalog = dictionary! { "Type" => "Catalog", "Pages" => pages_id };
        titles.extend(bookmarks.iter().filter_map(|b| Some(Entry { title: &b.title, level: b.level, dest: place(*page_ids.get(b.page)?, b.y) })));
        if let Some(outline) = outline(&mut doc, titles) {
            catalog.set("Outlines", outline);
        }
        let catalog = doc.add_object(catalog);
        doc.trailer.set("Root", catalog);
        save_pdf_with_capacity(&mut doc, stream_bytes + 4096 * (count as usize + 4))
    }
}

/// A destination: `page` with the height `y` at the top of the window.
fn place(page: ObjectId, y: f64) -> Vec<Object> {
    vec![Object::Reference(page), "XYZ".into(), Object::Null, real(y), Object::Null]
}

struct Entry<'a> {
    title: &'a str,
    level: usize,
    dest: Vec<Object>,
}

/// The outline tree: an entry belongs to the last one before it of a lower level.
fn outline(doc: &mut Document, entries: Vec<Entry>) -> Option<ObjectId> {
    if entries.is_empty() {
        return None;
    }
    let root = doc.new_object_id();
    let ids: Vec<ObjectId> = entries.iter().map(|_| doc.new_object_id()).collect();
    // Children of every entry, the root's last.
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); entries.len() + 1];
    let mut parents = Vec::with_capacity(entries.len());
    let mut open: Vec<usize> = Vec::new();
    for (i, e) in entries.iter().enumerate() {
        while open.last().is_some_and(|&p| entries[p].level >= e.level) {
            open.pop();
        }
        let parent = open.last().copied().unwrap_or(entries.len());
        children[parent].push(i);
        parents.push(parent);
        open.push(i);
    }
    let id_of = |i: usize| if i == entries.len() { root } else { ids[i] };
    let mut items: Vec<Dictionary> = entries
        .iter()
        .zip(&parents)
        .map(|(e, &parent)| {
            let mut text = vec![0xFE, 0xFF];
            text.extend(e.title.encode_utf16().flat_map(u16::to_be_bytes));
            dictionary! { "Title" => Object::String(text, StringFormat::Hexadecimal), "Parent" => id_of(parent), "Dest" => e.dest.clone() }
        })
        .collect();
    let mut top = dictionary! { "Type" => "Outlines" };
    for (parent, list) in children.iter().enumerate() {
        let (Some(&first), Some(&last)) = (list.first(), list.last()) else { continue };
        for pair in list.windows(2) {
            items[pair[0]].set("Next", ids[pair[1]]);
            items[pair[1]].set("Prev", ids[pair[0]]);
        }
        let holder = if parent == entries.len() { &mut top } else { &mut items[parent] };
        holder.set("First", ids[first]);
        holder.set("Last", ids[last]);
        // Below the first level, entries start closed.
        holder.set("Count", if parent == entries.len() { list.len() as i64 } else { -(list.len() as i64) });
    }
    for (id, item) in ids.iter().zip(items) {
        doc.objects.insert(*id, Object::Dictionary(item));
    }
    doc.objects.insert(root, Object::Dictionary(top));
    Some(root)
}

fn resource_name(category: &str, index: usize) -> String {
    let prefix = match category {
        "XObject" => "Im",
        "Shading" => "Sh",
        _ => "Gs",
    };
    format!("{prefix}{index}")
}

fn real(v: f64) -> Object {
    if v.fract() == 0.0 && v.abs() < 1e9 { Object::Integer(v as i64) } else { Object::Real(v as f32) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SANS: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fonts/NotoSans-subset.ttf"));

    fn writer() -> SlideWriter {
        let mut w = SlideWriter::new();
        w.font("sans", SANS.to_vec()).unwrap();
        w
    }

    fn line(w: &mut SlideWriter, text: &str, flags: f64) -> usize {
        let out = w.paragraph(vec![text.into()], &["0".into()], &[20.0, 0.0, 1.0, 0.0, flags, 0.0, 0.0], &[500.0, 500.0, 0.0, 0.0, 72.0], &[], -1, -1.0).unwrap();
        assert_eq!(out[1], 1.0);
        out[0] as usize
    }

    #[test]
    fn pages_hold_text_images_gradients_links_and_bookmarks() {
        let mut w = writer();
        let p = line(&mut w, "Hi", 0.0);
        w.page(960.0, 540.0, "Première").unwrap();
        w.push_ops("1 0 0 rg 0 0 10 10 re f").unwrap();
        w.push_text(p, 0, 50.0, 100.0, vec!["0 0 1 rg".into()]).unwrap();
        let sh = w.shading(&[0.0, 0.0, 100.0, 0.0], &[0.0, 1.0, 0.0, 0.0, 0.4, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0], false).unwrap();
        assert_eq!(w.name("Shading", sh, 1).unwrap(), "Sh0");
        let grey = w.shading(&[0.0, 0.0, 100.0, 0.0], &[0.0, 1.0, 1.0, 0.0], true).unwrap();
        assert_eq!(w.mask(grey).unwrap(), "Gs0");
        assert_eq!(w.alpha(0.5, 1.0).unwrap(), "Gs1");
        assert_eq!(w.alpha(0.5, 1.0).unwrap(), "Gs1", "one state per opacity");
        let im = w.image(&ImageData::Rgba { width: 1, height: 1, pixels: vec![1, 2, 3, 128] }).unwrap();
        assert_eq!(w.name("XObject", im, 1).unwrap(), "Im0");
        w.link(&[10.0, 20.0, 5.0, 2.0], Target::Page(1)).unwrap();
        w.link(&[0.0, 0.0, 5.0, 2.0], Target::Url("https://example.com/".into())).unwrap();
        w.link(&[0.0, 0.0, 5.0, 2.0], Target::Page(9)).unwrap();
        w.page(960.0, 540.0, "").unwrap();
        w.push_text(p, 0, 0.0, 0.0, vec![String::new()]).unwrap();
        let doc = Document::load_mem(&w.build().unwrap()).unwrap();
        let ids: Vec<ObjectId> = doc.get_pages().into_values().collect();
        assert_eq!(ids.len(), 2);
        assert_eq!(doc.extract_text(&[1]).unwrap().trim(), "Hi");
        let first = doc.get_dictionary(ids[0]).unwrap();
        let resources = first.get(b"Resources").unwrap().as_dict().unwrap();
        for (category, len) in [("XObject", 1), ("Shading", 1), ("ExtGState", 2), ("Font", 1)] {
            assert_eq!(resources.get(category.as_bytes()).unwrap().as_dict().unwrap().len(), len, "{category}");
        }
        // The link to a page that does not exist is left out.
        let annots = first.get(b"Annots").unwrap().as_array().unwrap();
        assert_eq!(annots.len(), 2);
        let dest = doc.dereference(&annots[0]).unwrap().1.as_dict().unwrap().get(b"Dest").unwrap().as_array().unwrap();
        assert_eq!(dest[0].as_reference().unwrap(), ids[1]);
        // A page names only what it draws, so tools that split the PDF keep pages light.
        let second = doc.get_dictionary(ids[1]).unwrap().get(b"Resources").unwrap().as_dict().unwrap();
        assert!(second.get(b"XObject").is_err() && second.get(b"Font").is_ok());
        let outlines = doc.catalog().unwrap().get(b"Outlines").unwrap().as_reference().unwrap();
        assert_eq!(doc.get_dictionary(outlines).unwrap().get(b"Count").unwrap().as_i64().unwrap(), 1);
    }

    #[test]
    fn synthetic_styles_stroke_and_slant() {
        let mut w = writer();
        let p = line(&mut w, "Hi", 3.0);
        w.page(100.0, 100.0, "").unwrap();
        w.push_text(p, 0, 7.0, 9.0, vec!["0 g 0 G".into()]).unwrap();
        let doc = Document::load_mem(&w.build().unwrap()).unwrap();
        let id = *doc.get_pages().values().next().unwrap();
        let content = String::from_utf8_lossy(&doc.get_page_content(id).unwrap()).into_owned();
        assert!(content.contains("1 0 0.21 1 7 9 cm"), "{content}");
        assert!(content.contains("2 Tr"), "{content}");
    }

    #[test]
    fn bookmarks_make_a_tree_and_links_reach_a_place() {
        let mut w = writer();
        w.page(100.0, 100.0, "ignored").unwrap();
        w.link(&[0.0, 0.0, 5.0, 2.0], Target::Place(0, 70.0)).unwrap();
        for (title, level, page) in [("One", 0, 0), ("One A", 2, 0), ("One B", 1, 0), ("Two", 0, 0), ("Nowhere", 0, 7)] {
            w.bookmark(title, level, page, 50.0).unwrap();
        }
        assert!(w.bookmark("x", 0, 0, f64::NAN).is_err());
        let doc = Document::load_mem(&w.build().unwrap()).unwrap();
        let get = |id: ObjectId, key: &[u8]| doc.get_dictionary(id).unwrap().get(key).ok().and_then(|o| o.as_reference().ok());
        let root = doc.catalog().unwrap().get(b"Outlines").unwrap().as_reference().unwrap();
        let one = get(root, b"First").unwrap();
        let (a, b) = (get(one, b"First").unwrap(), get(one, b"Last").unwrap());
        assert_eq!(get(a, b"Next"), Some(b));
        assert_eq!(get(b, b"Parent"), Some(one));
        assert_eq!(get(one, b"Next"), get(root, b"Last"));
        let count = |id| doc.get_dictionary(id).unwrap().get(b"Count").unwrap().as_i64().unwrap();
        assert_eq!((count(root), count(one)), (2, -2));
        let dest = doc.get_dictionary(a).unwrap().get(b"Dest").unwrap().as_array().unwrap();
        assert_eq!((dest.len(), dest[3].as_float().unwrap()), (5, 50.0));
    }

    #[test]
    fn hostile_input_is_refused() {
        let mut w = writer();
        assert!(w.push_ops("q").is_err(), "no page yet");
        assert!(w.font("junk", vec![1, 2, 3]).is_err());
        assert!(w.page(f64::NAN, 10.0, "").is_err() && w.page(1e9, 10.0, "").is_err());
        w.page(10.0, 10.0, "").unwrap();
        assert!(w.push_text(0, 0, 0.0, 0.0, Vec::new()).is_err());
        assert!(w.name("XObject", 0, 0).is_err() && w.mask(4).is_err());
        assert!(w.shading(&[0.0; 4], &[1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0], false).is_err(), "stops run backwards");
        assert!(w.shading(&[0.0; 5], &[0.0, 0.0, 1.0, 1.0], true).is_err());
        assert!(w.paragraph(vec!["a".into()], &["7".into()], &[1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0], &[1.0, 1.0, 0.0, 0.0, 1.0], &[], 0, -1.0).is_err());
        assert!(w.paragraph(vec!["a".into()], &["x".into()], &[1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0], &[1.0, 1.0, 0.0, 0.0, 1.0], &[], 0, -1.0).is_err());
        assert!(w.paragraph(vec!["ab".into()], &["0".into()], &[1.0, 5.0, 1.0, 0.0, 4.0, 5.0, 0.0], &[1.0, 1.0, 0.0, 0.0, 1.0], &[], 0, -1.0).is_err());
        assert!(w.paragraph(vec!["a".into()], &["0".into()], &[1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0], &[1.0, 1.0, 0.0, 0.0, 1.0, 4.0], &[], 0, -1.0).is_err());
        assert!(SlideWriter::new().build().is_err());
    }
}
