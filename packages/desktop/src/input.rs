//! 여러 줄을 쓰는 답장 칸. gpui의 예제 examples/input.rs(Apache-2.0)를 바탕으로 줄바꿈과 위아래 이동을 더했다.
//! 한글 같은 조합 입력은 운영체제가 EntityInputHandler로 넘겨주고, 조합 중인 글자에는 밑줄을 긋는다.

use std::ops::Range;

use gpui::{
    App, Bounds, ClipboardItem, Context, CursorStyle, Element, ElementId, ElementInputHandler, Entity, EntityInputHandler, EventEmitter,
    FocusHandle, Focusable, GlobalElementId, KeyBinding, LayoutId, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point, SharedString,
    Style, TextAlign, TextRun, TextStyle, UTF16Selection, UnderlineStyle, Window, WrappedLine, actions, div, fill, point, prelude::*, px, relative, size,
};
use unicode_segmentation::UnicodeSegmentation;

use crate::{parts::u, theme::Theme};

actions!(
    reply,
    [Backspace, Delete, Left, Right, Up, Down, SelectLeft, SelectRight, SelectUp, SelectDown, SelectAll, Home, End, Paste, Cut, Copy, Newline, Submit]
);

const CONTEXT: Option<&str> = Some("Reply");

pub fn bind_keys(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("backspace", Backspace, CONTEXT),
        KeyBinding::new("delete", Delete, CONTEXT),
        KeyBinding::new("left", Left, CONTEXT),
        KeyBinding::new("right", Right, CONTEXT),
        KeyBinding::new("up", Up, CONTEXT),
        KeyBinding::new("down", Down, CONTEXT),
        KeyBinding::new("shift-left", SelectLeft, CONTEXT),
        KeyBinding::new("shift-right", SelectRight, CONTEXT),
        KeyBinding::new("shift-up", SelectUp, CONTEXT),
        KeyBinding::new("shift-down", SelectDown, CONTEXT),
        KeyBinding::new("home", Home, CONTEXT),
        KeyBinding::new("end", End, CONTEXT),
        KeyBinding::new("cmd-left", Home, CONTEXT),
        KeyBinding::new("cmd-right", End, CONTEXT),
        KeyBinding::new(chord!("a"), SelectAll, CONTEXT),
        KeyBinding::new(chord!("v"), Paste, CONTEXT),
        KeyBinding::new(chord!("c"), Copy, CONTEXT),
        KeyBinding::new(chord!("x"), Cut, CONTEXT),
        KeyBinding::new("enter", Newline, CONTEXT),
        KeyBinding::new("shift-enter", Newline, CONTEXT),
        KeyBinding::new(chord!("enter"), Submit, CONTEXT),
        KeyBinding::new("enter", Submit, Some("Reply && line")),
    ]);
}

pub struct Submitted;

pub struct Input {
    focus: FocusHandle,
    text: String,
    /// 아직 옮기지 않은 글(word!). 말을 바꾸면 따라 바뀌게 그릴 때 옮긴다.
    placeholder: &'static str,
    selection: Range<usize>,
    reversed: bool,
    marked: Option<Range<usize>>,
    laid: Option<Laid>,
    dragging: bool,
    min_height: f32,
    max_height: f32,
    /// 테두리 없이, 놓인 자리의 글자 크기로 쓴다.
    bare: bool,
    /// 줄바꿈 대신 Enter로 보낸다.
    line: bool,
}

/// 마지막으로 그린 글의 자리. 마우스와 위아래 이동, 조합 창의 위치를 여기서 찾는다.
struct Laid {
    lines: Vec<WrappedLine>,
    bounds: Bounds<Pixels>,
    line_height: Pixels,
}

impl Laid {
    fn point_of(&self, index: usize) -> Point<Pixels> {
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

    fn index_at(&self, at: Point<Pixels>) -> usize {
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
}

impl EventEmitter<Submitted> for Input {}

impl Focusable for Input {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Input {
    pub fn new(placeholder: &'static str, cx: &mut Context<Self>) -> Self {
        Self {
            focus: cx.focus_handle(),
            text: String::new(),
            placeholder,
            selection: 0..0,
            reversed: false,
            marked: None,
            laid: None,
            dragging: false,
            min_height: 38.,
            max_height: 160.,
            bare: false,
            line: false,
        }
    }

    /// 길게 쓰는 칸.
    pub fn page(self) -> Self {
        Self { min_height: 110., max_height: 360., bare: true, ..self }
    }

    /// 이름처럼 한 줄로 쓰는 칸.
    pub fn short(self) -> Self {
        Self { line: true, ..self }
    }

    /// 한마디씩 주고받는 칸.
    pub fn line(self) -> Self {
        Self { min_height: 20., max_height: 140., bare: true, line: true, ..self }
    }

    pub fn set_hint(&mut self, hint: &'static str) {
        self.placeholder = hint;
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn set_text(&mut self, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.marked = None;
        self.selection = 0..self.text.len();
        self.replace(None, text, window, cx);
    }

    fn cursor(&self) -> usize {
        if self.reversed { self.selection.start } else { self.selection.end }
    }

    fn move_to(&mut self, index: usize, window: &Window, cx: &mut Context<Self>) {
        self.selection = index..index;
        self.reversed = false;
        window.notify_text_selection_changed(&self.focus);
        cx.notify();
    }

    fn select_to(&mut self, index: usize, window: &Window, cx: &mut Context<Self>) {
        let anchor = if self.reversed { self.selection.end } else { self.selection.start };
        self.reversed = index < anchor;
        self.selection = index.min(anchor)..index.max(anchor);
        window.notify_text_selection_changed(&self.focus);
        cx.notify();
    }

    fn before(&self, index: usize) -> usize {
        self.text[..index].grapheme_indices(true).next_back().map_or(0, |(i, _)| i)
    }

    fn after(&self, index: usize) -> usize {
        self.text[index..].graphemes(true).next().map_or(self.text.len(), |g| index + g.len())
    }

    /// 한 줄 위(-1)나 아래(1)의 같은 자리.
    fn beside(&self, rows: f32) -> usize {
        let Some(laid) = &self.laid else { return self.cursor() };
        let at = laid.point_of(self.cursor());
        let bottom = laid.bounds.size.height;
        let y = at.y + laid.line_height * (rows + 0.5);
        if y > bottom { self.text.len() } else { laid.index_at(point(at.x, y)) }
    }

    fn line_edge(&self, end: bool) -> usize {
        let at = self.cursor();
        if end {
            self.text[at..].find('\n').map_or(self.text.len(), |i| at + i)
        } else {
            self.text[..at].rfind('\n').map_or(0, |i| i + 1)
        }
    }

    fn erase(&mut self, to: usize, window: &mut Window, cx: &mut Context<Self>) {
        if self.selection.is_empty() {
            self.select_to(to, window, cx);
        }
        self.replace(None, "", window, cx);
    }

    fn copy(&self, cx: &mut Context<Self>) {
        if !self.selection.is_empty() {
            cx.write_to_clipboard(ClipboardItem::new_string(self.text[self.selection.clone()].to_string()));
        }
    }

    fn index_under(&self, position: Point<Pixels>) -> usize {
        self.laid.as_ref().map_or(0, |laid| laid.index_at(position - laid.bounds.origin))
    }

    fn replace(&mut self, range: Option<Range<usize>>, new: &str, window: &mut Window, cx: &mut Context<Self>) {
        let range = range.or(self.marked.take()).unwrap_or(self.selection.clone());
        self.marked = None;
        self.text.replace_range(range.clone(), new);
        let end = range.start + new.len();
        self.selection = end..end;
        self.reversed = false;
        window.notify_text_input_changed(&self.focus);
        cx.notify();
    }

    /// 범위를 벗어난 값은 글의 끝으로 본다.
    fn from_utf16(&self, offset: usize) -> usize {
        let mut count = 0;
        for (index, ch) in self.text.char_indices() {
            if count >= offset {
                return index;
            }
            count += ch.len_utf16();
        }
        self.text.len()
    }

    fn range_from_utf16(&self, range: &Range<usize>) -> Range<usize> {
        self.from_utf16(range.start)..self.from_utf16(range.end)
    }

    fn to_utf16(&self, index: usize) -> usize {
        self.text[..index].encode_utf16().count()
    }

    fn range_to_utf16(&self, range: &Range<usize>) -> Range<usize> {
        self.to_utf16(range.start)..self.to_utf16(range.end)
    }
}

impl EntityInputHandler for Input {
    fn text_for_range(&mut self, range: Range<usize>, actual: &mut Option<Range<usize>>, _: &mut Window, _: &mut Context<Self>) -> Option<String> {
        let range = self.range_from_utf16(&range);
        actual.replace(self.range_to_utf16(&range));
        Some(self.text[range].to_string())
    }

    fn selected_text_range(&mut self, _: bool, _: &mut Window, _: &mut Context<Self>) -> Option<UTF16Selection> {
        Some(UTF16Selection { range: self.range_to_utf16(&self.selection), reversed: self.reversed })
    }

    fn set_selected_text_range(&mut self, range: Range<usize>, window: &mut Window, cx: &mut Context<Self>) {
        self.selection = self.range_from_utf16(&range);
        self.reversed = false;
        window.notify_text_selection_changed(&self.focus);
        cx.notify();
    }

    fn text_length_utf16(&mut self, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        Some(self.to_utf16(self.text.len()))
    }

    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.marked.as_ref().map(|range| self.range_to_utf16(range))
    }

    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.marked = None;
        window.notify_text_input_changed(&self.focus);
        cx.notify();
    }

    fn replace_text_in_range(&mut self, range: Option<Range<usize>>, new: &str, window: &mut Window, cx: &mut Context<Self>) {
        let range = range.map(|range| self.range_from_utf16(&range));
        self.replace(range, new, window, cx);
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        new: &str,
        selected: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let range = range.map(|range| self.range_from_utf16(&range));
        self.replace(range, new, window, cx);
        let end = self.selection.end;
        let start = end - new.len();
        self.marked = (!new.is_empty()).then_some(start..end);
        // 받은 선택은 새로 넣은 글 안에서의 자리다.
        if let Some(selected) = selected {
            let base = self.to_utf16(start);
            let length = new.encode_utf16().count();
            self.selection = self.range_from_utf16(&(base + selected.start.min(length)..base + selected.end.min(length)));
        }
    }

    fn bounds_for_range(&mut self, range: Range<usize>, bounds: Bounds<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<Bounds<Pixels>> {
        let range = self.range_from_utf16(&range);
        let laid = self.laid.as_ref()?;
        let (start, end) = (laid.point_of(range.start), laid.point_of(range.end));
        let width = if start.y == end.y { end.x - start.x } else { px(0.) };
        Some(Bounds::new(bounds.origin + start, size(width, laid.line_height)))
    }

    fn character_index_for_point(&mut self, at: Point<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        Some(self.to_utf16(self.index_under(at)))
    }
}

struct Written {
    input: Entity<Input>,
}

impl Written {
    /// 지금 글을 폭에 맞춰 줄로 나눈다. 비어 있으면 안내 글을 보인다.
    fn shape(&self, style: &TextStyle, width: Option<Pixels>, window: &mut Window, cx: &App) -> Vec<WrappedLine> {
        let input = self.input.read(cx);
        let empty = input.text.is_empty();
        let text = if empty { crate::words::say(input.placeholder).into() } else { SharedString::from(input.text.clone()) };
        let color = if empty { Theme::of(window.appearance()).faint.into() } else { style.color };
        let run = |len: usize, marked: bool| TextRun {
            len,
            font: style.font(),
            color,
            background_color: None,
            underline: marked.then(|| UnderlineStyle { color: Some(color), thickness: px(1.), wavy: false }),
            strikethrough: None,
        };
        let marked = input.marked.clone().filter(|_| !empty).unwrap_or(0..0);
        let runs = [run(marked.start, false), run(marked.len(), true), run(text.len() - marked.end, false)];
        let size = style.font_size.to_pixels(window.rem_size());
        window.text_system().shape_text(text, size, &runs, width, None).map(|lines| lines.into_vec()).unwrap_or_default()
    }
}

impl Element for Written {
    type RequestLayoutState = ();
    type PrepaintState = Vec<WrappedLine>;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&gpui::InspectorElementId>, window: &mut Window, _: &mut App) -> (LayoutId, ()) {
        let mut style = Style::default();
        style.size.width = relative(1.).into();
        let this = Written { input: self.input.clone() };
        let line_height = window.line_height();
        // 재는 때에는 둘러싼 글자 모양과 배율이 없으므로 미리 받아 둔다.
        let mut font = window.text_style();
        font.font_size = font.font_size.to_pixels(window.rem_size()).into();
        let id = window.request_measured_layout(style, move |known, available, window, cx| {
            let width = known.width.or(match available.width {
                gpui::AvailableSpace::Definite(width) => Some(width),
                _ => None,
            });
            let lines = this.shape(&font, width, window, cx);
            let height = lines.iter().fold(px(0.), |sum, line| sum + line.size(line_height).height);
            size(width.unwrap_or_default(), height.max(line_height))
        });
        (id, ())
    }

    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&gpui::InspectorElementId>,
        bounds: Bounds<Pixels>,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) -> Vec<WrappedLine> {
        self.shape(&window.text_style(), Some(bounds.size.width), window, cx)
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&gpui::InspectorElementId>,
        bounds: Bounds<Pixels>,
        _: &mut (),
        lines: &mut Vec<WrappedLine>,
        window: &mut Window,
        cx: &mut App,
    ) {
        let (focus, selection, cursor, empty) = {
            let input = self.input.read(cx);
            (input.focus.clone(), input.selection.clone(), input.cursor(), input.text.is_empty())
        };
        window.handle_input(&focus, ElementInputHandler::new(bounds, self.input.clone()), cx);
        let laid = Laid { lines: std::mem::take(lines), bounds, line_height: window.line_height() };
        let theme = Theme::of(window.appearance());

        if !selection.is_empty() && !empty {
            let (start, end) = (laid.point_of(selection.start), laid.point_of(selection.end));
            let mut y = start.y;
            while y <= end.y {
                let left = if y == start.y { start.x } else { px(0.) };
                let right = if y == end.y { end.x } else { bounds.size.width };
                window.paint_quad(fill(
                    Bounds::from_corners(bounds.origin + point(left, y), bounds.origin + point(right, y + laid.line_height)),
                    gpui::Hsla::from(theme.tone(crate::scene::Tone::Working)).opacity(0.22),
                ));
                y += laid.line_height;
            }
        }
        let mut origin = bounds.origin;
        for line in &laid.lines {
            line.paint(origin, laid.line_height, TextAlign::Left, None, window, cx).ok();
            origin.y += line.size(laid.line_height).height;
        }
        if focus.is_focused(window) && selection.is_empty() {
            let at = if empty { Point::default() } else { laid.point_of(cursor) };
            window.paint_quad(fill(Bounds::new(bounds.origin + at, size(px(1.5), laid.line_height)), theme.ink));
        }
        self.input.update(cx, |input, _| input.laid = (!empty).then_some(laid));
    }
}

impl Render for Input {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::of(window.appearance());
        let focused = self.focus.is_focused(window);
        div()
            .id("reply")
            .key_context(if self.line { "Reply line" } else { "Reply" })
            .track_focus(&self.focus)
            .cursor(CursorStyle::IBeam)
            .on_action(cx.listener(|this, _: &Backspace, window, cx| this.erase(this.before(this.cursor()), window, cx)))
            .on_action(cx.listener(|this, _: &Delete, window, cx| this.erase(this.after(this.cursor()), window, cx)))
            .on_action(cx.listener(|this, _: &Left, window, cx| {
                let to = if this.selection.is_empty() { this.before(this.cursor()) } else { this.selection.start };
                this.move_to(to, window, cx)
            }))
            .on_action(cx.listener(|this, _: &Right, window, cx| {
                let to = if this.selection.is_empty() { this.after(this.cursor()) } else { this.selection.end };
                this.move_to(to, window, cx)
            }))
            .on_action(cx.listener(|this, _: &Up, window, cx| this.move_to(this.beside(-1.), window, cx)))
            .on_action(cx.listener(|this, _: &Down, window, cx| this.move_to(this.beside(1.), window, cx)))
            .on_action(cx.listener(|this, _: &SelectLeft, window, cx| this.select_to(this.before(this.cursor()), window, cx)))
            .on_action(cx.listener(|this, _: &SelectRight, window, cx| this.select_to(this.after(this.cursor()), window, cx)))
            .on_action(cx.listener(|this, _: &SelectUp, window, cx| this.select_to(this.beside(-1.), window, cx)))
            .on_action(cx.listener(|this, _: &SelectDown, window, cx| this.select_to(this.beside(1.), window, cx)))
            .on_action(cx.listener(|this, _: &Home, window, cx| this.move_to(this.line_edge(false), window, cx)))
            .on_action(cx.listener(|this, _: &End, window, cx| this.move_to(this.line_edge(true), window, cx)))
            .on_action(cx.listener(|this, _: &SelectAll, window, cx| {
                this.move_to(0, window, cx);
                this.select_to(this.text.len(), window, cx)
            }))
            .on_action(cx.listener(|this, _: &Paste, window, cx| {
                if let Some(text) = cx.read_from_clipboard().and_then(|item| item.text()) {
                    this.replace(None, &text.replace("\r\n", "\n"), window, cx);
                }
            }))
            .on_action(cx.listener(|this, _: &Copy, _, cx| this.copy(cx)))
            .on_action(cx.listener(|this, _: &Cut, window, cx| {
                this.copy(cx);
                if !this.selection.is_empty() {
                    this.replace(None, "", window, cx);
                }
            }))
            .on_action(cx.listener(|this, _: &Newline, window, cx| this.replace(None, "\n", window, cx)))
            .on_action(cx.listener(|_, _: &Submit, _, cx| cx.emit(Submitted)))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, event: &MouseDownEvent, window, cx| {
                    this.dragging = true;
                    window.focus(&this.focus, cx);
                    let index = this.index_under(event.position);
                    if event.modifiers.shift { this.select_to(index, window, cx) } else { this.move_to(index, window, cx) }
                }),
            )
            .on_mouse_move(cx.listener(|this, event: &MouseMoveEvent, window, cx| {
                if this.dragging && event.dragging() {
                    this.select_to(this.index_under(event.position), window, cx);
                }
            }))
            .on_mouse_up(MouseButton::Left, cx.listener(|this, _: &MouseUpEvent, _, _| this.dragging = false))
            .on_mouse_up_out(MouseButton::Left, cx.listener(|this, _: &MouseUpEvent, _, _| this.dragging = false))
            .w_full()
            .min_h(u(self.min_height))
            .max_h(u(self.max_height))
            .overflow_y_scroll()
            .when(!self.bare, |this| {
                this.px(u(11.))
                    .py(u(8.))
                    .rounded(u(8.))
                    .border_1()
                    .border_color(if focused { theme.ink } else { theme.line_strong })
                    .bg(theme.panel)
                    .text_size(u(13.))
                    .line_height(u(20.))
            })
            .child(Written { input: cx.entity() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::TestAppContext;

    fn with_input(cx: &mut TestAppContext, test: impl FnOnce(&mut Input, &mut Window, &mut Context<Input>)) {
        cx.add_window(|_, cx| Input::new("", cx)).update(cx, test).unwrap();
    }

    #[gpui::test]
    fn composes_hangul_in_place(cx: &mut TestAppContext) {
        with_input(cx, |input, window, cx| {
            input.replace_text_in_range(None, "네 ", window, cx);
            for (typed, whole) in [("ㅎ", "네 ㅎ"), ("하", "네 하"), ("한", "네 한")] {
                input.replace_and_mark_text_in_range(None, typed, Some(1..1), window, cx);
                assert_eq!(input.text(), whole);
                assert_eq!(input.marked_text_range(window, cx), Some(2..3));
            }
            input.replace_text_in_range(None, "한", window, cx);
            assert_eq!((input.text(), input.marked.clone(), input.selection.clone()), ("네 한", None, 7..7));
        });
    }

    #[gpui::test]
    fn erases_whole_characters_and_selections(cx: &mut TestAppContext) {
        with_input(cx, |input, window, cx| {
            input.set_text("a👨‍👩‍👧한", window, cx);
            input.erase(input.before(input.cursor()), window, cx);
            input.erase(input.before(input.cursor()), window, cx);
            assert_eq!(input.text(), "a");
            input.set_text("one two", window, cx);
            input.move_to(3, window, cx);
            input.select_to(0, window, cx);
            assert_eq!((input.selection.clone(), input.cursor()), (0..3, 0));
            input.erase(0, window, cx);
            assert_eq!(input.text(), " two");
        });
    }
}
