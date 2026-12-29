//! 작업 그래프. 자리와 문구는 다리가 정해서 오고, 여기서는 배율과 스크롤만 다룬다.

use gpui::{
    AnyElement, App, Bounds, Context, Div, Element, ElementId, FontWeight, GlobalElementId, Hsla, InspectorElementId, LayoutId, MouseButton, MouseDownEvent,
    MouseMoveEvent, PathBuilder, PinchEvent, Pixels, Point, ScrollEvent, SharedString, Size, Stateful, Window, canvas, div, point, prelude::*, px, size,
};

use crate::{
    app::Desk,
    dock,
    parts::{FIT, MINUS, PLUS, lifted, mark, note, plain, status, u},
    scene::{Ask, Cell, Command, Direction, Edge, EdgeTone, Item, Map, Step, Table, Tone},
    theme::{MONO, Theme, loud, mix},
};

const MAX_SCALE: f32 = 1.6;
const MIN_SCALE: f32 = 0.3;
/// 처음 배율은 제목이 읽히는 데까지만 줄인다 (graph.tsx의 MIN_AUTO_SCALE).
const MIN_AUTO_SCALE: f32 = 0.9;
const ROW: f32 = 28.;
const HEAD: f32 = 32.;
/// 고른 작업과 이어지지 않은 것의 흐린 정도.
const DIM: f32 = 0.35;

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

/// 안의 길이(parts::u)를 배율만큼 키워 그린다.
struct Scaled {
    scale: f32,
    board: AnyElement,
}

impl Scaled {
    fn within<R>(&mut self, window: &mut Window, draw: impl FnOnce(&mut AnyElement, &mut Window) -> R) -> R {
        let rem = window.rem_size() * self.scale;
        window.with_rem_size(Some(rem), |window| draw(&mut self.board, window))
    }
}

impl Element for Scaled {
    type RequestLayoutState = ();
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, ()) {
        (self.within(window, |board, window| board.request_layout(window, cx)), ())
    }

    fn prepaint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, _: Bounds<Pixels>, _: &mut (), window: &mut Window, cx: &mut App) {
        self.within(window, |board, window| {
            board.prepaint(window, cx);
        });
    }

    fn paint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, _: Bounds<Pixels>, _: &mut (), _: &mut (), window: &mut Window, cx: &mut App) {
        self.within(window, |board, window| board.paint(window, cx));
    }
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

    /// covered: 오른쪽과 아래에 떠 있는 것이 가리는 폭과 높이. 그만큼 더 스크롤할 수 있다.
    pub fn graph(&mut self, map: &Map, room: f32, covered: [f32; 2], theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
        let scale = self.zoom.scale(map, room);
        self.scale = scale;
        self.covered = covered;
        if let Some(id) = self.reveal.take_if(|id| {
            // 처음 그릴 때는 아직 창의 크기를, 물음이 있는 카드는 재기 전의 높이를 모른다. 알 때까지 미룬다.
            let ask = map.asks.iter().find(|ask| ask.id.as_ref() == Some(id) && map.cells.iter().any(|cell| cell.ask.as_ref() == Some(&ask.key)));
            !self.scroll.bounds().is_empty() && covered[1] != dock::GAP && ask.is_none_or(|ask| self.measured.contains(&ask.key))
        }) {
            self.show(map, &id, scale);
        }
        let board = div()
            .relative()
            .flex_none()
            .w(u(map.width))
            .h(u(map.height))
            .text_size(u(13.))
            .line_height(u(18.))
            .child(edges(map.edges.clone(), *theme, scale))
            .children(map.cells.iter().map(|cell| self.cell(map, cell, theme, cx)));
        let board = div().flex_none().child(Scaled { scale, board: board.into_any_element() });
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
            // 스크롤할 수 있는 폭은 바로 아래 자식의 폭이다. 늘어난 만큼 자식도 넓어지게 한다.
            .flex()
            .items_start()
            .child(
                div()
                    .flex()
                    .flex_none()
                    .min_w_full()
                    .min_h_full()
                    .pb(px(covered[1]))
                    .child(
                        div()
                            .flex()
                            .flex_none()
                            .min_w(px(room))
                            .items_start()
                            // 남는 자리는 여백이 나눠 갖는다. 가운데 맞춤(justify_center)은 넘치는 그래프의 왼쪽을 스크롤할 수 없게 자른다.
                            .child(if map.direction == Direction::Right { board.m_auto() } else { board.mx_auto() }),
                    )
                    .child(div().flex_none().w(px(covered[0]))),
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
        let ([x, y], room) = self.frame(map);
        let nearest = |offset: Pixels, margin: Pixels, start: f32, length: f32, room: Pixels| {
            let (start, end) = (margin + px(start * scale) - px(16.), margin + px((start + length) * scale) + px(16.));
            let shift = if end + offset > room { room - end } else { offset };
            // 다 들어가지 않으면 앞쪽부터 보인다.
            if start + shift < px(0.) { -start } else { shift }.min(px(0.))
        };
        let offset = self.scroll.offset();
        self.scroll.set_offset(point(nearest(offset.x, x, cell.x, cell.width, room.width), nearest(offset.y, y, cell.y, cell.height, room.height)));
    }

    /// 그래프가 놓이는 자리의 여백과, 떠 있는 것에 가리지 않는 크기.
    fn frame(&self, map: &Map) -> ([Pixels; 2], Size<Pixels>) {
        let view = self.scroll.bounds().size;
        let [right, below] = self.covered.map(px);
        let spare = |room: Pixels, length: f32| ((room - px(length * self.scale)) / 2.).max(px(0.));
        let y = if map.direction == Direction::Right { spare(view.height - below, map.height) } else { px(0.) };
        ([spare(view.width, map.width), y], size(view.width - right, view.height - below))
    }

    fn cell(&self, map: &Map, cell: &Cell, theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
        let place = div().absolute().left(u(cell.x)).top(u(cell.y)).w(u(cell.width)).h(u(cell.height));
        if let Some(item) = &cell.item {
            let asked = cell.ask.as_ref().and_then(|key| map.asks.iter().find(|ask| ask.key == *key));
            return match asked {
                Some(ask) => self.asking(place, item, ask, cell.height, theme, cx),
                None => place.child(self.card(item, map.draft, theme, cx)),
            }
            .into_any_element();
        }
        let Some(table) = &cell.table else { return div().into_any_element() };
        let dim = table.rows.iter().flat_map(|row| &row.items).all(|item| item.dim);
        place
            .rounded(u(11.))
            .border_1()
            .border_color(if map.draft { theme.edge } else { theme.line_strong })
            .bg(theme.panel)
            .when(map.draft, |this| this.border_dashed())
            .when(dim, |this| this.opacity(DIM))
            .child(self.table(table, theme, cx))
            .children(table.fresh.then(|| fresh(theme)))
            .into_any_element()
    }

    fn pick(&self, id: &SharedString, cx: &mut Context<Self>) -> impl Fn(&gpui::ClickEvent, &mut Window, &mut App) + 'static {
        let id = id.clone();
        cx.listener(move |this, _, _, cx| this.pick_task(&id, cx))
    }

    fn card(&self, item: &Item, draft: bool, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let row = &item.row;
        let todo = matches!(row.tone, Tone::Pending | Tone::Blocked);
        let edge = match row.tone {
            _ if item.selected => theme.ink,
            tone if loud(tone) => theme.tone(tone),
            _ if draft => theme.edge,
            _ => theme.line_strong,
        };
        let hover = theme.muted;
        // 도는 카드는 둘째 줄을 넓게 쓴다: 상태 그림은 제목 옆에 있고, 하는 일을 알면 걸린 시간은 오른쪽 끝으로 간다.
        let working = row.tone == Tone::Working;
        let doing = self.doing.get(&row.id).filter(|_| working).cloned();
        let title = div()
            .flex_1()
            .min_w_0()
            .text_size(u(if row.mono { 12.5 } else { 13. }))
            .line_height(u(17.))
            .font_weight(FontWeight::SEMIBOLD)
            .when(todo && !draft, |this| this.text_color(theme.muted))
            .when(row.mono, |this| this.font_family(MONO))
            .line_clamp(2)
            .child(row.title.clone());
        let line = div().text_size(u(12.)).line_height(u(17.));
        let about = line.text_color(if loud(row.tone) { theme.tone_text(row.tone) } else { theme.faint });
        div()
            .id(row.id.clone())
            .size_full()
            .flex()
            .items_center()
            .gap(u(9.))
            .px(u(11.))
            .rounded(u(11.))
            .border_1()
            .border_color(edge)
            .bg(theme.panel)
            .when(draft, |this| this.border_dashed())
            .when(item.selected, |this| this.shadow(ring(theme.ink.into())))
            .when(item.dim, |this| this.opacity(DIM))
            .hover(|style| if item.selected || loud(row.tone) { style.opacity(1.) } else { style.opacity(1.).border_color(hover) })
            .cursor_pointer()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(self.pick(&row.id, cx))
            .child(mark(&row.mark, 18., theme))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .child(div().flex().items_start().gap(u(9.)).child(title).children(working.then(|| status(row, 16., theme))))
                    .child(match doing {
                        Some(doing) => about
                            .flex()
                            .gap(u(8.))
                            .child(div().flex_1().min_w_0().truncate().text_color(theme.muted).child(doing))
                            .child(div().flex_none().child(item.about.clone())),
                        None => about.truncate().child(item.about.clone()),
                    }),
            )
            .when(!draft && !working, |this| this.child(status(row, 16., theme)))
            .children(item.fresh.then(|| fresh(theme)))
    }

    /// 물음이 있는 카드: 그 자리에서 답한다. 글이 차지하는 높이를 재서 다리에 알리면 다리가 자리를 다시 잡는다.
    fn asking(&self, place: Div, item: &Item, ask: &Ask, height: f32, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let row = &item.row;
        let (key, scale, desk) = (ask.key.clone(), self.scale, cx.weak_entity());
        place
            .on_children_prepainted(move |bounds, _, cx| {
                let Some(measured) = bounds.first().map(|bounds| f32::from(bounds.size.height) / scale) else { return };
                let settled = (measured - height).abs() <= 1.5;
                if settled && desk.read_with(cx, |this, _| this.measured.contains(&key)).unwrap_or(true) {
                    return;
                }
                let (desk, key) = (desk.clone(), key.clone());
                // 그리는 도중에는 다시 그려 달라고 할 수 없다.
                cx.defer(move |cx| {
                    desk.update(cx, |this, cx| {
                        if settled {
                            this.measured.insert(key);
                            cx.notify();
                        } else {
                            this.send(Command::Height { key, height: measured.ceil() });
                        }
                    })
                    .ok();
                });
            })
            .child(
                div()
                    .id(row.id.clone())
                    .w_full()
                    .flex()
                    .flex_col()
                    .gap(u(8.))
                    .p(u(14.))
                    .rounded(u(12.))
                    .border_1()
                    .border_color(if item.selected { theme.ink } else { theme.tone(Tone::User) })
                    .bg(theme.panel)
                    .shadow(lifted())
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .child(
                        div()
                            .id("head")
                            .flex()
                            .items_center()
                            .gap(u(9.))
                            .cursor_pointer()
                            .on_click(self.pick(&row.id, cx))
                            .child(mark(&row.mark, 18., theme))
                            .child(div().flex_1().min_w_0().truncate().text_size(u(12.)).text_color(theme.muted).child(row.title.clone()))
                            .child(status(row, 16., theme)),
                    )
                    .child(self.ask(ask, theme, cx)),
            )
    }

    fn table(&self, table: &Table, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let line = |height: f32| div().flex().flex_none().items_center().h(u(height)).text_size(u(12.5)).line_height(u(18.));
        let mut head = line(HEAD).text_size(u(11.5)).text_color(theme.muted);
        head = if table.labeled {
            head.child(div().flex_none().w(u(table.label_width)).px(u(9.)).text_color(theme.ink).font_weight(FontWeight::SEMIBOLD).child(format!("×{}", table.count)))
                .children(table.columns.iter().zip(&table.column_widths).map(|(column, width)| {
                    div()
                        .flex()
                        .flex_none()
                        .items_center()
                        .gap(u(5.))
                        .w(u(*width))
                        .px(u(9.))
                        .child(mark(&column.mark, 14., theme))
                        .child(div().min_w_0().truncate().child(column.label.clone()))
                }))
        } else {
            head.child(div().px(u(9.)).text_color(theme.ink).font_weight(FontWeight::SEMIBOLD).child(table.name.clone()))
        };
        let line_color = theme.line;
        let rule = move |this: Div| this.border_t_1().border_color(line_color);
        let mut body = div().flex().flex_col().size_full().overflow_hidden().rounded(u(9.)).child(head);
        for branch in &table.rows {
            let all_dim = branch.items.iter().all(|item| item.dim);
            body = body.child(
                rule(line(ROW))
                    .children(branch.label.clone().map(|label| {
                        div()
                            .flex()
                            .flex_none()
                            .items_center()
                            .gap(u(5.))
                            .w(u(table.label_width))
                            .pl(u(10.))
                            .pr(u(6.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .when(all_dim, |this| this.opacity(DIM))
                            .child(div().min_w_0().truncate().child(label))
                            .children(branch.fresh.then(|| div().flex_none().size(u(6.)).rounded_full().bg(theme.ink)))
                    }))
                    .children(branch.items.iter().zip(&table.column_widths).map(|(item, width)| self.slot(item, *width, table.labeled, branch.items.len() == 1, theme, cx))),
            );
        }
        if let Some(fold) = &table.fold {
            let id = table.id.clone();
            let hover = theme.sunken;
            body = body.child(
                rule(line(ROW))
                    .id(SharedString::from(format!("fold/{id}")))
                    .justify_center()
                    .text_size(u(11.5))
                    .text_color(theme.muted)
                    .font_weight(FontWeight::SEMIBOLD)
                    .cursor_pointer()
                    .hover(move |style| style.bg(hover))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(move |this, _, _, _| this.send(Command::Fold { id: id.clone() })))
                    .child(fold.label.clone()),
            );
        }
        body
    }

    fn slot(&self, item: &Item, width: f32, labeled: bool, single: bool, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let row = &item.row;
        let hover = theme.sunken;
        div()
            .id(row.id.clone())
            .flex()
            .flex_none()
            .items_center()
            .gap(u(6.))
            .h_full()
            .w(u(width))
            .pl(u(8.))
            .pr(u(3.))
            .text_size(u(11.5))
            .text_color(theme.muted)
            .when(loud(row.tone), |this| this.bg(mix(theme.tone(row.tone), 0.1, theme.panel)))
            .when(item.dim, |this| this.opacity(DIM))
            .when(item.selected, |this| this.rounded(u(5.)).border_2().border_color(theme.ink))
            .cursor_pointer()
            .hover(move |style| style.bg(hover))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(self.pick(&row.id, cx))
            .child(status(row, 14., theme))
            .when(!labeled, |this| {
                this.child(mark(&row.mark, 14., theme)).child(
                    div().flex_1().min_w_0().truncate().text_size(u(12.5)).text_color(theme.ink).font_weight(FontWeight::MEDIUM).child(row.title.clone()),
                )
            })
            .children(row.by.clone().filter(|_| single).map(|by| div().min_w_0().truncate().child(by)))
            .when(row.tone != Tone::Pending, |this| this.child(note(row, theme).flex_1().min_w_0().truncate()))
    }
}

fn ring(color: gpui::Hsla) -> Vec<gpui::BoxShadow> {
    vec![gpui::BoxShadow { color, offset: Point::default(), blur_radius: px(0.), spread_radius: px(1.), inset: false }]
}

fn fresh(theme: &Theme) -> Div {
    div()
        .absolute()
        .top(u(-8.))
        .right(u(10.))
        .px(u(6.))
        .rounded(u(4.))
        .bg(theme.ink)
        .text_color(theme.panel)
        .text_size(u(10.5))
        .line_height(u(15.))
        .font_weight(FontWeight::SEMIBOLD)
        .child(say!("new"))
}

/// 의존마다 선 하나. 도는 작업으로 가는 선은 그 색이고, 아직 하지 않은 작업으로 가는 선은 점선이다.
fn edges(edges: Vec<Edge>, theme: Theme, scale: f32) -> impl IntoElement {
    canvas(
        |_, _, _| {},
        move |bounds: Bounds<Pixels>, _, window: &mut Window, _: &mut App| {
            let at = |[x, y]: [f32; 2]| bounds.origin + point(px(x * scale), px(y * scale));
            for edge in &edges {
                let (color, width): (Hsla, f32) = match edge.tone {
                    EdgeTone::Plain | EdgeTone::Next => (theme.edge.into(), 1.5),
                    EdgeTone::Live => (theme.work.into(), 1.5),
                    EdgeTone::Hot => (theme.ink.into(), 2.),
                    EdgeTone::Dim => (Hsla::from(theme.edge).opacity(DIM), 1.5),
                };
                let mut line = PathBuilder::stroke(px(width * scale));
                if edge.tone == EdgeTone::Next {
                    line = line.dash_array(&[px(4. * scale), px(4. * scale)]);
                }
                let mut end = [0.; 2];
                let mut before = end;
                for step in &edge.d {
                    match *step {
                        Step::Move(to) => {
                            line.move_to(at(to));
                            end = to;
                        }
                        Step::Line(to) => {
                            line.line_to(at(to));
                            before = end;
                            end = to;
                        }
                        Step::Curve([ax, ay, bx, by, x, y]) => {
                            line.cubic_bezier_to(at([x, y]), at([ax, ay]), at([bx, by]));
                            before = [bx, by];
                            end = [x, y];
                        }
                    }
                }
                // 화살표: 마지막 직선 방향으로, 끝에서 5.5만큼.
                let (dx, dy) = (end[0] - before[0], end[1] - before[1]);
                let length = dx.hypot(dy).max(0.001);
                let (dx, dy) = (dx / length, dy / length);
                let tail = [end[0] - dx * 5.5, end[1] - dy * 5.5];
                let mut head = PathBuilder::stroke(px(width * scale));
                head.move_to(at([tail[0] - dy * 3.5, tail[1] + dx * 3.5]));
                head.line_to(at([end[0] - dx, end[1] - dy]));
                head.line_to(at([tail[0] + dy * 3.5, tail[1] - dx * 3.5]));
                for path in [line, head].into_iter().filter_map(|path| path.build().ok()) {
                    window.paint_path(path, color);
                }
            }
        },
    )
    .absolute()
    .size_full()
}

impl Desk {
    /// 배율 조절. 아래쪽 칸과 겹치면 위에 둔다.
    pub fn zoom_bar(&self, high: bool, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .absolute()
            .right(px(20.))
            .map(|this| if high { this.top(px(8.)) } else { this.bottom(px(20.)) })
            .occlude()
            .flex()
            .items_center()
            .gap(px(2.))
            .p(px(4.))
            .rounded(px(10.))
            .border_1()
            .border_color(theme.line_strong)
            .bg(theme.panel)
            .child(plain("out", MINUS, theme).on_click(cx.listener(|this, _, _, cx| this.zoom_to(this.scale - 0.1, None, cx))))
            .child(
                div()
                    .id("whole")
                    .w(px(40.))
                    .text_center()
                    .text_size(px(12.))
                    .text_color(theme.muted)
                    .cursor_pointer()
                    .child(format!("{:.0}%", self.scale * 100.))
                    .on_click(cx.listener(|this, _, _, cx| this.zoom_to(1., None, cx))),
            )
            .child(plain("in", PLUS, theme).on_click(cx.listener(|this, _, _, cx| this.zoom_to(this.scale + 0.1, None, cx))))
            .child(plain("fit", FIT, theme).when(self.zoom == Zoom::Fit, |this| this.bg(theme.sunken)).on_click(cx.listener(|this, _, _, cx| {
                this.zoom = Zoom::Fit;
                cx.notify();
            })))
    }

    /// 물음이 있는 카드가 화면 밖에 있는가.
    pub fn out_of_sight(&self, map: &Map, ask: &Ask) -> bool {
        let ([x, y], room) = self.frame(map);
        let offset = self.scroll.offset();
        // 물음의 첫 줄까지 보이면 보이는 것으로 친다.
        let hidden = |start: Pixels, room: Pixels| start < px(0.) || start + px(60. * self.scale) > room;
        map.cells
            .iter()
            .find(|cell| cell.ask.as_ref() == Some(&ask.key))
            .is_some_and(|cell| hidden(x + px(cell.x * self.scale) + offset.x, room.width) || hidden(y + px(cell.y * self.scale) + offset.y, room.height))
    }
}
