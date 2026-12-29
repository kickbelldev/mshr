//! 작업 그래프. 자리와 문구는 다리가 정해서 오고, 여기서는 배율과 스크롤만 다룬다.

use gpui::{
    AnyElement, App, Bounds, Context, Div, FontWeight, MouseButton, MouseDownEvent, MouseMoveEvent, PathBuilder, PinchEvent, Pixels, Point, ScrollEvent,
    SharedString, Stateful, Window, canvas, div, hsla, point, prelude::*, px,
};

use crate::{
    app::Desk,
    parts::{icon, mark, status},
    scene::{Cell, Direction, Edge, EdgeTone, Item, Map, Row, Step, Table, Tone},
    theme::{MONO, Theme, loud, mix},
};

const MAX_SCALE: f32 = 1.6;
const MIN_SCALE: f32 = 0.3;
/// 처음 배율은 제목이 읽히는 데까지만 줄인다 (graph.tsx의 MIN_AUTO_SCALE).
const MIN_AUTO_SCALE: f32 = 0.9;
const ROW: f32 = 28.;
const HEAD: f32 = 32.;

#[derive(Clone, Copy, PartialEq)]
pub enum Zoom {
    /// 폭에 맞추되 읽을 수 있는 만큼만
    Auto,
    /// 전체 폭이 보이게
    Fit,
    By(f32),
}

impl Zoom {
    pub fn scale(self, map: &Map, room: f32) -> f32 {
        let fitted = (room / map.width).min(1.);
        match self {
            Self::Auto => fitted.max(MIN_AUTO_SCALE),
            Self::Fit => fitted,
            Self::By(scale) => scale,
        }
    }
}

pub struct Pan {
    from: Point<Pixels>,
    offset: Point<Pixels>,
}

impl Desk {
    /// 보고 있던 곳(at)이 화면의 같은 자리에 남게 배율을 바꾼다.
    pub fn zoom_to(&mut self, scale: f32, at: Option<Point<Pixels>>, cx: &mut Context<Self>) {
        let before = self.scale;
        let scale = scale.clamp(MIN_SCALE, MAX_SCALE);
        self.zoom = Zoom::By(scale);
        let view = self.scroll.bounds();
        let at = at.unwrap_or(view.center()) - view.origin;
        let offset = self.scroll.offset();
        self.scroll.set_offset(at - (at - offset) * (scale / before));
        self.scale = scale;
        cx.notify();
    }

    pub fn graph(&mut self, map: &Map, room: f32, theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
        let scale = self.zoom.scale(map, room);
        self.scale = scale;
        if let Some(id) = self.reveal.take() {
            self.show(map, &id, scale);
        }
        let look = Look { theme: *theme, scale };
        let board = div()
            .relative()
            .flex_none()
            .w(px(map.width * scale))
            .h(px(map.height * scale))
            .child(edges(map.edges.clone(), look))
            .children(map.cells.iter().map(|cell| self.cell(cell, look, cx)));
        div()
            .id("graph")
            .size_full()
            .overflow_scroll()
            .track_scroll(&self.scroll)
            .bg(theme.bg)
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, event: &MouseDownEvent, window, cx| {
                    window.focus(&this.focus, cx);
                    this.pan = Some(Pan { from: event.position, offset: this.scroll.offset() });
                }),
            )
            .on_mouse_move(cx.listener(|this, event: &MouseMoveEvent, _, cx| {
                let Some(pan) = &this.pan else { return };
                if event.dragging() {
                    this.scroll.set_offset(pan.offset + (event.position - pan.from));
                    cx.notify();
                } else {
                    this.pan = None;
                }
            }))
            .on_pinch(cx.listener(|this, event: &PinchEvent, _, cx| this.zoom_to(this.scale * (1. + event.delta), Some(event.position), cx)))
            .on_scroll(cx.listener(|this, event: &ScrollEvent, window, cx| {
                if event.modifiers.secondary(cx) || event.modifiers.control {
                    let by = f32::from(event.delta.pixel_delta(window.line_height()).y) / 200.;
                    this.zoom_to(this.scale * (1. + by.clamp(-0.1, 0.1)), Some(event.position), cx);
                    cx.stop_propagation();
                }
            }))
            .child(
                div()
                    .flex()
                    .min_w_full()
                    .min_h_full()
                    .items_start()
                    // 남는 자리는 여백이 나눠 갖는다. 가운데 맞춤(justify_center)은 넘치는 그래프의 왼쪽을 스크롤할 수 없게 자른다.
                    .child(if map.direction == Direction::Right { board.m_auto() } else { board.mx_auto() }),
            )
            .into_any_element()
    }

    /// 그 작업이 든 칸이 보이게 옮긴다. 이미 보이면 그대로 둔다.
    fn show(&self, map: &Map, id: &str, scale: f32) {
        let holds = |cell: &&Cell| {
            cell.item.as_ref().is_some_and(|item| &*item.row.id == id)
                || cell.table.as_ref().is_some_and(|table| table.rows.iter().flat_map(|row| &row.items).any(|item| &*item.row.id == id))
        };
        let Some(cell) = map.cells.iter().find(holds) else { return };
        let view = self.scroll.bounds().size;
        let nearest = |offset: Pixels, start: f32, length: f32, room: Pixels, whole: f32| {
            let whole = px(whole * scale);
            if whole <= room {
                return offset;
            }
            let (start, end) = (px(start * scale) - px(16.), px((start + length) * scale) + px(16.));
            if start + offset < px(0.) {
                -start
            } else if end + offset > room {
                (room - end).min(px(0.))
            } else {
                offset
            }
        };
        let offset = self.scroll.offset();
        self.scroll.set_offset(point(
            nearest(offset.x, cell.x, cell.width, view.width, map.width),
            nearest(offset.y, cell.y, cell.height, view.height, map.height),
        ));
    }

    fn cell(&self, cell: &Cell, look: Look, cx: &mut Context<Self>) -> AnyElement {
        let Look { theme, .. } = look;
        let s = |value: f32| look.px(value);
        let place = |this: Div| this.absolute().left(s(cell.x)).top(s(cell.y)).w(s(cell.width)).h(s(cell.height));
        if let Some(item) = &cell.item {
            return place(div()).child(self.card(item, look, cx)).into_any_element();
        }
        let Some(table) = &cell.table else { return div().into_any_element() };
        let dim = table.rows.iter().flat_map(|row| &row.items).all(|item| item.dim);
        place(div())
            .rounded(s(10.))
            .border_1()
            .border_color(theme.line)
            .bg(theme.panel)
            .shadow(soft())
            .when(dim, |this| this.opacity(0.35))
            .child(self.table(table, look, cx))
            .children(table.fresh.then(|| fresh(look)))
            .into_any_element()
    }

    fn pick(&self, id: &SharedString, cx: &mut Context<Self>) -> impl Fn(&gpui::ClickEvent, &mut Window, &mut App) + 'static {
        let id = id.clone();
        cx.listener(move |this, _, _, cx| this.pick_task(&id, cx))
    }

    fn card(&self, item: &Item, look: Look, cx: &mut Context<Self>) -> Stateful<Div> {
        let Look { theme, .. } = look;
        let s = |value: f32| look.px(value);
        let row = &item.row;
        let waiting = row.tone == Tone::Pending;
        let (tile, color) = theme.tile(row.tone, &row.look);
        let hover = theme.muted;
        div()
            .id(row.id.clone())
            .size_full()
            .flex()
            .items_center()
            .gap(s(10.))
            .pr(s(11.))
            .rounded(s(10.))
            .border_1()
            .border_color(if item.selected { theme.ink } else { theme.line })
            .bg(if waiting { mix(theme.panel, 0.45, theme.bg) } else { theme.panel })
            .when(!waiting, |this| this.shadow(soft()))
            .when(item.selected, |this| this.shadow(ring(theme.ink.into())))
            .when(item.dim, |this| this.opacity(0.35))
            .hover(|style| if item.selected { style.opacity(1.) } else { style.opacity(1.).border_color(hover) })
            .cursor_pointer()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(self.pick(&row.id, cx))
            .child(div().flex().flex_none().items_center().justify_center().h_full().w(s(34.)).rounded_l(s(9.)).bg(tile).child(status(row, 16. * look.scale, color)))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .gap(s(2.))
                    .child(
                        div()
                            .text_size(s(if row.mono { 12.5 } else { 13. }))
                            .line_height(s(17.))
                            .font_weight(if waiting || row.tone == Tone::Blocked { FontWeight::MEDIUM } else { FontWeight::SEMIBOLD })
                            .when(row.mono, |this| this.font_family(MONO))
                            .line_clamp(2)
                            .child(row.title.clone()),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(s(6.))
                            .text_size(s(11.5))
                            .line_height(s(16.))
                            .text_color(theme.muted)
                            .child(mark(&row.mark, 14. * look.scale, &theme))
                            .children(row.by.clone().map(|by| div().min_w_0().truncate().child(by)))
                            .child(div().flex_1())
                            .child(said(row, look)),
                    ),
            )
            .children(item.fresh.then(|| fresh(look)))
    }

    fn table(&self, table: &Table, look: Look, cx: &mut Context<Self>) -> Div {
        let Look { theme, .. } = look;
        let s = |value: f32| look.px(value);
        let line = |height: f32| div().flex().flex_none().items_center().h(s(height)).text_size(s(12.5)).line_height(s(18.));
        let mut head = line(HEAD).text_size(s(11.5)).text_color(theme.muted);
        head = if table.labeled {
            head.child(div().flex_none().w(s(table.label_width)).px(s(9.)).text_color(theme.ink).font_weight(FontWeight::SEMIBOLD).child(format!("×{}", table.count)))
                .children(table.columns.iter().zip(&table.column_widths).map(|(column, width)| {
                    div()
                        .flex()
                        .flex_none()
                        .items_center()
                        .gap(s(5.))
                        .w(s(*width))
                        .px(s(9.))
                        .child(mark(&column.mark, 14. * look.scale, &theme))
                        .child(div().min_w_0().truncate().child(column.label.clone()))
                }))
        } else {
            head.child(div().px(s(9.)).text_color(theme.ink).font_weight(FontWeight::SEMIBOLD).child(table.name.clone()))
        };
        let rule = move |this: Div| this.border_t_1().border_color(theme.line);
        let mut body = div().flex().flex_col().size_full().overflow_hidden().rounded(s(9.)).child(head);
        for branch in &table.rows {
            let all_dim = branch.items.iter().all(|item| item.dim);
            body = body.child(
                rule(line(ROW))
                    .children(branch.label.clone().map(|label| {
                        div()
                            .flex()
                            .flex_none()
                            .items_center()
                            .gap(s(5.))
                            .w(s(table.label_width))
                            .pl(s(10.))
                            .pr(s(6.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .when(all_dim, |this| this.opacity(0.35))
                            .child(div().min_w_0().truncate().child(label))
                            .children(branch.fresh.then(|| div().flex_none().size(s(6.)).rounded_full().bg(theme.ink)))
                    }))
                    .children(branch.items.iter().zip(&table.column_widths).map(|(item, width)| self.slot(item, *width, table.labeled, branch.items.len() == 1, look, cx))),
            );
        }
        if let Some(fold) = &table.fold {
            let id = table.id.clone();
            let hover = theme.sunken;
            body = body.child(
                rule(line(ROW))
                    .id(SharedString::from(format!("fold/{id}")))
                    .justify_center()
                    .text_size(s(11.5))
                    .text_color(theme.muted)
                    .font_weight(FontWeight::SEMIBOLD)
                    .cursor_pointer()
                    .hover(move |style| style.bg(hover))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(move |this, _, _, _| this.send(crate::scene::Command::Fold { id: id.clone() })))
                    .child(fold.label.clone()),
            );
        }
        body
    }

    fn slot(&self, item: &Item, width: f32, labeled: bool, single: bool, look: Look, cx: &mut Context<Self>) -> Stateful<Div> {
        let Look { theme, .. } = look;
        let s = |value: f32| look.px(value);
        let row = &item.row;
        let hover = theme.sunken;
        let color = match row.tone {
            Tone::Done if &*row.look == "done" => theme.tone(Tone::Done),
            Tone::Done | Tone::Pending | Tone::Removed => theme.muted,
            tone => theme.tone_text(tone),
        };
        div()
            .id(row.id.clone())
            .flex()
            .flex_none()
            .items_center()
            .gap(s(6.))
            .h_full()
            .w(s(width))
            .px(s(8.))
            .text_size(s(11.5))
            .text_color(theme.muted)
            .when(loud(row.tone), |this| this.bg(mix(theme.tone(row.tone), 0.1, theme.panel)))
            .when(item.dim, |this| this.opacity(0.35))
            .when(item.selected, |this| this.rounded(s(5.)).border_2().border_color(theme.ink))
            .cursor_pointer()
            .hover(move |style| style.bg(hover))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(self.pick(&row.id, cx))
            .child(status(row, 14. * look.scale, color))
            .when(!labeled, |this| {
                this.child(mark(&row.mark, 14. * look.scale, &theme)).child(
                    div().flex_1().min_w_0().truncate().text_size(s(12.5)).text_color(theme.ink).font_weight(FontWeight::MEDIUM).child(row.title.clone()),
                )
            })
            .children(row.by.clone().filter(|_| single).map(|by| div().min_w_0().truncate().child(by)))
            .when(row.tone != Tone::Pending, |this| this.child(said(row, look)))
    }
}

#[derive(Clone, Copy)]
struct Look {
    theme: Theme,
    scale: f32,
}

impl Look {
    fn px(self, value: f32) -> Pixels {
        px(value * self.scale)
    }
}

fn said(row: &Row, look: Look) -> Div {
    crate::parts::note(row, &look.theme)
}

fn soft() -> Vec<gpui::BoxShadow> {
    vec![gpui::BoxShadow { color: hsla(0., 0., 0., 0.04), offset: point(px(0.), px(1.)), blur_radius: px(2.), spread_radius: px(0.), inset: false }]
}

fn ring(color: gpui::Hsla) -> Vec<gpui::BoxShadow> {
    vec![gpui::BoxShadow { color, offset: Point::default(), blur_radius: px(0.), spread_radius: px(1.), inset: false }]
}

fn fresh(look: Look) -> Div {
    let s = |value: f32| look.px(value);
    div()
        .absolute()
        .top(s(-8.))
        .right(s(8.))
        .px(s(6.))
        .rounded(s(4.))
        .bg(look.theme.ink)
        .text_color(look.theme.panel)
        .text_size(s(10.5))
        .line_height(s(15.))
        .font_weight(FontWeight::SEMIBOLD)
        .child("new")
}

fn edges(edges: Vec<Edge>, look: Look) -> impl IntoElement {
    canvas(
        |_, _, _| {},
        move |bounds: Bounds<Pixels>, _, window: &mut Window, _: &mut App| {
            let Look { theme, .. } = look;
            let at = |x: f32, y: f32| bounds.origin + point(look.px(x), look.px(y));
            for edge in &edges {
                let (color, width) = match edge.tone {
                    EdgeTone::Plain => (theme.line_strong.into(), 1.5),
                    EdgeTone::Hot => (gpui::Hsla::from(theme.ink), 2.),
                    EdgeTone::Dim => (gpui::Hsla::from(theme.line_strong).opacity(0.45), 1.5),
                };
                let mut line = PathBuilder::stroke(look.px(width));
                let mut end = [0.; 2];
                let mut before = end;
                for step in &edge.d {
                    match *step {
                        Step::Move([x, y]) => {
                            line.move_to(at(x, y));
                            end = [x, y];
                        }
                        Step::Line([x, y]) => {
                            line.line_to(at(x, y));
                            before = end;
                            end = [x, y];
                        }
                        Step::Curve([ax, ay, bx, by, x, y]) => {
                            line.cubic_bezier_to(at(x, y), at(ax, ay), at(bx, by));
                            before = [bx, by];
                            end = [x, y];
                        }
                    }
                }
                if let Ok(path) = line.build() {
                    window.paint_path(path, color);
                }
                // 화살표: 마지막 직선 방향으로, 끝에서 8만큼.
                let (dx, dy) = (end[0] - before[0], end[1] - before[1]);
                let length = dx.hypot(dy).max(0.001);
                let (dx, dy) = (dx / length, dy / length);
                let tail = [end[0] - dx * 8., end[1] - dy * 8.];
                let tip = [end[0] - dx, end[1] - dy];
                let mut head = PathBuilder::fill();
                head.add_polygon(&[at(tail[0] - dy * 3.5, tail[1] + dx * 3.5), at(tip[0], tip[1]), at(tail[0] + dy * 3.5, tail[1] - dx * 3.5)], true);
                if let Ok(path) = head.build() {
                    window.paint_path(path, color);
                }
            }
        },
    )
    .absolute()
    .size_full()
}

/// 배율 조절. 그래프 오른쪽 위에 떠 있다.
impl Desk {
    pub fn zoom_bar(&self, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let hover = theme.sunken;
        let part = |id: &'static str, width: f32| {
            div().id(id).flex().items_center().justify_center().h(px(26.)).min_w(px(width)).px(px(6.)).rounded(px(5.)).cursor_pointer().hover(move |style| style.bg(hover))
        };
        div()
            .absolute()
            .top(px(12.))
            .right(px(16.))
            .flex()
            .occlude()
            .p(px(2.))
            .rounded(px(8.))
            .border_1()
            .border_color(theme.line)
            .bg(theme.panel)
            .text_size(px(12.5))
            .text_color(theme.muted)
            .child(part("out", 26.).child(icon("M6 12h12", 14., 2., theme.muted)).on_click(cx.listener(|this, _, _, cx| this.zoom_to(this.scale - 0.1, None, cx))))
            .child(part("whole", 44.).child(format!("{:.0}%", self.scale * 100.)).on_click(cx.listener(|this, _, _, cx| this.zoom_to(1., None, cx))))
            .child(part("in", 26.).child(icon("M6 12h12M12 6v12", 14., 2., theme.muted)).on_click(cx.listener(|this, _, _, cx| this.zoom_to(this.scale + 0.1, None, cx))))
            .child(
                part("fit", 26.)
                    .child("Fit")
                    .when(self.zoom == Zoom::Fit, |this| this.bg(theme.sunken).text_color(theme.ink))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.zoom = Zoom::Fit;
                        cx.notify();
                    })),
            )
    }
}
