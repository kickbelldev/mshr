//! 여러 줄을 쓰는 답장 칸. gpui의 예제 examples/input.rs(Apache-2.0)를 바탕으로 줄바꿈과 위아래 이동을 더했다.
//! 한글 같은 조합 입력은 운영체제가 EntityInputHandler로 넘겨주고, 조합 중인 글자에는 밑줄을 긋는다.

use std::{ops::Range, sync::Arc};

use gpui::{
    Action, App, Bounds, ClipboardEntry, ClipboardItem, Context, CursorStyle, Element, ElementId, ElementInputHandler, Entity, EntityInputHandler, EventEmitter,
    FocusHandle, Focusable, GlobalElementId, KeyBinding, LayoutId, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point, ScrollHandle, SharedString,
    Style, TextAlign, TextRun, TextStyle, UTF16Selection, UnderlineStyle, Window, WrappedLine, actions, div, fill, point, prelude::*, px, relative, size,
};
use unicode_segmentation::UnicodeSegmentation;

use crate::{
    parts::u,
    pick::{Laid, word_at},
    theme::Theme,
    undo::{Change, Edit, History},
};

actions!(reply, [SelectAll, Paste, Cut, Copy, Undo, Redo, Newline, Submit]);

/// 커서가 갈 곳.
#[derive(Clone, Copy, Debug, PartialEq)]
enum To {
    Left,
    Right,
    Up,
    Down,
    WordLeft,
    WordRight,
    LineStart,
    LineEnd,
    Start,
    End,
}

/// 커서를 옮긴다.
#[derive(Clone, PartialEq, Action)]
#[action(namespace = reply, no_json)]
struct Move(To);

/// 여기까지 고른다.
#[derive(Clone, PartialEq, Action)]
#[action(namespace = reply, no_json)]
struct Select(To);

/// 고른 것을 지운다. 고른 것이 없으면 여기까지 지운다.
#[derive(Clone, PartialEq, Action)]
#[action(namespace = reply, no_json)]
struct Erase(To);

const CONTEXT: Option<&str> = Some("Reply");
const MAC: bool = cfg!(target_os = "macos");

/// 커서를 옮기는 키. Shift와 함께 누르면 거기까지 고른다.
macro_rules! moves {
    ($($key:literal => $to:expr),* $(,)?) => {
        [$(KeyBinding::new($key, Move($to), CONTEXT), KeyBinding::new(concat!("shift-", $key), Select($to), CONTEXT)),*]
    };
}

macro_rules! erases {
    ($($key:literal => $to:expr),* $(,)?) => {
        [$(KeyBinding::new($key, Erase($to), CONTEXT)),*]
    };
}

pub fn bind_keys(cx: &mut App) {
    cx.bind_keys(moves! { "left" => To::Left, "right" => To::Right, "up" => To::Up, "down" => To::Down, "home" => To::LineStart, "end" => To::LineEnd });
    cx.bind_keys(erases! { "backspace" => To::Left, "shift-backspace" => To::Left, "delete" => To::Right });
    if MAC {
        cx.bind_keys(moves! {
            "alt-left" => To::WordLeft, "alt-right" => To::WordRight,
            "cmd-left" => To::LineStart, "cmd-right" => To::LineEnd,
            "cmd-up" => To::Start, "cmd-down" => To::End,
        });
        cx.bind_keys(erases! { "alt-backspace" => To::WordLeft, "alt-delete" => To::WordRight, "cmd-backspace" => To::LineStart, "cmd-delete" => To::LineEnd });
    } else {
        cx.bind_keys(moves! { "ctrl-left" => To::WordLeft, "ctrl-right" => To::WordRight, "ctrl-home" => To::Start, "ctrl-end" => To::End });
        cx.bind_keys(erases! { "ctrl-backspace" => To::WordLeft, "ctrl-delete" => To::WordRight });
        cx.bind_keys([KeyBinding::new("ctrl-y", Redo, CONTEXT)]);
    }
    cx.bind_keys([
        KeyBinding::new(chord!("a"), SelectAll, CONTEXT),
        KeyBinding::new(chord!("v"), Paste, CONTEXT),
        KeyBinding::new(chord!("c"), Copy, CONTEXT),
        KeyBinding::new(chord!("x"), Cut, CONTEXT),
        KeyBinding::new(chord!("z"), Undo, CONTEXT),
        KeyBinding::new(chord!("shift-z"), Redo, CONTEXT),
        KeyBinding::new("enter", Newline, CONTEXT),
        KeyBinding::new("shift-enter", Newline, CONTEXT),
        KeyBinding::new(chord!("enter"), Submit, CONTEXT),
        KeyBinding::new("enter", Submit, Some("Reply && line")),
    ]);
}

pub struct Submitted;

/// 펼친 목록(offer)에서 이것을 골랐다.
pub struct Chosen(pub usize);

/// 글이 아니라 그림이나 파일을 붙여 넣었다. files를 켠 칸만 알린다.
pub struct Pasted(pub ClipboardItem);

pub struct Input {
    focus: FocusHandle,
    text: String,
    /// 아직 옮기지 않은 글(word!). 말을 바꾸면 따라 바뀌게 그릴 때 옮긴다.
    placeholder: &'static str,
    selection: Range<usize>,
    reversed: bool,
    marked: Option<Range<usize>>,
    history: History,
    /// 마지막으로 그린 글의 자리. 마우스와 위아래 이동, 조합 창의 위치를 여기서 찾는다.
    laid: Option<Laid>,
    dragging: bool,
    scroll: ScrollHandle,
    /// 커서를 옮겼으니 다음에 그릴 때 커서가 보이게 스크롤한다.
    follow: bool,
    min_height: f32,
    max_height: f32,
    /// 테두리 없이, 놓인 자리의 글자 크기로 쓴다.
    bare: bool,
    /// 줄바꿈 대신 Enter로 보낸다.
    line: bool,
    files: bool,
    /// 놓인 칸을 채우고, 넘치면 그 안에서 스크롤한다.
    fill: bool,
    /// 커서 아래에 펼쳐 둔 목록의 줄 수와 고른 줄. 줄이 있으면 위아래와 Enter가 목록의 것이다.
    choices: usize,
    choice: usize,
}

/// 표처럼 글과 그림이 함께 오는 것은 글로 붙인다. 파일은 이름이 글로 함께 와도 파일이다.
fn has_files(item: &ClipboardItem) -> bool {
    let entries = item.entries();
    entries.iter().any(|entry| matches!(entry, ClipboardEntry::ExternalPaths(_))) || (item.text().is_none() && entries.iter().any(|entry| matches!(entry, ClipboardEntry::Image(_))))
}

impl EventEmitter<Submitted> for Input {}
impl EventEmitter<Chosen> for Input {}
impl EventEmitter<Pasted> for Input {}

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
            history: History::default(),
            laid: None,
            dragging: false,
            scroll: ScrollHandle::new(),
            follow: false,
            min_height: 38.,
            max_height: 160.,
            bare: false,
            line: false,
            files: false,
            fill: false,
            choices: 0,
            choice: 0,
        }
    }

    /// 길게 쓰는 칸.
    pub fn page(self) -> Self {
        Self { min_height: 110., max_height: 360., bare: true, ..self }
    }

    /// 여러 줄을 고치는, 테두리 있는 칸.
    pub fn tall(self) -> Self {
        Self { min_height: 150., max_height: 260., ..self }
    }

    /// 이름처럼 한 줄로 쓰는 칸.
    pub fn short(self) -> Self {
        Self { line: true, ..self }
    }

    /// 한마디씩 주고받는 칸.
    pub fn line(self) -> Self {
        Self { min_height: 20., max_height: 140., bare: true, line: true, ..self }
    }

    /// 놓인 칸을 다 쓰는 칸.
    pub fn fill(self) -> Self {
        Self { fill: true, bare: true, ..self }
    }

    /// 커서 앞에서 열고 아직 닫지 않은 [[ 뒤에 쓴 이름의 자리.
    pub fn linking(&self) -> Option<Range<usize>> {
        let at = self.cursor();
        if self.selection.len() > 0 {
            return None;
        }
        let line = self.text[..at].rfind('\n').map_or(0, |i| i + 1);
        let start = line + self.text[line..at].rfind("[[")? + 2;
        (!self.text[start..at].contains(['[', ']', '|', '#'])).then_some(start..at)
    }

    /// 이 글자 바로 아래. 창에서의 자리다.
    pub fn below(&self, index: usize) -> Option<Point<Pixels>> {
        let laid = self.laid.as_ref()?;
        let at = laid.point_of(index.min(laid.len()));
        Some(laid.bounds.origin + point(at.x, at.y + laid.line_height))
    }

    /// 목록을 펼치거나(count가 0이면) 접는다. fresh: 목록이 바뀌었으니 첫 줄부터 고른다.
    pub fn offer(&mut self, count: usize, fresh: bool, cx: &mut Context<Self>) {
        if self.choices != count || fresh {
            (self.choices, self.choice) = (count, 0);
            cx.notify();
        }
    }

    pub fn choice(&self) -> usize {
        self.choice
    }

    /// 쓰던 이름을 이 이름으로 바꾸고 링크를 닫는다.
    pub fn link(&mut self, range: Range<usize>, name: &str, window: &mut Window, cx: &mut Context<Self>) {
        let closed = self.text[range.end..].starts_with("]]");
        let end = range.end + if closed { 2 } else { 0 };
        self.marked = None;
        self.replace(Some(range.start..end), &format!("{name}]]"), Edit::Whole, window, cx);
    }

    /// 그림과 파일도 받는 칸.
    pub fn files(self) -> Self {
        Self { files: true, ..self }
    }

    pub fn set_hint(&mut self, hint: &'static str) {
        self.placeholder = hint;
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    /// 칸을 이 글로 새로 채운다. 그 전으로는 되돌리지 않는다.
    pub fn set_text(&mut self, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.rewrite(text, window, cx);
        self.history = History::default();
    }

    /// 쓰던 글을 이 글로 바꾼다. 되돌릴 수 있다.
    pub fn rewrite(&mut self, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.marked = None;
        self.replace(Some(0..self.text.len()), text, Edit::Whole, window, cx);
    }

    fn cursor(&self) -> usize {
        if self.reversed { self.selection.start } else { self.selection.end }
    }

    fn move_to(&mut self, index: usize, window: &Window, cx: &mut Context<Self>) {
        self.selection = index..index;
        self.reversed = false;
        self.moved(window, cx);
    }

    fn moved(&mut self, window: &Window, cx: &mut Context<Self>) {
        self.history.seal();
        self.follow = true;
        window.notify_text_selection_changed(&self.focus);
        cx.notify();
    }

    fn select_to(&mut self, index: usize, window: &Window, cx: &mut Context<Self>) {
        let anchor = if self.reversed { self.selection.end } else { self.selection.start };
        self.reversed = index < anchor;
        self.selection = index.min(anchor)..index.max(anchor);
        self.moved(window, cx);
    }

    fn before(&self, index: usize) -> usize {
        self.text[..index].grapheme_indices(true).next_back().map_or(0, |(i, _)| i)
    }

    fn after(&self, index: usize) -> usize {
        self.text[index..].graphemes(true).next().map_or(self.text.len(), |g| index + g.len())
    }

    fn place(&self, to: To) -> usize {
        let at = self.cursor();
        match to {
            To::Left => self.before(at),
            To::Right => self.after(at),
            To::Up => self.beside(-1.),
            To::Down => self.beside(1.),
            // 낱말의 처음과 끝. 사이의 빈칸과 문장 부호는 건너뛴다.
            To::WordLeft => self.text[..at].unicode_word_indices().next_back().map_or(0, |(i, _)| i),
            To::WordRight => self.text[at..].unicode_word_indices().next().map_or(self.text.len(), |(i, word)| at + i + word.len()),
            To::LineStart => self.line_edge(false),
            To::LineEnd => self.line_edge(true),
            To::Start => 0,
            To::End => self.text.len(),
        }
    }

    fn go(&mut self, to: To, window: &Window, cx: &mut Context<Self>) {
        let index = match to {
            To::Left if !self.selection.is_empty() => self.selection.start,
            To::Right if !self.selection.is_empty() => self.selection.end,
            _ => self.place(to),
        };
        self.move_to(index, window, cx);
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

    fn erase(&mut self, to: To, window: &mut Window, cx: &mut Context<Self>) {
        let (at, edit) = (self.cursor(), if matches!(to, To::Left | To::Right) { Edit::Erased } else { Edit::Whole });
        let range = if self.selection.is_empty() {
            // 줄의 끝에서 줄 끝까지 지우면 줄바꿈을 지운다.
            let index = match (to, self.place(to)) {
                (To::LineStart, index) if index == at => self.before(at),
                (To::LineEnd, index) if index == at => self.after(at),
                (_, index) => index,
            };
            index.min(at)..index.max(at)
        } else {
            self.selection.clone()
        };
        if !range.is_empty() {
            self.replace(Some(range), "", edit, window, cx);
        }
    }

    fn copy(&self, cx: &mut Context<Self>) {
        if !self.selection.is_empty() {
            cx.write_to_clipboard(ClipboardItem::new_string(self.text[self.selection.clone()].to_string()));
        }
    }

    /// 이 높이의 줄이 칸 밖에 있으면 보이게 스크롤한다.
    fn reveal(&self, top: Pixels, line_height: Pixels, window: &Window) {
        let (view, offset) = (self.scroll.bounds(), self.scroll.offset());
        let by = (view.top() - top).max(px(0.)) + (view.bottom() - top - line_height).min(px(0.));
        if by != px(0.) {
            let scroll = self.scroll.clone();
            window.on_next_frame(move |window, _| {
                scroll.set_offset(point(offset.x, (offset.y + by).clamp(-scroll.max_offset().y, px(0.))));
                window.refresh();
            });
        }
    }

    fn index_under(&self, position: Point<Pixels>) -> usize {
        self.laid.as_ref().map_or(0, |laid| laid.index_at(position - laid.bounds.origin))
    }

    /// range가 없으면 조합 중인 글자를, 그것도 없으면 고른 것을 바꾼다.
    fn replace(&mut self, range: Option<Range<usize>>, new: &str, edit: Edit, window: &mut Window, cx: &mut Context<Self>) {
        let marked = self.marked.take();
        let edit = if marked.is_some() { Edit::Composed } else { edit };
        let range = range.or(marked).unwrap_or(self.selection.clone());
        self.history.record(&self.text, &range, new, &self.selection, edit);
        self.put(&range, new, window, cx);
    }

    fn put(&mut self, range: &Range<usize>, new: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.text.replace_range(range.clone(), new);
        let end = range.start + new.len();
        self.selection = end..end;
        self.reversed = false;
        self.follow = true;
        window.notify_text_input_changed(&self.focus);
        cx.notify();
    }

    /// 되돌리거나 다시 한 것을 적용한다. 조합하던 글자는 거기서 끝난 것으로 본다.
    fn step(&mut self, change: Option<Change>, window: &mut Window, cx: &mut Context<Self>) {
        self.marked = None;
        if let Some(change) = change {
            self.put(&change.range, &change.text, window, cx);
            self.selection = change.selection;
        }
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
        self.replace(range, new, Edit::Typed, window, cx);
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
        self.replace(range, new, Edit::Typed, window, cx);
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
        let laid = Laid::new(lines.iter().map(|line| Arc::clone(line)).collect(), bounds, window.line_height());
        let theme = Theme::of(window.appearance());
        if !selection.is_empty() && !empty {
            laid.paint(&selection, &theme, window);
        }
        let mut origin = bounds.origin;
        for line in lines.iter() {
            line.paint(origin, laid.line_height, TextAlign::Left, None, window, cx).ok();
            origin.y += line.size(laid.line_height).height;
        }
        let at = if empty { Point::default() } else { laid.point_of(cursor) };
        if focus.is_focused(window) && selection.is_empty() {
            window.paint_quad(fill(Bounds::new(bounds.origin + at, size(px(1.5), laid.line_height)), theme.ink));
        }
        let line_height = laid.line_height;
        self.input.update(cx, |input, _| {
            input.laid = (!empty).then_some(laid);
            if std::mem::take(&mut input.follow) {
                input.reveal(bounds.top() + at.y, line_height, window);
            }
        });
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
            .on_action(cx.listener(|this, Move(to), window, cx| match to {
                To::Up | To::Down if this.choices > 0 => {
                    let step = if *to == To::Down { 1 } else { this.choices - 1 };
                    this.choice = (this.choice + step) % this.choices;
                    cx.notify();
                }
                _ => this.go(*to, window, cx),
            }))
            .on_action(cx.listener(|this, Select(to), window, cx| this.select_to(this.place(*to), window, cx)))
            .on_action(cx.listener(|this, Erase(to), window, cx| this.erase(*to, window, cx)))
            .on_action(cx.listener(|this, _: &Undo, window, cx| {
                let change = this.history.undo();
                this.step(change, window, cx)
            }))
            .on_action(cx.listener(|this, _: &Redo, window, cx| {
                let change = this.history.redo();
                this.step(change, window, cx)
            }))
            .on_action(cx.listener(|this, _: &SelectAll, window, cx| {
                this.move_to(0, window, cx);
                this.select_to(this.text.len(), window, cx)
            }))
            .on_action(cx.listener(|this, _: &Paste, window, cx| {
                let Some(item) = cx.read_from_clipboard() else { return };
                if this.files && has_files(&item) {
                    cx.emit(Pasted(item));
                } else if let Some(text) = item.text() {
                    this.replace(None, &text.replace("\r\n", "\n"), Edit::Whole, window, cx);
                }
            }))
            .on_action(cx.listener(|this, _: &Copy, _, cx| this.copy(cx)))
            .on_action(cx.listener(|this, _: &Cut, window, cx| {
                this.copy(cx);
                if !this.selection.is_empty() {
                    this.replace(None, "", Edit::Whole, window, cx);
                }
            }))
            .on_action(cx.listener(|this, _: &Newline, window, cx| match this.choices {
                0 => this.replace(None, "\n", Edit::Typed, window, cx),
                _ => cx.emit(Chosen(this.choice)),
            }))
            .on_action(cx.listener(|_, _: &Submit, _, cx| cx.emit(Submitted)))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, event: &MouseDownEvent, window, cx| {
                    this.dragging = event.click_count < 2;
                    window.focus(&this.focus, cx);
                    let index = this.index_under(event.position);
                    if event.modifiers.shift {
                        return this.select_to(index, window, cx);
                    }
                    this.move_to(index, window, cx);
                    if event.click_count > 1 {
                        // 두 번 누르면 낱말을, 세 번 누르면 줄을 고른다.
                        let range = if event.click_count == 2 { word_at(&this.text, index) } else { this.line_edge(false)..this.line_edge(true) };
                        this.move_to(range.start, window, cx);
                        this.select_to(range.end, window, cx);
                    }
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
            .when(self.fill, |this| this.h_full())
            .when(!self.fill, |this| this.max_h(u(self.max_height)))
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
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
            input.erase(To::Left, window, cx);
            input.erase(To::Left, window, cx);
            assert_eq!(input.text(), "a");
            input.set_text("one two", window, cx);
            input.move_to(3, window, cx);
            input.select_to(0, window, cx);
            assert_eq!((input.selection.clone(), input.cursor()), (0..3, 0));
            input.erase(To::Start, window, cx);
            assert_eq!(input.text(), " two");
        });
    }

    #[gpui::test]
    fn undoes_typing_word_by_word(cx: &mut TestAppContext) {
        with_input(cx, |input, window, cx| {
            let undo = |input: &mut Input, window: &mut Window, cx: &mut Context<Input>| {
                let change = input.history.undo();
                input.step(change, window, cx);
            };
            let redo = |input: &mut Input, window: &mut Window, cx: &mut Context<Input>| {
                let change = input.history.redo();
                input.step(change, window, cx);
            };
            for ch in "one two".chars() {
                input.replace_text_in_range(None, &ch.to_string(), window, cx);
            }
            input.erase(To::Left, window, cx);
            input.erase(To::Left, window, cx);
            assert_eq!(input.text(), "one t");
            undo(input, window, cx);
            assert_eq!((input.text(), input.selection.clone()), ("one two", 7..7));
            undo(input, window, cx);
            assert_eq!(input.text(), "one ");
            redo(input, window, cx);
            assert_eq!((input.text(), input.selection.clone()), ("one two", 7..7));
            // 고른 것을 덮어썼으면 고른 채로 돌아온다. 새로 고치면 다시 하기는 없다.
            input.move_to(0, window, cx);
            input.select_to(3, window, cx);
            input.replace_text_in_range(None, "1", window, cx);
            assert_eq!(input.text(), "1 two");
            undo(input, window, cx);
            assert_eq!((input.text(), input.selection.clone()), ("one two", 0..3));
            input.erase(To::Left, window, cx);
            redo(input, window, cx);
            assert_eq!(input.text(), " two");
            // 고른 답으로 바꾼 것은 되돌리고, 새로 채운 칸은 되돌리지 않는다.
            input.rewrite("답", window, cx);
            undo(input, window, cx);
            assert_eq!(input.text(), " two");
            input.set_text("", window, cx);
            undo(input, window, cx);
            assert_eq!(input.text(), "");
        });
    }

    #[gpui::test]
    fn finds_and_closes_the_link_being_written(cx: &mut TestAppContext) {
        with_input(cx, |input, window, cx| {
            input.set_text("[[가]] 뒤에 [[쿠", window, cx);
            let range = input.linking().unwrap();
            assert_eq!(&input.text()[range.clone()], "쿠");
            input.link(range, "쿠폰 사용", window, cx);
            assert_eq!((input.text(), input.linking()), ("[[가]] 뒤에 [[쿠폰 사용]]", None));
            // 이미 닫힌 링크의 이름을 고치면 닫는 표시를 더하지 않는다.
            input.move_to("[[가".len(), window, cx);
            input.link(input.linking().unwrap(), "나", window, cx);
            assert_eq!((input.text(), input.cursor()), ("[[나]] 뒤에 [[쿠폰 사용]]", "[[나]]".len()));
            input.set_text("[[\n", window, cx);
            assert_eq!(input.linking(), None);
        });
    }

    #[gpui::test]
    fn undoes_composed_hangul_as_written(cx: &mut TestAppContext) {
        with_input(cx, |input, window, cx| {
            let compose = |input: &mut Input, steps: &[&str], window: &mut Window, cx: &mut Context<Input>| {
                for typed in steps {
                    input.replace_and_mark_text_in_range(None, typed, Some(1..1), window, cx);
                }
            };
            let commit = |input: &mut Input, typed: &str, window: &mut Window, cx: &mut Context<Input>| input.replace_text_in_range(None, typed, window, cx);
            let undo = |input: &mut Input, window: &mut Window, cx: &mut Context<Input>| {
                let change = input.history.undo();
                input.step(change, window, cx);
            };
            // "한글 써" 에서 "써"는 아직 조합 중이다.
            compose(input, &["ㅎ", "하", "한"], window, cx);
            commit(input, "한", window, cx);
            compose(input, &["ㄱ", "그", "글"], window, cx);
            commit(input, "글", window, cx);
            commit(input, " ", window, cx);
            compose(input, &["ㅆ", "써"], window, cx);
            assert_eq!(input.text(), "한글 써");
            undo(input, window, cx);
            assert_eq!((input.text(), input.marked.clone(), input.selection.clone()), ("한글 ", None, 7..7));
            // 다시 한 글자는 조합 중이 아니라, 그 뒤에 이어 쓴다.
            let change = input.history.redo();
            input.step(change, window, cx);
            compose(input, &["ㅂ"], window, cx);
            assert_eq!(input.text(), "한글 써ㅂ");
            undo(input, window, cx);
            undo(input, window, cx);
            undo(input, window, cx);
            assert_eq!(input.text(), "");
            // 조합하다 그만둔 것은 한 걸음이 아니다.
            commit(input, "가", window, cx);
            input.move_to(0, window, cx);
            compose(input, &["ㄴ", ""], window, cx);
            undo(input, window, cx);
            assert_eq!(input.text(), "");
        });
    }

    #[gpui::test]
    fn moves_and_erases_by_word_and_line(cx: &mut TestAppContext) {
        with_input(cx, |input, window, cx| {
            input.set_text("쿠폰을 고쳐줘. now\nlast line", window, cx);
            let at = |input: &Input| input.text()[..input.cursor()].to_string();
            let mut go = |input: &mut Input, to: To| {
                input.go(to, window, cx);
                at(input)
            };
            assert_eq!(go(input, To::Start), "");
            assert_eq!(go(input, To::WordRight), "쿠폰을");
            assert_eq!(go(input, To::WordRight), "쿠폰을 고쳐줘");
            assert_eq!(go(input, To::LineEnd), "쿠폰을 고쳐줘. now");
            assert_eq!(go(input, To::WordLeft), "쿠폰을 고쳐줘. ");
            assert_eq!(go(input, To::WordLeft), "쿠폰을 ");
            assert_eq!(go(input, To::End), "쿠폰을 고쳐줘. now\nlast line");
            input.erase(To::WordLeft, window, cx);
            assert_eq!(input.text(), "쿠폰을 고쳐줘. now\nlast ");
            input.erase(To::LineStart, window, cx);
            assert_eq!(input.text(), "쿠폰을 고쳐줘. now\n");
            input.erase(To::LineStart, window, cx);
            assert_eq!(input.text(), "쿠폰을 고쳐줘. now");
            input.select_to(input.place(To::WordLeft), window, cx);
            input.erase(To::WordLeft, window, cx);
            assert_eq!(input.text(), "쿠폰을 고쳐줘. ");
        });
    }
}
