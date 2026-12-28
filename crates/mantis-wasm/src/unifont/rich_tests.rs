use super::*;

const SANS: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fonts/NotoSans-subset.ttf"));
const HEBREW: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fonts/NotoSansHebrew-subset.ttf"));

fn span(text: &str, size: f64) -> RichSpan {
    RichSpan { text: text.into(), chain: vec![0, 1], size, spacing: 0.0, hscale: 1.0, line_box: None, object: false, keep_blanks: false, full_breaks: false, no_kerning: false, no_ligatures: false }
}

fn params(width: f64) -> RichParams {
    RichParams { first_width: width, width, first_x: 0.0, x: 0.0, slots: Vec::new(), tabs: Vec::new(), default_tab: 72.0, rtl: None, justify: false, shrink: 0.0 }
}

fn lay(spans: &[RichSpan], p: &RichParams) -> Vec<RichLine> {
    let faces = load_faces(&[SANS, HEBREW]).unwrap();
    let faces: Vec<&Face> = faces.iter().collect();
    layout_rich(&faces, spans, p, &mut ShapeBudget::per_job(), &mut Missing::default()).unwrap()
}

/// The line's text, reading order inside each run.
fn text(line: &RichLine) -> String {
    let run = |r: &super::rich::RichRun| -> String {
        let texts = r.run.glyphs.iter().map(|g| g.cluster_text.as_str());
        if r.run.glyphs.is_empty() { "\t".into() } else if r.run.rtl { texts.rev().collect() } else { texts.collect() }
    };
    line.runs.iter().map(run).collect()
}

#[test]
fn mixed_sizes_share_a_line_as_tall_as_the_largest() {
    let small = lay(&[span("Hi", 10.0)], &params(500.0));
    let mixed = lay(&[span("Hi ", 10.0), span("Hi", 40.0)], &params(500.0));
    assert_eq!(mixed.len(), 1);
    assert_eq!(text(&mixed[0]), "Hi Hi");
    assert!((mixed[0].ascent - 4.0 * small[0].ascent).abs() < 1e-9);
    assert_eq!(mixed[0].runs.iter().map(|r| r.span).collect::<Vec<_>>(), [0, 1]);
}

#[test]
fn a_word_split_across_spans_never_breaks_at_the_seam() {
    let word = lay(&[span("Hi Hi", 20.0)], &params(1000.0))[0].width;
    let lines = lay(&[span("Hi H", 20.0), span("i", 20.0)], &params(word - 1.0));
    assert_eq!(lines.iter().map(text).collect::<Vec<_>>(), ["Hi", "Hi"]);
}

#[test]
fn forced_breaks_and_empty_lines_keep_their_height() {
    let lines = lay(&[span("Hi\n\nHi", 12.0)], &params(500.0));
    assert_eq!(lines.len(), 3);
    assert!(lines[1].runs.is_empty() && lines[1].ascent > 0.0);
    assert_eq!(lay(&[span("", 30.0)], &params(10.0)).len(), 1);
}

#[test]
fn the_first_line_has_its_own_width() {
    let w = lay(&[span("Hi", 20.0)], &params(1000.0))[0].width;
    let p = RichParams { first_width: w + 0.1, ..params(1000.0) };
    let lines = lay(&[span("Hi Hi Hi", 20.0)], &p);
    assert_eq!(lines.iter().map(text).collect::<Vec<_>>(), ["Hi", "Hi Hi"]);
}

#[test]
fn a_long_word_is_cut_and_a_box_without_room_still_ends() {
    let lines = lay(&[span("HiHiHi", 20.0)], &params(0.0));
    assert_eq!(lines.len(), 6);
}

#[test]
fn tabs_reach_their_stops() {
    let at = |align| {
        let p = RichParams { tabs: vec![TabStop { pos: 200.0, align }], ..params(500.0) };
        let line = lay(&[span("Hi\tHi", 20.0)], &p).remove(0);
        (line.runs[2].x, line.runs[2].width)
    };
    assert!((at(TabAlign::Left).0 - 200.0).abs() < 1e-9);
    let (x, w) = at(TabAlign::Right);
    assert!((x + w - 200.0).abs() < 1e-9);
    let (x, w) = at(TabAlign::Center);
    assert!((x + w / 2.0 - 200.0).abs() < 1e-9);
    // Without a stop: the next multiple of the default distance.
    assert!((lay(&[span("Hi\tHi", 20.0)], &params(500.0))[0].runs[2].x - 72.0).abs() < 1e-9);
}

#[test]
fn spacing_and_scale_change_the_width() {
    let base = lay(&[span("HiHi", 20.0)], &params(500.0))[0].width;
    let spaced = RichSpan { spacing: 3.0, ..span("HiHi", 20.0) };
    assert!((lay(&[spaced.clone()], &params(500.0))[0].width - base - 12.0).abs() < 1e-9);
    let both = RichSpan { hscale: 0.5, ..spaced };
    assert!((lay(&[both], &params(500.0))[0].width - base / 2.0 - 12.0).abs() < 1e-9);
}

#[test]
fn a_slash_does_not_break_a_line() {
    let text = "Hi Hi/Hi";
    let width = lay(&[span("Hi Hi/", 20.0)], &params(500.0))[0].width + 1.0;
    let lines = lay(&[span(text, 20.0)], &params(width));
    assert_eq!(lines.len(), 2);
    assert!(lines[0].width < width / 2.0 + 5.0, "breaks at the space, not after the slash");
}

#[test]
fn justified_lines_fill_the_width_except_the_last() {
    let p = RichParams { justify: true, ..params(100.0) };
    let lines = lay(&[span("Hi Hi Hi Hi Hi Hi Hi Hi", 20.0)], &p);
    assert!(lines.len() > 1);
    for l in &lines[..lines.len() - 1] {
        assert!((l.width - 100.0).abs() < 1e-6);
    }
    assert!(lines.last().unwrap().width < 100.0);
}

#[test]
fn a_right_stop_past_the_edge_keeps_its_text_on_the_line() {
    let p = RichParams { tabs: vec![TabStop { pos: 120.0, align: TabAlign::Right }], ..params(100.0) };
    let lines = lay(&[span("Hi\tHi", 20.0)], &p);
    assert_eq!(lines.len(), 1);
    assert!((lines[0].width - 120.0).abs() < 1e-6);
}

#[test]
fn spaces_narrow_to_let_one_more_word_in() {
    let whole = lay(&[span("Hi Hi Hi", 20.0)], &params(500.0))[0].width;
    let p = RichParams { justify: true, ..params(whole - 1.0) };
    assert_eq!(lay(&[span("Hi Hi Hi Hi", 20.0)], &p).len(), 2);
    assert_eq!(text(&lay(&[span("Hi Hi Hi Hi", 20.0)], &p)[0]).matches("Hi").count(), 2);
    let p = RichParams { shrink: 0.2, ..p };
    for t in ["Hi Hi Hi Hi", "Hi Hi Hi"] {
        let lines = lay(&[span(t, 20.0)], &p);
        assert_eq!(text(&lines[0]).matches("Hi").count(), 3);
        assert!((lines[0].width - (whole - 1.0)).abs() < 1e-6);
    }
}

#[test]
fn a_forced_break_may_end_a_full_line() {
    let p = RichParams { justify: true, ..params(100.0) };
    let mut s = span("Hi Hi\nHi Hi", 20.0);
    assert!(lay(&[s.clone()], &p)[0].width < 99.0);
    s.full_breaks = true;
    let lines = lay(&[s], &p);
    assert!((lines[0].width - 100.0).abs() < 1e-6);
    assert!(lines[1].width < 99.0);
}

#[test]
fn a_right_to_left_paragraph_orders_its_runs() {
    let line = lay(&[span("שלום Hi", 20.0)], &params(500.0)).remove(0);
    assert!(line.rtl);
    assert_eq!(line.runs[0].run.face, 0, "the Latin word ends up on the left");
    assert!(!lay(&[span("שלום Hi", 20.0)], &RichParams { rtl: Some(false), ..params(500.0) })[0].rtl);
}

#[test]
fn leading_lines_may_each_have_their_own_room() {
    let w = lay(&[span("Hi", 20.0)], &params(1000.0))[0].width + 0.1;
    let p = RichParams { slots: vec![(w, 5.0), (3.0 * w, 9.0), (w, 0.0)], ..params(1000.0) };
    let lines = lay(&[span("Hi Hi Hi Hi Hi Hi", 20.0)], &p);
    assert_eq!(lines.iter().map(text).collect::<Vec<_>>(), ["Hi", "Hi Hi", "Hi", "Hi Hi"]);
}

#[test]
fn an_object_takes_its_room_in_the_line_and_missing_ignores_it() {
    let object = RichSpan { spacing: 50.0, line_box: Some((80.0, 4.0)), object: true, ..span("\u{FFFC}", 1.0) };
    let faces = load_faces(&[SANS, HEBREW]).unwrap();
    let faces: Vec<&Face> = faces.iter().collect();
    let mut missing = Missing::default();
    let lines = layout_rich(&faces, &[span("Hi", 20.0), object.clone(), object, span("Hi", 20.0)], &params(130.0), &mut ShapeBudget::per_job(), &mut missing).unwrap();
    assert!(missing.order.is_empty());
    assert_eq!(lines.len(), 2, "a line may break beside an object");
    assert_eq!((lines[0].ascent, lines[0].runs[1].width), (80.0, 50.0));
    assert!(lines[0].runs[1].x > 0.0 && (lines[0].runs[2].x - lines[0].runs[1].x - 50.0).abs() < 1e-9);
}

#[test]
fn text_after_a_right_tab_stays_on_its_line() {
    let w = lay(&[span("Hi", 20.0)], &params(1000.0))[0].width;
    for align in [TabAlign::Right, TabAlign::Decimal] {
        let p = RichParams { tabs: vec![TabStop { pos: 100.0, align }], ..params(100.0) };
        assert_eq!(lay(&[span("Hi\tHi", 20.0)], &p).len(), 1);
        // Without room for both texts the second goes to the next line.
        let p = RichParams { tabs: vec![TabStop { pos: 1.5 * w, align }], ..params(1.5 * w) };
        assert_eq!(lay(&[span("Hi\tHi", 20.0)], &p).len(), 2);
    }
}

#[test]
fn a_soft_hyphen_shows_where_the_line_breaks() {
    let w = lay(&[span("HiHi", 20.0)], &params(1000.0))[0].width;
    let lines = lay(&[span("HiHi\u{AD}Hi", 20.0)], &params(w + 1.0));
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0].runs.last().unwrap().run.glyphs[0].cluster_text, "-");
    let whole = lay(&[span("HiHi\u{AD}Hi", 20.0)], &params(1000.0));
    assert!(whole[0].runs.iter().all(|r| r.run.glyphs.iter().all(|g| g.cluster_text != "-")));
}

#[test]
fn justified_text_after_a_tab_fills_the_line_and_kept_blanks_stay() {
    let p = RichParams { justify: true, tabs: vec![TabStop { pos: 40.0, align: TabAlign::Left }], ..params(140.0) };
    let lines = lay(&[span("Hi\tHi Hi Hi Hi Hi Hi Hi", 20.0)], &p);
    assert!((lines[0].width - 140.0).abs() < 1e-6 && (lines[0].runs[2].x - 40.0).abs() < 1e-9);
    let kept = RichSpan { keep_blanks: true, ..span("\t", 20.0) };
    assert!((lay(&[span("Hi", 20.0), kept], &params(500.0))[0].width - 72.0).abs() < 1e-9);
}

#[test]
fn bad_input_is_an_error() {
    let faces = load_faces(&[SANS]).unwrap();
    let faces: Vec<&Face> = faces.iter().collect();
    let run = |spans: &[RichSpan], p: &RichParams| layout_rich(&faces, spans, p, &mut ShapeBudget::per_job(), &mut Missing::default()).err();
    assert_eq!(run(&[], &params(10.0)), Some(LayoutError::Params));
    assert_eq!(run(&[span("a", 1.0)], &params(10.0)), Some(LayoutError::BadFont(1)));
    let ok = RichSpan { chain: vec![0], ..span("a", f64::NAN) };
    assert_eq!(run(&[ok], &params(10.0)), Some(LayoutError::Params));
}
