//! 바뀐 코드의 그림. 왼쪽에 전, 오른쪽에 후를 나란히 놓고 바뀐 곳끼리 띠로 잇는다. 한 줄로 늘어놓아 볼 수도 있다.
//!
//! 바뀐 곳은 양쪽의 줄 수가 다르다. 빈 줄로 맞추지 않고, 화면의 한 높이(BEAM)에서 늘 같은 곳이 마주 보게 양쪽을 따로 민다.

use std::{cell::Cell, collections::HashSet, rc::Rc, sync::Arc};

use gpui::{
    AnyElement, App, Bounds, Context, CursorStyle, Hitbox, HitboxBehavior, Hsla, MouseButton, MouseDownEvent, PathBuilder, Pixels, Point, Rgba, SharedString, TextAlign,
    TextRun, WeakEntity, Window, canvas, div, fill, font, point, prelude::*, px, relative, size,
};

use crate::{
    app::Desk,
    scene::{Part, PartKind, Piece, Shown},
    theme::{MONO, Theme},
};

const ROW: f32 = 20.;
const TEXT: f32 = 12.;
/// 줄 번호 칸, 두 쪽 사이의 띠, 오른쪽 끝의 눈금
const NUMBERS: f32 = 46.;
const RIBBON: f32 = 32.;
const MARKS: f32 = 10.;
const PAD: f32 = 12.;
/// 양쪽이 마주 보는 높이. 위에서부터 화면의 이만큼.
const BEAM: f32 = 1. / 3.;

/// 한 덩어리가 놓이는 자리. 단위는 줄이고, 두 개짜리는 [전, 후].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub kind: PartKind,
    /// 스크롤이 지나는 자리와 길이
    at: f32,
    tall: f32,
    /// 각 쪽에서의 자리와 줄 수
    top: [f32; 2],
    rows: [usize; 2],
    /// 그 쪽 글의 몇 번째 줄부터인가
    first: [usize; 2],
}

impl Place {
    pub fn changes(&self) -> bool {
        !matches!(self.kind, PartKind::Same | PartKind::Fold)
    }
}

/// opened: 펼친 덩어리가 시작하는 전의 줄. 일을 맡긴 때의 글은 바뀌지 않아, 보는 동안 코드가 더 바뀌어도 펼친 곳이 남는다.
pub fn places(parts: &[Part], opened: &HashSet<usize>, split: bool) -> Vec<Place> {
    let mut at = 0.;
    let mut top = [0.; 2];
    parts
        .iter()
        .map(|part| {
            let kind = if part.kind == PartKind::Fold && opened.contains(&part.old.0) { PartKind::Same } else { part.kind };
            let rows = if kind == PartKind::Fold { [1, 1] } else { [part.old.1, part.now.1] };
            let both = matches!(kind, PartKind::Same | PartKind::Fold);
            let place = if split {
                Place { kind, at, tall: rows[0].max(rows[1]) as f32, top, rows, first: [part.old.0, part.now.0] }
            } else {
                // 한 줄로 늘어놓으면 뺀 줄 아래에 더한 줄이 온다. 그대로인 줄은 한 번만 놓는다.
                let old = if both { 0. } else { rows[0] as f32 };
                Place { kind, at, tall: old + rows[1] as f32, top: [at, at + old], rows, first: [part.old.0, part.now.0] }
            };
            at += place.tall;
            top = [top[0] + rows[0] as f32, top[1] + rows[1] as f32];
            place
        })
        .collect()
}

pub fn length(places: &[Place]) -> f32 {
    places.last().map_or(0., |place| place.at + place.tall)
}

/// 스크롤한 만큼(scrolled)에서 각 쪽을 얼마나 밀지. 모두 줄 단위이고, tall은 보이는 높이다.
fn slides(places: &[Place], scrolled: f32, tall: f32) -> [f32; 2] {
    let beam = scrolled + tall * BEAM;
    let on = places.iter().rfind(|place| place.at <= beam).or(places.first());
    let ends = places.last().map_or([0.; 2], |place| [0, 1].map(|side| place.top[side] + place.rows[side] as f32));
    [0, 1].map(|side| {
        let facing = on.map_or(0., |place| place.top[side] + (beam - place.at).min(place.rows[side] as f32));
        (facing - tall * BEAM).clamp(0., (ends[side] - tall).max(0.))
    })
}

/// 그 자리가 마주 보는 높이에 오게 하는 스크롤.
fn landing(at: f32, total: f32, tall: f32) -> f32 {
    (at - tall * BEAM).clamp(0., (total - tall).max(0.))
}

/// 한글처럼 넓은 글자는 두 칸으로 센다. 옆으로 밀 수 있는 폭을 정하는 데 쓴다.
fn cells(line: &Vec<Piece>) -> usize {
    line.iter().flat_map(|piece| piece.text.chars()).map(|c| if c as u32 >= 0x1100 { 2 } else { 1 }).sum()
}

/// 양쪽이 마주 보는 곳: 스크롤에서의 줄과, 몇 번째 덩어리의 몇 번째 줄인지.
#[derive(Clone, Copy, Default)]
struct Beam {
    split: bool,
    at: f32,
    part: usize,
    inside: f32,
}

/// 바뀐 코드에서 보고 있는 곳.
pub struct Look {
    /// 나란히 보기를 골랐는가
    pub split: bool,
    /// 나란히 놓을 만큼 넓은가
    pub wide: bool,
    pub scroll: gpui::ScrollHandle,
    pub opened: HashSet<usize>,
    /// 가장 긴 줄의 칸 수. 글이 바뀔 때만 센다.
    pub longest: usize,
    /// 단추로 찾아간 바뀐 곳. 직접 스크롤하면 잊는다.
    pub spot: Option<usize>,
    /// 다음에 그릴 때 찾아갈 바뀐 곳. 화면의 높이는 그릴 때 안다.
    land: Rc<Cell<Option<usize>>>,
    /// 마지막으로 그렸을 때 양쪽이 마주 보던 곳
    beam: Rc<Cell<Beam>>,
}

impl Default for Look {
    fn default() -> Self {
        Self { split: true, wide: true, scroll: gpui::ScrollHandle::new(), opened: HashSet::new(), longest: 0, spot: None, land: Rc::default(), beam: Rc::default() }
    }
}

impl Look {
    /// 한쪽에만 글이 있으면(새 파일, 지운 파일) 나눌 것이 없다.
    pub fn split(&self, shown: &Shown) -> bool {
        self.split && self.wide && !shown.old.is_empty() && !shown.now.is_empty()
    }

    pub fn places(&self, shown: &Shown) -> Vec<Place> {
        places(&shown.parts, &self.opened, self.split(shown))
    }

    pub fn go(&mut self, change: Option<usize>) {
        self.spot = change;
        self.land.set(change);
    }

    pub fn measure(&mut self, shown: &Shown) {
        self.longest = shown.old.iter().chain(&shown.now).map(cells).max().unwrap_or(0);
    }

    /// 다른 파일을 처음부터 본다.
    pub fn reset(&mut self) {
        self.opened.clear();
        self.go(None);
        self.scroll.set_offset(Point::default());
    }

    /// 지금 자리에서 다음(step이 1) 또는 이전(-1) 바뀐 곳. 더 없으면 None.
    pub fn neighbor(&self, shown: &Shown, step: isize) -> Option<usize> {
        let places = self.places(shown);
        let changes = places.iter().filter(|place| place.changes()).collect::<Vec<_>>();
        let next = match self.spot {
            Some(spot) => spot.checked_add_signed(step)?,
            None => {
                let passed = changes.iter().filter(|place| place.at < self.beam.get().at - 0.5).count();
                if step > 0 { passed } else { passed.checked_sub(1)? }
            }
        };
        (next < changes.len()).then_some(next)
    }
}

/// 한쪽의 가로 자리. 모두 그림의 왼쪽 끝에서 잰다.
struct Column {
    /// 어느 쪽의 줄인가
    side: usize,
    area: [f32; 2],
    text: [f32; 2],
    /// 줄 번호 칸의 왼쪽 끝과, 어느 쪽의 번호를 적는가
    numbers: Vec<(f32, usize)>,
}

struct Sheet {
    shown: Arc<Shown>,
    places: Vec<Place>,
    split: bool,
    spot: Option<usize>,
    scroll: gpui::ScrollHandle,
    land: Rc<Cell<Option<usize>>>,
    beam: Rc<Cell<Beam>>,
    below: f32,
    theme: Theme,
    desk: WeakEntity<Desk>,
}

impl Sheet {
    fn columns(&self, width: f32) -> Vec<Column> {
        if self.split {
            let half = (width - RIBBON) / 2.;
            let right = half + RIBBON;
            return vec![
                Column { side: 0, area: [0., half], text: [0., half - NUMBERS], numbers: vec![(half - NUMBERS, 0)] },
                Column { side: 1, area: [right, width], text: [right + NUMBERS, width - MARKS], numbers: vec![(right, 1)] },
            ];
        }
        let sides = [&self.shown.old, &self.shown.now].into_iter().enumerate().filter(|(_, lines)| !lines.is_empty()).map(|(side, _)| side);
        let numbers = sides.enumerate().map(|(i, side)| (i as f32 * NUMBERS, side)).collect::<Vec<_>>();
        let text = [numbers.len() as f32 * NUMBERS, width - MARKS];
        [0, 1].map(|side| Column { side, area: [0., width], text, numbers: numbers.clone() }).into()
    }

    /// 화면의 높이에 맞춰 스크롤과 각 쪽의 자리를 정한다.
    fn settle(&self, tall: f32) -> [f32; 2] {
        let total = length(&self.places);
        let asked = self.land.take().and_then(|change| self.places.iter().filter(|place| place.changes()).nth(change)).map(|place| place.at);
        // 나란히 보기와 한 줄로 보기를 오가도 보던 곳이 남는다.
        let last = self.beam.get();
        let kept = || self.places.get(last.part).filter(|_| last.split != self.split).map(|place| place.at + last.inside.min(place.tall));
        if let Some(at) = asked.or_else(kept) {
            self.scroll.set_offset(point(px(0.), px(-landing(at, total, tall) * ROW)));
        }
        let scrolled = (-f32::from(self.scroll.offset().y) / ROW).clamp(0., (total - tall).max(0.));
        let at = scrolled + tall * BEAM;
        let part = self.places.iter().rposition(|place| place.at <= at).unwrap_or(0);
        self.beam.set(Beam { split: self.split, at, part, inside: at - self.places.get(part).map_or(0., |place| place.at) });
        if self.split { slides(&self.places, scrolled, tall) } else { [scrolled; 2] }
    }

    /// 접어 둔 줄. 누르면 펼친다.
    fn folds(&self, bounds: Bounds<Pixels>, slides: [f32; 2], window: &mut Window) -> Vec<(usize, Hitbox)> {
        let mut out = vec![];
        for column in self.columns(bounds.size.width.into()) {
            for place in self.places.iter().filter(|place| place.kind == PartKind::Fold) {
                let y = (place.top[column.side] - slides[column.side]) * ROW;
                if y > -ROW && y < f32::from(bounds.size.height) {
                    out.push((place.first[0], window.insert_hitbox(area(bounds, column.area, [y, y + ROW]), HitboxBehavior::Normal)));
                }
            }
        }
        out
    }

    fn paint(&self, bounds: Bounds<Pixels>, slides: [f32; 2], window: &mut Window, cx: &mut App) {
        let theme = &self.theme;
        let [width, height] = [bounds.size.width, bounds.size.height].map(f32::from);
        let columns = self.columns(width);
        let slid = self.scroll.offset().x;
        let spot = self.spot.and_then(|spot| self.places.iter().filter(|place| place.changes()).nth(spot)).map(|place| place.at);
        for place in &self.places {
            if place.kind == PartKind::Same {
                continue;
            }
            let on = spot == Some(place.at);
            let mut spans = [[0.; 2]; 2];
            for column in &columns {
                let y = (place.top[column.side] - slides[column.side]) * ROW;
                let span = [y, y + place.rows[column.side] as f32 * ROW];
                spans[column.side] = span;
                // 한 줄로 늘어놓을 때 뺀 줄은 회색, 더한 줄은 바뀐 것의 색으로 가른다.
                let kind = if !self.split && place.kind == PartKind::Changed && column.side == 0 { PartKind::Removed } else { place.kind };
                if place.rows[column.side] > 0 {
                    paint(area(bounds, column.area, span), theme.change(kind), window);
                } else if self.split {
                    // 이쪽에는 없는 줄: 있었을 자리에 선만 긋는다.
                    spans[column.side] = [y - 1., y + 1.];
                    paint(area(bounds, column.area, spans[column.side]), theme.change_strong(kind), window);
                }
                if on && place.rows[column.side] > 0 {
                    for y in span {
                        paint(area(bounds, column.area, [y - 0.5, y + 0.5]), theme.change_line(kind), window);
                    }
                }
            }
            if self.split {
                let [left, right] = spans;
                if left[0].min(right[0]) < height && left[1].max(right[1]) > 0. {
                    ribbon(bounds, [columns[0].area[1], columns[1].area[0]], [left, right], theme.change(place.kind), on.then(|| theme.change_line(place.kind)), window);
                }
            }
        }
        for column in &columns {
            let lines = if column.side == 0 { &self.shown.old } else { &self.shown.now };
            for place in &self.places {
                // 한 줄로 늘어놓을 때 그대로인 줄은 후의 것만 적는다.
                if !self.split && column.side == 0 && !place.changes() {
                    continue;
                }
                let top = place.top[column.side] - slides[column.side];
                let shown = (-top).max(0.) as usize..(height / ROW - top).ceil().clamp(0., place.rows[column.side] as f32) as usize;
                for i in shown {
                    let y = (top + i as f32) * ROW;
                    let band = |x: [f32; 2]| area(bounds, x, [y, y + ROW]);
                    if place.kind == PartKind::Fold {
                        let hidden = self.shown.parts.iter().find(|part| part.old.0 == place.first[0] && part.kind == PartKind::Fold).map_or(0, |part| part.old.1);
                        let text = if self.split && column.side == 0 { format!("⋯  {hidden} lines") } else if self.split { "⋯".into() } else { format!("⋯  {hidden} lines") };
                        write(&[(text.as_str(), theme.muted, None)], band(column.text), px(PAD), window, cx);
                        continue;
                    }
                    for (x, side) in &column.numbers {
                        if !self.split && place.changes() && *side != column.side {
                            continue;
                        }
                        let number = (place.first[*side] + i + 1).to_string();
                        let cell = band([*x, *x + NUMBERS]);
                        number_in(number, cell, theme.faint, window, cx);
                    }
                    let Some(line) = lines.get(place.first[column.side] + i) else { continue };
                    let marked = if self.split || place.kind != PartKind::Changed || column.side == 1 { place.kind } else { PartKind::Removed };
                    let pieces = line.iter().map(|piece| (piece.text.as_ref(), piece.look.map_or(theme.ink, |look| theme.code(look)), piece.mark.then(|| theme.change_strong(marked)))).collect::<Vec<_>>();
                    write(&pieces, band(column.text), px(PAD) + slid, window, cx);
                }
            }
        }
        self.marks(bounds, window);
    }

    /// 오른쪽 끝의 눈금: 파일 전체에서 바뀐 곳과 지금 보이는 곳.
    fn marks(&self, bounds: Bounds<Pixels>, window: &mut Window) {
        let [width, height] = [f32::from(bounds.size.width), f32::from(bounds.size.height)];
        let total = length(&self.places);
        if total * ROW <= height {
            return;
        }
        let scrolled = (-f32::from(self.scroll.offset().y) / ROW).clamp(0., (total - height / ROW).max(0.));
        let x = [width - MARKS, width];
        let y = |row: f32| row / total * height;
        paint(area(bounds, x, [y(scrolled), y(scrolled + height / ROW)]), gpui::Rgba { a: 0.08, ..self.theme.ink }, window);
        for place in self.places.iter().filter(|place| place.changes()) {
            let top = y(place.at);
            paint(area(bounds, [width - MARKS + 3., width - 3.], [top, (top + 3.).max(y(place.at + place.tall))]), self.theme.change_line(place.kind), window);
        }
    }
}

fn area(bounds: Bounds<Pixels>, x: [f32; 2], y: [f32; 2]) -> Bounds<Pixels> {
    Bounds { origin: bounds.origin + point(px(x[0]), px(y[0])), size: size(px(x[1] - x[0]), px(y[1] - y[0])) }
}

fn paint(bounds: Bounds<Pixels>, color: Rgba, window: &mut Window) {
    window.paint_quad(fill(bounds, color));
}

/// 양쪽의 바뀐 곳을 잇는 띠.
fn ribbon(bounds: Bounds<Pixels>, [x0, x1]: [f32; 2], [left, right]: [[f32; 2]; 2], color: Rgba, edge: Option<Rgba>, window: &mut Window) {
    let at = |x: f32, y: f32| bounds.origin + point(px(x), px(y));
    let middle = (x0 + x1) / 2.;
    let mut band = PathBuilder::fill();
    band.move_to(at(x0, left[0]));
    band.cubic_bezier_to(at(x1, right[0]), at(middle, left[0]), at(middle, right[0]));
    band.line_to(at(x1, right[1]));
    band.cubic_bezier_to(at(x0, left[1]), at(middle, right[1]), at(middle, left[1]));
    band.close();
    if let Ok(path) = band.build() {
        window.paint_path(path, color);
    }
    let Some(edge) = edge else { return };
    for side in [0, 1] {
        let mut line = PathBuilder::stroke(px(1.));
        line.move_to(at(x0, left[side]));
        line.cubic_bezier_to(at(x1, right[side]), at(middle, left[side]), at(middle, right[side]));
        if let Ok(path) = line.build() {
            window.paint_path(path, edge);
        }
    }
}

fn runs(pieces: &[(&str, Rgba, Option<Rgba>)]) -> (SharedString, Vec<TextRun>) {
    let text = pieces.iter().map(|(text, ..)| *text).collect::<String>();
    let runs = pieces
        .iter()
        .map(|(text, color, mark)| TextRun { len: text.len(), font: font(MONO), color: Hsla::from(*color), background_color: mark.map(Hsla::from), underline: None, strikethrough: None })
        .collect();
    (text.into(), runs)
}

/// 한 줄을 cell 안에만 적는다. indent: 왼쪽 끝에서 떨어진 만큼.
fn write(pieces: &[(&str, Rgba, Option<Rgba>)], cell: Bounds<Pixels>, indent: Pixels, window: &mut Window, cx: &mut App) {
    let (text, runs) = runs(pieces);
    let line = window.text_system().shape_line(text, px(TEXT), &runs, None);
    let origin = cell.origin + point(indent, px(0.));
    window.with_content_mask(Some(gpui::ContentMask { bounds: cell }), |window| {
        line.paint_background(origin, px(ROW), TextAlign::Left, None, window, cx).ok();
        line.paint(origin, px(ROW), TextAlign::Left, None, window, cx).ok();
    });
}

fn number_in(number: String, cell: Bounds<Pixels>, color: Rgba, window: &mut Window, cx: &mut App) {
    let (text, runs) = runs(&[(&number, color, None)]);
    let line = window.text_system().shape_line(text, px(TEXT), &runs, None);
    line.paint(point(cell.right() - px(10.) - line.width(), cell.top()), px(ROW), TextAlign::Left, None, window, cx).ok();
}

impl Desk {
    /// below: 아래쪽 칸에 가린 높이. 끝까지 내리면 마지막 줄이 그 위에 온다.
    pub fn diff(&self, shown: &Arc<Shown>, below: f32, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let look = &self.look;
        let split = look.split(shown);
        let sheet = Rc::new(Sheet {
            shown: shown.clone(),
            places: look.places(shown),
            split,
            spot: look.spot,
            scroll: look.scroll.clone(),
            land: look.land.clone(),
            beam: look.beam.clone(),
            below,
            theme: *theme,
            desk: cx.weak_entity(),
        });
        let text = window.text_system();
        let cell = text.ch_advance(text.resolve_font(&font(MONO)), px(TEXT)).unwrap_or(px(TEXT * 0.6));
        let longest = cell * look.longest as f32 + px(PAD * 2. + MARKS);
        let rows = px(length(&sheet.places) * ROW + below);
        // 글 칸은 화면의 반(또는 전부)에서 줄 번호와 띠를 뺀 폭이다. 가장 긴 줄이 그보다 길면 그만큼 옆으로 밀린다.
        let (part, taken) = if split { (0.5, NUMBERS + RIBBON / 2.) } else { (0., NUMBERS * [&shown.old, &shown.now].iter().filter(|lines| !lines.is_empty()).count() as f32) };
        let scroller = div()
            .id("code")
            .absolute()
            .size_full()
            .overflow_scroll()
            .track_scroll(&look.scroll)
            .on_scroll(cx.listener(|this, _, _, cx| {
                this.look.spot = None;
                cx.notify();
            }))
            .flex()
            .child(div().flex_none().w(relative(part)).h(rows))
            .child(div().flex_none().w(longest + px(taken)).h(rows));
        let painter = sheet.clone();
        let picture = canvas(
            move |bounds, window, _| {
                let slides = sheet.settle((f32::from(bounds.size.height) - sheet.below) / ROW);
                (slides, sheet.folds(bounds, slides, window))
            },
            move |bounds, (slides, folds), window, cx| {
                window.with_content_mask(Some(gpui::ContentMask { bounds }), |window| painter.paint(bounds, slides, window, cx));
                for (_, hitbox) in &folds {
                    window.set_cursor_style(CursorStyle::PointingHand, hitbox);
                }
                let desk = painter.desk.clone();
                window.on_mouse_event(move |event: &MouseDownEvent, phase, window, cx| {
                    if !phase.bubble() || event.button != MouseButton::Left {
                        return;
                    }
                    let Some((fold, _)) = folds.iter().find(|(_, hitbox)| hitbox.is_hovered(window)) else { return };
                    desk.update(cx, |this, cx| {
                        this.look.opened.insert(*fold);
                        cx.notify();
                    })
                    .ok();
                });
            },
        )
        .absolute()
        .size_full();
        div().relative().flex_1().min_h_0().child(scroller).child(picture).into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(kind: PartKind, old: (usize, usize), now: (usize, usize)) -> Part {
        Part { kind, old, now }
    }

    fn sample() -> Vec<Part> {
        vec![
            part(PartKind::Fold, (0, 50), (0, 50)),
            part(PartKind::Same, (50, 4), (50, 4)),
            part(PartKind::Changed, (54, 2), (54, 10)),
            part(PartKind::Same, (56, 30), (64, 30)),
            part(PartKind::Removed, (86, 5), (94, 0)),
            part(PartKind::Same, (91, 40), (94, 40)),
        ]
    }

    #[test]
    fn faces_the_same_lines_at_the_beam() {
        let places = places(&sample(), &HashSet::new(), true);
        assert_eq!(length(&places), 1. + 4. + 10. + 30. + 5. + 40.);
        // 처음과 끝에서는 양쪽 모두 처음과 끝이 보인다.
        assert_eq!(slides(&places, 0., 30.), [0., 0.]);
        assert_eq!(slides(&places, length(&places) - 30., 30.), [82. - 30., 85. - 30.]);
        // 짧은 쪽은 긴 쪽이 다 지나갈 때까지 기다린다.
        let after = slides(&places, 10., 30.);
        assert_eq!([after[0] + 10., after[1] + 10.], [12., 20.]);
        for step in 0..600 {
            let [a, b] = [step, step + 1].map(|i| slides(&places, i as f32 / 10., 30.));
            assert!((0..2).all(|side| a[side] <= b[side] && b[side] - a[side] < 0.11), "{a:?} {b:?}");
        }
    }

    #[test]
    fn lands_each_change_on_the_beam_and_stays_inside() {
        let places = places(&sample(), &HashSet::new(), true);
        let changes = places.iter().filter(|place| place.changes()).collect::<Vec<_>>();
        assert_eq!(landing(changes[0].at, length(&places), 30.), 0.);
        assert_eq!(landing(changes[1].at, length(&places), 30.), 35.);
        assert_eq!(landing(changes[1].at, 20., 30.), 0.);
    }

    #[test]
    fn opens_folds_and_stacks_both_sides_in_one_column() {
        let opened = HashSet::from([0]);
        assert_eq!(length(&places(&sample(), &opened, true)), 50. + 4. + 10. + 30. + 5. + 40.);
        let one = places(&sample(), &HashSet::new(), false);
        assert_eq!(length(&one), 1. + 4. + 12. + 30. + 5. + 40.);
        assert_eq!([one[2].top, one[4].top], [[5., 7.], [47., 52.]]);
    }
}
