//! 읽는 글을 끌어서 고르고 복사한다. 고를 수 있는 글(Text)을 판(Area)에 놓으면 그 판 안에서는 여러 덩어리에 걸쳐 고를 수 있다.
//! 고른 곳은 창에 하나뿐이고, 어디든 새로 누르면 풀린다. 바뀐 코드는 따로 그리므로 결과 탭이 맡는다.

use std::{
    cell::{RefCell, RefMut},
    ops::Range,
    rc::Rc,
    sync::Arc,
};

use gpui::{
    Action, AnyElement, App, Bounds, CursorStyle, DispatchPhase, Element, ElementId, FocusHandle, Global, GlobalElementId, HighlightStyle, Hitbox, HitboxBehavior, InspectorElementId, LayoutId, MouseButton,
    MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point, ScrollHandle, SharedString, StyledText, Window, WrappedLineLayout, fill, point, prelude::*, px,
};
use unicode_segmentation::UnicodeSegmentation;

use crate::{
    lib::{
        theme::Theme,
        wire::LogLine,
    },
};

/// 화면에 놓인 글. 자리와 글자를 서로 찾는다.
pub struct Laid {
    lines: Vec<Arc<WrappedLineLayout>>,
    pub bounds: Bounds<Pixels>,
    pub line_height: Pixels,
}

impl Laid {
    pub fn new(lines: Vec<Arc<WrappedLineLayout>>, bounds: Bounds<Pixels>, line_height: Pixels) -> Self {
        Self { lines, bounds, line_height }
    }

    pub fn len(&self) -> usize {
        (self.lines.iter().map(|line| line.len() + 1).sum::<usize>()).saturating_sub(1)
    }

    /// 글의 왼쪽 위에서 잰 자리.
    pub fn point_of(&self, index: usize) -> Point<Pixels> {
        let mut start = 0;
        let mut y = px(0.);
        for line in &self.lines {
            if index <= start + line.len() {
                let at = line.position_for_index(index - start, self.line_height).unwrap_or_default();
                return point(at.x, at.y + y);
            }
            start += line.len() + 1;
            y += line.size(self.line_height).height;
        }
        point(px(0.), y)
    }

    pub fn index_at(&self, at: Point<Pixels>) -> usize {
        if at.y < px(0.) {
            return 0;
        }
        let mut start = 0;
        let mut y = px(0.);
        for line in &self.lines {
            let height = line.size(self.line_height).height;
            if at.y < y + height {
                let (Ok(index) | Err(index)) = line.closest_index_for_position(point(at.x.max(px(0.)), at.y - y), self.line_height);
                return start + index;
            }
            start += line.len() + 1;
            y += height;
        }
        start.saturating_sub(1)
    }

    /// 고른 곳의 바탕을 칠한다.
    pub fn paint(&self, range: &Range<usize>, theme: &Theme, window: &mut Window) {
        let (start, end) = (self.point_of(range.start), self.point_of(range.end));
        let mut y = start.y;
        while y <= end.y {
            let left = if y == start.y { start.x } else { px(0.) };
            let right = if y == end.y { end.x } else { self.bounds.size.width };
            window.paint_quad(fill(Bounds::from_corners(self.bounds.origin + point(left, y), self.bounds.origin + point(right, y + self.line_height)), theme.picked()));
            y += self.line_height;
        }
    }
}

/// 두 번 눌러 고르는 낱말.
pub fn word_at(text: &str, index: usize) -> Range<usize> {
    let word = text.split_word_bound_indices().map(|(at, word)| at..at + word.len()).find(|word| index < word.end);
    word.unwrap_or_else(|| text.split_word_bound_indices().next_back().map_or(0..0, |(at, word)| at..at + word.len()))
}

/// 끌고 있는 마우스가 스크롤하는 칸의 끝에 닿았으면 다음 그림에서 스크롤할 자리. 끝에서 멀수록 빨리 간다.
pub fn pull(scroll: &ScrollHandle, window: &Window) -> Option<Point<Pixels>> {
    const EDGE: Pixels = px(16.);
    let (view, mouse, was, most) = (scroll.bounds(), window.mouse_position(), scroll.offset(), scroll.max_offset());
    let step = |at: Pixels, from: Pixels, to: Pixels| ((at - from - EDGE).min(px(0.)) + (at - to + EDGE).max(px(0.))) * 0.25;
    let to = point(
        (was.x - step(mouse.x, view.left(), view.right())).clamp(-most.x.max(px(0.)), px(0.)),
        (was.y - step(mouse.y, view.top(), view.bottom())).clamp(-most.y.max(px(0.)), px(0.)),
    );
    (to != was).then_some(to)
}

/// 판 안에서 글을 가리키는 이름. 보이는 줄만 놓는 긴 로그는 줄의 순서로 가리킨다.
#[derive(Clone, Debug, PartialEq)]
pub enum Key {
    Name(SharedString),
    Line(usize),
}

impl<T: Into<SharedString>> From<T> for Key {
    fn from(name: T) -> Self {
        Self::Name(name.into())
    }
}

/// 어느 글의 몇 번째 글자 앞인가.
#[derive(Clone, Debug, PartialEq)]
struct Spot {
    key: Key,
    at: usize,
}

struct Picked {
    area: SharedString,
    anchor: Spot,
    head: Spot,
    dragging: bool,
    /// 누른 자리. 여기서 벗어나면 비운다.
    still: Option<Point<Pixels>>,
}

/// 누르는 손이 이만큼 흔들린 것은 끈 것이 아니다. 링크를 누르다 글자 하나를 고르게 되면 링크가 열리지 않는다.
const SHAKE: f64 = 4.;

impl Picked {
    fn is_empty(&self) -> bool {
        self.anchor == self.head
    }

    /// 끌고 있는 마우스를 따라간다.
    fn follow(&mut self, rows: &[Row], at: Point<Pixels>) {
        if self.still.is_some_and(|from| (at - from).magnitude() < SHAKE) {
            return;
        }
        self.still = None;
        if let Some(head) = nearest(rows, at) {
            self.head = head;
        }
    }
}

/// 복사할 때 필요한 것.
#[derive(Clone)]
struct Source {
    text: SharedString,
    /// 여러 덩어리를 복사할 때 앞에 붙이는 것(목록의 점)
    lead: SharedString,
    /// 화면에만 붙인 앞 글자의 수
    skip: usize,
    /// 다음 덩어리와 빈 줄 없이 잇는다.
    tight: bool,
}

/// 판에 놓인 글 한 덩어리.
pub struct Row {
    key: Key,
    source: Source,
    laid: Laid,
}

impl Row {
    fn index_at(&self, at: Point<Pixels>) -> usize {
        let index = self.laid.index_at(at - self.laid.bounds.origin);
        // 줄 수를 줄여 보인 글의 끝까지 끌면 보이지 않는 데까지 고른다.
        if index >= self.laid.len() { self.source.text.len() } else { floor(&self.source.text, index) }
    }
}

fn floor(text: &str, index: usize) -> usize {
    (0..=index.min(text.len())).rfind(|at| text.is_char_boundary(*at)).unwrap_or(0)
}

/// 가장 가까운 글. 표의 칸처럼 한 줄에 나란히 있으면 마우스에서 옆으로 가장 가까운 것이다.
fn nearest(rows: &[Row], at: Point<Pixels>) -> Option<Spot> {
    let away = |row: &Row| (row.laid.bounds.left() - at.x).max(at.x - row.laid.bounds.right()).max(px(0.));
    let below = |row: &&Row| at.y < row.laid.bounds.bottom();
    let row = match rows.iter().find(below) {
        Some(first) => rows.iter().filter(below).filter(|row| row.laid.bounds.top() < first.laid.bounds.bottom()).min_by(|a, b| away(a).cmp(&away(b)))?,
        None => rows.last()?,
    };
    Some(Spot { key: row.key.clone(), at: row.index_at(at) })
}

fn order(rows: &[Row], key: &Key) -> Option<usize> {
    match key {
        Key::Line(line) => Some(*line),
        Key::Name(_) => rows.iter().position(|row| row.key == *key),
    }
}

#[derive(Default)]
struct State {
    picked: Option<Picked>,
    /// 지금 놓고 있는 판과, 거기에 놓은 글
    placing: Option<(SharedString, FocusHandle)>,
    placed: Vec<Row>,
    /// 고른 판에 놓인 글과, 보이지 않는 줄까지 든 로그
    rows: Rc<Vec<Row>>,
    log: Option<Arc<Vec<LogLine>>>,
    /// 누르고 있는 링크
    pressed: Option<(Key, usize)>,
}

impl State {
    /// 고른 곳의 처음과 끝: 몇 번째 덩어리의 몇 번째 글자.
    fn ends(&self) -> Option<[(usize, usize); 2]> {
        let picked = self.picked.as_ref().filter(|picked| !picked.is_empty())?;
        let [a, b] = [&picked.anchor, &picked.head].map(|spot| Some((order(&self.rows, &spot.key)?, spot.at)));
        let (a, b) = (a?, b?);
        Some([a.min(b), a.max(b)])
    }

    fn range(&self, area: &SharedString, key: &Key, text: &str) -> Option<Range<usize>> {
        self.picked.as_ref().filter(|picked| picked.area == *area)?;
        let [from, to] = self.ends()?;
        cut(from, to, order(&self.rows, key)?, text)
    }

    fn text(&self) -> Option<String> {
        let [from, to] = self.ends()?;
        let source = |i: usize| match &self.log {
            Some(log) => log.get(i).map(LogLine::shown).map(|(text, skip)| Source { text, lead: SharedString::default(), skip, tight: true }),
            None => self.rows.get(i).map(|row| row.source.clone()),
        };
        let mut text = String::new();
        let mut tight = None;
        for (i, source) in (from.0..=to.0).filter_map(|i| Some((i, source(i)?))) {
            let range = cut(from, to, i, &source.text).unwrap_or_default();
            if let Some(before) = tight.replace(source.tight) {
                text.push_str(if before && source.tight { "\n" } else { "\n\n" });
            }
            // 덩어리 하나 안에서 고른 것은 고른 그대로 복사한다.
            if from.0 != to.0 && range.start == 0 {
                text.push_str(&source.lead);
            }
            text.push_str(source.text.get(range.start.max(source.skip)..range.end).unwrap_or_default());
        }
        Some(text).filter(|text| !text.is_empty())
    }
}

/// 처음과 끝 사이에서 이 덩어리에 든 글자.
fn cut(from: (usize, usize), to: (usize, usize), i: usize, text: &str) -> Option<Range<usize>> {
    let start = if i == from.0 { floor(text, from.1) } else { 0 };
    let end = if i == to.0 { floor(text, to.1) } else { text.len() };
    (from.0 <= i && i <= to.0 && start <= end).then_some(start..end)
}

#[derive(Default)]
struct Picks(RefCell<State>);

impl Global for Picks {}

pub fn init(cx: &mut App) {
    cx.set_global(Picks::default());
}

fn state(cx: &App) -> RefMut<'_, State> {
    cx.global::<Picks>().0.borrow_mut()
}

/// 고른 글.
pub fn picked(cx: &App) -> Option<String> {
    state(cx).text()
}

/// 고르는 중이거나 골라 둔 것이 있는가.
pub fn picking(cx: &App) -> bool {
    state(cx).picked.is_some()
}

pub fn clear(cx: &App) {
    state(cx).picked = None;
}

/// 이 안의 글을 고를 수 있게 한다. scroll: 끝까지 끌면 스크롤할 칸. focus: 글을 누르면 초점을 받아, 쓰던 칸 대신 복사 단축키를 듣는다.
pub fn area(id: impl Into<SharedString>, scroll: ScrollHandle, focus: &FocusHandle, child: impl IntoElement) -> Area {
    Area { id: id.into(), scroll, focus: focus.clone(), log: None, child: child.into_any_element() }
}

pub struct Area {
    id: SharedString,
    scroll: ScrollHandle,
    focus: FocusHandle,
    log: Option<Arc<Vec<LogLine>>>,
    child: AnyElement,
}

impl Area {
    /// 보이는 줄만 놓는 로그. 그 줄들은 Key::Line으로 가리킨다.
    pub fn log(self, log: Arc<Vec<LogLine>>) -> Self {
        Self { log: Some(log), ..self }
    }
}

impl Element for Area {
    type RequestLayoutState = ();
    type PrepaintState = Rc<Vec<Row>>;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, ()) {
        (self.child.request_layout(window, cx), ())
    }

    fn prepaint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, _: Bounds<Pixels>, _: &mut (), window: &mut Window, cx: &mut App) -> Rc<Vec<Row>> {
        state(cx).placing = Some((self.id.clone(), self.focus.clone()));
        self.child.prepaint(window, cx);
        let mut state = state(cx);
        state.placing = None;
        let rows = Rc::new(std::mem::take(&mut state.placed));
        if let Some(picked) = state.picked.as_mut().filter(|picked| picked.area == self.id) {
            // 스크롤해도 마우스 밑의 글자까지 고른다.
            if picked.dragging {
                picked.follow(&rows, window.mouse_position());
            }
            let lost = order(&rows, &picked.anchor.key).is_none() || order(&rows, &picked.head.key).is_none();
            state.rows = rows.clone();
            state.log = self.log.clone();
            if lost {
                state.picked = None;
            }
        }
        rows
    }

    fn paint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, _: Bounds<Pixels>, _: &mut (), rows: &mut Rc<Vec<Row>>, window: &mut Window, cx: &mut App) {
        self.child.paint(window, cx);
        window.on_mouse_event(|event: &MouseDownEvent, phase, window, cx| {
            if phase == DispatchPhase::Capture && event.button == MouseButton::Left && !event.modifiers.shift && state(cx).picked.take().is_some() {
                window.refresh();
            }
        });
        let (area, rows) = (self.id.clone(), rows.clone());
        // 누르자마자 떼면 그 사이에 다시 그리지 않으므로, 끄는 중인지는 그때그때 본다.
        let drag = Rc::new(move |at: Point<Pixels>, done: bool, window: &mut Window, cx: &mut App| {
            let mut state = state(cx);
            let Some(picked) = state.picked.as_mut().filter(|picked| picked.area == area && picked.dragging) else { return };
            picked.follow(&rows, at);
            picked.dragging = !done;
            if done && picked.is_empty() {
                state.picked = None;
            }
            window.refresh();
        });
        window.on_mouse_event({
            let drag = drag.clone();
            move |event: &MouseMoveEvent, phase, window, cx| {
                if phase == DispatchPhase::Capture {
                    drag(event.position, !event.dragging(), window, cx);
                }
            }
        });
        window.on_mouse_event(move |event: &MouseUpEvent, phase, window, cx| {
            if phase == DispatchPhase::Capture && event.button == MouseButton::Left {
                drag(event.position, true, window, cx);
            }
        });
        let moved = state(cx).picked.as_ref().is_some_and(|picked| picked.area == self.id && picked.dragging && !picked.is_empty());
        if let Some(to) = pull(&self.scroll, window).filter(|_| moved) {
            let scroll = self.scroll.clone();
            window.on_next_frame(move |window, _| {
                scroll.set_offset(to);
                window.refresh();
            });
        }
    }
}

/// 글에 든 노트의 링크를 눌렀다. missing: 아직 없는 노트다.
#[derive(Clone, PartialEq, Action)]
#[action(namespace = mshr, no_json)]
pub struct OpenNote {
    pub note: SharedString,
    pub missing: bool,
}

/// 글에 든, 파일로 가는 링크를 눌렀다. 어느 파일인지는 백본이 정한다.
#[derive(Clone, PartialEq, Action)]
#[action(namespace = mshr, no_json)]
pub struct FollowFile(pub SharedString);

/// 글에 든 링크가 가는 곳.
#[derive(Clone)]
pub enum Link {
    Web(SharedString),
    Note(OpenNote),
    File(FollowFile),
}

/// 고를 수 있는 글. 판 밖에 놓으면 그냥 글이고, 링크만 누를 수 있다. 글자 모양은 놓인 자리를 따른다.
pub fn text(key: impl Into<Key>, text: impl Into<SharedString>) -> Text {
    let text = text.into();
    // 빈 줄도 한 줄만큼 자리를 차지한다.
    let styled = StyledText::new(if text.is_empty() { SharedString::from(" ") } else { text.clone() });
    Text { key: key.into(), source: Source { text, lead: SharedString::default(), skip: 0, tight: false }, styled, links: Rc::default(), area: None }
}

pub struct Text {
    key: Key,
    source: Source,
    styled: StyledText,
    links: Rc<Vec<(Range<usize>, Link)>>,
    area: Option<(SharedString, FocusHandle)>,
}

impl Text {
    pub fn highlights(self, highlights: Vec<(Range<usize>, HighlightStyle)>) -> Self {
        Self { styled: self.styled.with_highlights(highlights), ..self }
    }

    pub fn links(self, links: Vec<(Range<usize>, Link)>) -> Self {
        Self { links: links.into(), ..self }
    }

    /// 목록의 한 줄.
    pub fn item(mut self, lead: String) -> Self {
        self.source.lead = lead.into();
        self.source.tight = true;
        self
    }

    /// 로그의 한 줄. skip: 앞에 붙인 +와 -처럼 복사하지 않을 글자의 수.
    pub fn line(mut self, skip: usize) -> Self {
        self.source.skip = skip;
        self.source.tight = true;
        self
    }
}

fn link_at(links: &[(Range<usize>, Link)], styled: &gpui::TextLayout, at: Point<Pixels>) -> Option<usize> {
    let index = styled.index_for_position(at).ok()?;
    links.iter().position(|(range, _)| range.contains(&index))
}

impl Element for Text {
    type RequestLayoutState = ();
    type PrepaintState = Option<Hitbox>;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, id: Option<&GlobalElementId>, inspector: Option<&InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, ()) {
        self.styled.request_layout(id, inspector, window, cx)
    }

    fn prepaint(&mut self, id: Option<&GlobalElementId>, inspector: Option<&InspectorElementId>, bounds: Bounds<Pixels>, _: &mut (), window: &mut Window, cx: &mut App) -> Option<Hitbox> {
        self.styled.prepaint(id, inspector, bounds, &mut (), window, cx);
        let mut state = state(cx);
        self.area = state.placing.clone();
        if self.area.is_some() {
            let layout = self.styled.layout();
            state.placed.push(Row { key: self.key.clone(), source: self.source.clone(), laid: Laid::new(layout.line_layouts().into_vec(), bounds, layout.line_height()) });
        }
        (self.area.is_some() || !self.links.is_empty()).then(|| window.insert_hitbox(bounds, HitboxBehavior::Normal))
    }

    fn paint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, bounds: Bounds<Pixels>, _: &mut (), hitbox: &mut Option<Hitbox>, window: &mut Window, cx: &mut App) {
        let layout = self.styled.layout().clone();
        layout.paint_background(window, cx).ok();
        let range = self.area.as_ref().and_then(|(area, _)| state(cx).range(area, &self.key, &self.source.text));
        if let Some(range) = range {
            let laid = Laid::new(layout.line_layouts().into_vec(), bounds, layout.line_height());
            // 줄 수를 줄여 보인 글은 보이는 데까지만 칠한다.
            laid.paint(&(range.start.min(laid.len())..range.end.min(laid.len())), &Theme::of(window.appearance()), window);
        }
        layout.paint_foreground(window, cx).ok();
        let Some(hitbox) = hitbox.clone() else { return };
        if link_at(&self.links, &layout, window.mouse_position()).is_some() {
            window.set_cursor_style(CursorStyle::PointingHand, &hitbox);
        } else if self.area.is_some() {
            window.set_cursor_style(CursorStyle::IBeam, &hitbox);
        }

        if !self.links.is_empty() {
            let (key, links, layout, hitbox) = (self.key.clone(), self.links.clone(), layout.clone(), hitbox.clone());
            let was = link_at(&links, &layout, window.mouse_position());
            window.on_mouse_event({
                let (links, layout, hitbox) = (links.clone(), layout.clone(), hitbox.clone());
                move |event: &MouseMoveEvent, phase, window, _| {
                    if phase.bubble() && hitbox.is_hovered(window) && link_at(&links, &layout, event.position) != was {
                        window.refresh();
                    }
                }
            });
            window.on_mouse_event({
                let (key, links, layout, hitbox) = (key.clone(), links.clone(), layout.clone(), hitbox.clone());
                move |event: &MouseDownEvent, phase, window, cx| {
                    if !phase.bubble() || event.button != MouseButton::Left {
                        return;
                    }
                    let link = link_at(&links, &layout, event.position).filter(|_| hitbox.is_hovered(window));
                    let mut state = state(cx);
                    if link.is_some() || state.pressed.as_ref().is_some_and(|(on, _)| *on == key) {
                        state.pressed = link.map(|link| (key.clone(), link));
                    }
                }
            });
            // 누른 링크에서 뗐을 때만 연다. 끌어서 글을 골랐으면 열지 않는다.
            window.on_mouse_event(move |event: &MouseUpEvent, phase, window, cx| {
                if !phase.bubble() || event.button != MouseButton::Left {
                    return;
                }
                let Some(link) = link_at(&links, &layout, event.position).filter(|_| hitbox.is_hovered(window)) else { return };
                let mut state = state(cx);
                if state.pressed.take_if(|(on, pressed)| *on == key && *pressed == link).is_some() && state.picked.is_none() {
                    drop(state);
                    match &links[link].1 {
                        Link::Web(to) => cx.open_url(to),
                        Link::Note(note) => window.dispatch_action(Box::new(note.clone()), cx),
                        Link::File(file) => window.dispatch_action(Box::new(file.clone()), cx),
                    }
                }
            });
        }

        let Some((area, focus)) = self.area.clone() else { return };
        let row = Row { key: self.key.clone(), source: self.source.clone(), laid: Laid::new(layout.line_layouts().into_vec(), bounds, layout.line_height()) };
        window.on_mouse_event(move |event: &MouseDownEvent, phase, window, cx| {
            if !phase.bubble() || event.button != MouseButton::Left || !hitbox.is_hovered(window) {
                return;
            }
            window.focus(&focus, cx);
            window.prevent_default();
            let at = row.index_at(event.position);
            let spot = |at| Spot { key: row.key.clone(), at };
            let mut state = state(cx);
            if let Some(picked) = state.picked.as_mut().filter(|picked| event.modifiers.shift && picked.area == area) {
                picked.head = spot(at);
                picked.dragging = true;
                picked.still = Some(event.position);
            } else {
                let range = match event.click_count {
                    0 | 1 => at..at,
                    2 => word_at(&row.source.text, at),
                    _ => 0..row.source.text.len(),
                };
                state.picked = Some(Picked { area: area.clone(), anchor: spot(range.start), head: spot(range.end), dragging: event.click_count < 2, still: Some(event.position) });
            }
            window.refresh();
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Context, Modifiers, MouseButton, TestAppContext, VisualTestContext, div};

    struct Page {
        focus: FocusHandle,
        scroll: ScrollHandle,
    }

    impl Render for Page {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let link = vec![(0..4, Link::Web("https://example.com".into()))];
            let column = div()
                .id("page")
                .track_scroll(&self.scroll)
                .size_full()
                .flex()
                .flex_col()
                .text_size(px(10.))
                .line_height(px(20.))
                .child(text("a", "한글 one two"))
                .child(text("b", "first").item("- ".into()))
                .child(text("c", "second").item("- ".into()))
                .child(text("d", "+ code").line(2))
                .child(text("e", "link here").links(link.clone()))
                .child(div().flex().child(div().w(px(60.)).child(text("f", "left"))).child(div().w(px(60.)).child(text("g", "link right").links(link))));
            area("test", self.scroll.clone(), &self.focus, column)
        }
    }

    fn page(cx: &mut TestAppContext) -> &mut VisualTestContext {
        cx.update(init);
        cx.add_window_view(|_, cx| Page { focus: cx.focus_handle(), scroll: ScrollHandle::new() }).1
    }

    /// 몇 번째 덩어리의 몇 번째 글자 위. 시험용 글꼴은 글자마다 폭이 같다.
    fn at(row: usize, ch: usize) -> Point<Pixels> {
        point(px(ch as f32 * 6. + 1.), px(row as f32 * 20. + 10.))
    }

    fn drag(cx: &mut VisualTestContext, from: Point<Pixels>, to: Point<Pixels>) -> Option<String> {
        cx.simulate_mouse_down(from, MouseButton::Left, Modifiers::none());
        cx.simulate_mouse_move(to, MouseButton::Left, Modifiers::none());
        cx.simulate_mouse_up(to, MouseButton::Left, Modifiers::none());
        cx.update(|_, cx| picked(cx))
    }

    #[gpui::test]
    fn picks_text_across_blocks(cx: &mut TestAppContext) {
        let cx = page(cx);
        assert_eq!(drag(cx, at(0, 1), at(0, 6)).as_deref(), Some("글 one"));
        assert_eq!(drag(cx, at(0, 6), at(0, 1)).as_deref(), Some("글 one"));
        // 목록은 점까지, 더한 줄은 +를 빼고 복사한다.
        assert_eq!(drag(cx, at(0, 7), at(3, 6)).as_deref(), Some("two\n\n- first\n- second\ncode"));
        assert_eq!(drag(cx, at(1, 0), at(1, 5)).as_deref(), Some("first"));
        // 글 아래까지 끌면 끝까지 고른다.
        assert_eq!(drag(cx, at(5, 15), at(9, 0)).as_deref(), Some("right"));
        // 누르기만 하면 풀린다.
        assert_eq!(drag(cx, at(0, 1), at(0, 1)), None);
        assert!(!cx.update(|_, cx| picking(cx)));
    }

    #[gpui::test]
    fn opens_a_link_only_when_clicked(cx: &mut TestAppContext) {
        let cx = page(cx);
        assert_eq!(drag(cx, at(4, 0), at(4, 3)).as_deref(), Some("lin"));
        assert_eq!(cx.opened_url(), None);
        cx.simulate_click(at(4, 1), Modifiers::none());
        assert_eq!(cx.opened_url().as_deref(), Some("https://example.com"));
    }

    #[gpui::test]
    fn opens_a_link_when_the_hand_shakes(cx: &mut TestAppContext) {
        let cx = page(cx);
        assert_eq!(drag(cx, at(4, 1), at(4, 1) + point(px(3.), px(1.))), None);
        assert_eq!(cx.opened_url().as_deref(), Some("https://example.com"));
    }

    #[gpui::test]
    fn picks_and_opens_text_beside_other_text(cx: &mut TestAppContext) {
        let cx = page(cx);
        assert_eq!(drag(cx, at(5, 10), at(5, 14)).as_deref(), Some("link"));
        assert_eq!(cx.opened_url(), None);
        cx.simulate_click(at(5, 11), Modifiers::none());
        assert_eq!(cx.opened_url().as_deref(), Some("https://example.com"));
    }

    #[test]
    fn finds_the_word_under_the_mouse() {
        assert_eq!([word_at("쿠폰을 고쳐", 3), word_at("쿠폰을 고쳐", 16), word_at("", 0)], [0..9, 10..16, 0..0]);
    }

    #[test]
    fn copies_log_lines_that_are_not_on_screen() {
        let log = (0..100).map(|i| LogLine { text: format!("line {i}").into(), look: None }).collect::<Vec<_>>();
        let spot = |line, at| Spot { key: Key::Line(line), at };
        let picked = Picked { area: "log".into(), anchor: spot(12, 4), head: spot(9, 5), dragging: false, still: None };
        let state = State { picked: Some(picked), log: Some(Arc::new(log)), ..State::default() };
        assert_eq!(state.text().as_deref(), Some("9\nline 10\nline 11\nline"));
    }
}
