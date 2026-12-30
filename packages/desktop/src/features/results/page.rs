//! 결과 탭에서 고른 글, 표, 그림 하나. 다 된 모습 그대로 보이고, 고친 글과 표는 바뀐 곳(diff.rs)으로 바꿔 볼 수 있다.
//! 글의 한 대목이나 표의 한 칸을 고르면 그곳을 두고 리드에게 말할 수 있다.

use gpui::{AnyElement, Context, Div, FontWeight, HighlightStyle, SharedString, StrikethroughStyle, div, prelude::*, px};

use crate::{
    app::Desk,
    features::{
        results::{code::title_of, wire::{Changed, Changes, Command, Piece, Remark, Sheet}},
        talk,
    },
    lib::{
        parts::{self, CLOSE, OUT, Hint, plain},
        pick,
        theme::{Theme, mix},
        wire::{How, Kind, Page, PartKind, Tone},
    },
    reader::{PROSE, blank, framed},
};

/// 나란히 놓은 그림 하나의 폭과 높이
const SHOT: [f32; 2] = [260., 320.];

impl Desk {
    /// 고르기 전이거나 보던 것이 없어졌으면 가장 볼 만한 결과를 보인다.
    pub fn turn_to_first(&mut self) {
        let Some(changes) = &self.results.changes else { return };
        let seen = &self.results.look.seen;
        let here = match &seen.path {
            Some(path) => changes.files.iter().any(|file| file.path == *path),
            None => changes.files.iter().any(|file| file.kind == Kind::Code),
        };
        if self.results.look.chosen && here {
            return;
        }
        let first = changes.first.clone().or_else(|| changes.files.first().filter(|file| !here && file.kind != Kind::Code).map(|file| file.path.clone()));
        self.turn_to(first);
    }

    /// 이 결과를 본다. None이면 코드를 본다.
    pub fn turn_to(&mut self, path: Option<SharedString>) {
        if self.results.look.seen.path == path {
            return;
        }
        self.results.look.seen.turn_to(path.clone());
        self.results.look.parts = false;
        self.results.look.top();
        self.send(Command::See { path });
    }

    fn see_parts(&mut self, parts: bool, cx: &mut Context<Self>) {
        self.results.look.parts = parts;
        self.results.look.seen.let_go();
        self.results.look.top();
        let file = self.results.changes.as_ref().and_then(|changes| changes.files.iter().find(|file| Some(&file.path) == self.results.look.seen.path.as_ref()));
        // 많이 바뀐 파일은 볼 때 읽는다.
        if let Some(path) = file.filter(|file| parts && file.large && self.results.look.sheet(&file.path).is_none()).map(|file| file.path.clone()) {
            self.send(Command::Unfold { path });
        }
        self.unpick(cx);
        cx.notify();
    }

    /// 고른 결과. width: 놓일 칸의 폭.
    pub fn page(&self, changes: &Changes, file: &Changed, width: f32, theme: &Theme, window: &gpui::Window, cx: &mut Context<Self>) -> AnyElement {
        let seen = &self.results.look.seen;
        let body = match &seen.page {
            _ if self.results.look.parts && file.kind == Kind::Doc => match self.results.look.sheet(&file.path) {
                None => blank(say!("Reading the file…").into(), theme),
                Some(sheet) if sheet.parts.is_empty() => blank(sheet.note.clone().unwrap_or_default(), theme),
                Some(sheet) => self.edits(sheet, width, theme, cx),
            },
            _ if self.results.look.parts => div().flex_1().min_h_0().flex().flex_col().child(self.diff(changes, theme, window, cx)),
            None => blank(say!("Reading the file…").into(), theme),
            Some(page) => {
                let note = page.note.clone();
                let shown = match file.kind {
                    Kind::Table if !page.rows.is_empty() => Some(self.grid(page, width, theme, cx)),
                    Kind::Image if !page.pictures.is_empty() => Some(self.shots(page, [width, f32::from(window.viewport_size().height) - 220.], theme, cx)),
                    Kind::Doc if !page.blocks.is_empty() => Some(self.prose(page, width, None, None, theme, cx)),
                    Kind::File => Some(self.closed(file.kind, &file.name, page.bytes, (file.how != How::Deleted).then(|| { let path = file.path.clone(); move |this: &mut Self| this.send(Command::View { path: path.clone() }) }), theme, cx)),
                    _ => None,
                };
                match (shown, note) {
                    (Some(shown), Some(note)) => div().flex_1().min_h_0().flex().flex_col().child(div().flex_none().px(px(20.)).py(px(8.)).text_size(px(12.)).text_color(theme.muted).child(note)).child(shown),
                    (Some(shown), None) => shown,
                    (None, note) => blank(note.unwrap_or_default(), theme),
                }
            }
        };
        div().flex_1().min_h_0().flex().flex_col().child(self.page_head(file, theme, cx)).child(body).into_any_element()
    }

    fn page_head(&self, file: &Changed, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let seen = &self.results.look.seen;
        let page = seen.page.as_ref();
        let about = match file.kind {
            _ if file.how == How::Deleted => Some(say!("Deleted. This is how it was.").to_string()),
            Kind::Table => page.filter(|page| !page.rows.is_empty()).map(|page| say!("{rows} rows, {columns} columns", rows = page.rows.len() - 1, columns = page.rows.iter().map(Vec::len).max().unwrap_or(0))),
            Kind::Image => page.and_then(|page| page.pictures.iter().find(|shot| shot.path == file.path)).map(|shot| format!("{} × {}", shot.picture.width, shot.picture.height)),
            _ => None,
        };
        let about = about.or_else(|| file.from.clone().map(|from| say!("was {name}", name = from)));
        // 새로 만든 것은 모두 새것이라 견줄 것이 없다.
        let compared = matches!(file.kind, Kind::Doc | Kind::Table) && matches!(file.how, How::Changed | How::Renamed);
        let many = page.is_some_and(|page| page.pictures.len() > 1);
        let two = if compared {
            Some(self.two(["whole", "parts"], [say!("Contents"), say!("What changed")], self.results.look.parts, theme, cx, |this, on, cx| this.see_parts(on, cx)))
        } else if many {
            Some(self.two(["aside", "single"], [say!("Side by side"), say!("One at a time")], self.results.look.single, theme, cx, |this, on, cx| {
                this.results.look.single = on;
                cx.notify();
            }))
        } else {
            None
        };
        let path = file.path.clone();
        div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(10.))
            .h(px(46.))
            .pl(px(20.))
            .pr(px(10.))
            .border_b_1()
            .border_color(theme.line)
            .child(div().min_w_0().truncate().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).child(title_of(file)))
            .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(theme.faint).children(about))
            .children(two)
            .when(file.how != How::Deleted, |this| this.child(plain("view", OUT, theme).tooltip(|_, cx| Hint::view(say!("Open in another app"), cx)).on_click(cx.listener(move |this, _, _, _| this.send(Command::View { path: path.clone() })))))
    }

    /// 둘 가운데 하나를 고르는 단추. on: 뒤의 것을 골랐는가.
    fn two(&self, ids: [&'static str; 2], names: [&'static str; 2], on: bool, theme: &Theme, cx: &mut Context<Self>, choose: impl Fn(&mut Self, bool, &mut Context<Self>) + Copy + 'static) -> Div {
        let one = |second: bool| {
            let at = second as usize;
            div()
                .id(ids[at])
                .flex()
                .items_center()
                .h(px(24.))
                .px(px(10.))
                .rounded(px(6.))
                .cursor_pointer()
                .text_size(px(12.))
                .map(|this| if on == second { this.bg(theme.raised).font_weight(FontWeight::MEDIUM).shadow(parts::resting(false)) } else { this.text_color(theme.muted) })
                .child(names[at])
                .on_click(cx.listener(move |this, _, _, cx| choose(this, second, cx)))
        };
        div().flex().flex_none().gap(px(1.)).p(px(2.)).rounded(px(8.)).bg(theme.sunken).child(one(false)).child(one(true))
    }

    /// 고친 글. 전과 후를 나누지 않고, 뺀 글은 줄을 긋고 더한 글은 색을 깔아 한 번에 읽는다.
    fn edits(&self, sheet: &Sheet, width: f32, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let mut lines = vec![];
        for part in &sheet.parts {
            let (old, now) = (&sheet.old[part.old.0..part.old.0 + part.old.1], &sheet.now[part.now.0..part.now.0 + part.now.1]);
            if part.kind == PartKind::Fold && !self.results.look.opened(&sheet.path, part.old.0) {
                let (path, line, hover) = (sheet.path.clone(), part.old.0, theme.muted);
                lines.push(
                    div()
                        .id(("fold", line))
                        .py(px(8.))
                        .cursor_pointer()
                        .text_size(px(12.5))
                        .text_color(theme.faint)
                        .hover(move |style| style.text_color(hover))
                        .child(format!("⋯  {}", say!("{n} unchanged lines", n = part.now.1)))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.results.look.open(&path, line);
                            cx.notify();
                        }))
                        .into_any_element(),
                );
                continue;
            }
            let whole = |line: &Vec<Piece>, edit: Edit| vec![(text_of(line), edit)];
            let mixed = match part.kind {
                PartKind::Same | PartKind::Fold => now.iter().map(|line| whole(line, Edit::Kept)).collect::<Vec<_>>(),
                _ => {
                    // 위에서부터 엮을 수 있는 데까지 엮고, 남은 것은 통째로 빼고 더한 것이다.
                    let pairs = old.iter().zip(now).map_while(|(old, now)| woven(&text_of(old), &text_of(now))).collect::<Vec<_>>();
                    let rest = pairs.len();
                    let gone = old[rest..].iter().map(|line| whole(line, Edit::Gone));
                    pairs.into_iter().chain(gone).chain(now[rest..].iter().map(|line| whole(line, Edit::New))).collect()
                }
            };
            for line in mixed {
                let id = format!("edit/{}", lines.len());
                lines.push(edited(id.into(), line, theme).into_any_element());
            }
        }
        let note = sheet.note.clone().map(|note| div().pb(px(12.)).text_size(px(12.)).text_color(theme.muted).child(note));
        self.readable(div().flex().flex_col().w(px((width - 72.).min(PROSE))).children(note).children(lines), cx)
    }

    /// room: 그림이 놓일 폭과 높이.
    fn shots(&self, page: &Page, room: [f32; 2], theme: &Theme, cx: &mut Context<Self>) -> Div {
        if let Some(shot) = page.pictures.iter().find(|shot| (self.results.look.single || page.pictures.len() == 1) && shot.path == page.path) {
            return self.shot(shot, room, theme);
        }
        let shots = page.pictures.iter().map(|shot| {
            let (path, here) = (shot.path.clone(), shot.path == page.path);
            div()
                .id(SharedString::from(format!("shot/{}", shot.path)))
                .flex()
                .flex_col()
                .items_center()
                .gap(px(9.))
                .p(px(10.))
                .rounded(px(12.))
                .cursor_pointer()
                .when(here, |this| this.bg(theme.tint(0.05, theme.panel)))
                .child(div().flex().items_center().justify_center().w(px(SHOT[0])).child(framed(shot, SHOT, theme)))
                .child(div().max_w(px(SHOT[0])).truncate().text_size(px(12.5)).when(here, |this| this.font_weight(FontWeight::MEDIUM)).child(shot.name.clone()))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.results.look.chosen = true;
                    this.turn_to(Some(path.clone()));
                    cx.notify();
                }))
        });
        self.pictures(div().flex().flex_wrap().justify_center().gap(px(12.)).p(px(24.)).children(shots))
    }

    /// 고른 대목이나 칸을 두고 하는 말. 말을 쓰지 않았으면 보내지 않는다.
    pub fn spot_remark(&self, text: &str) -> Option<Remark> {
        let (_, cell, quote) = self.results.look.seen.spot().filter(|_| self.tab == crate::work::Tab::Results && !text.is_empty())?;
        Some(Remark { path: self.results.look.seen.path.clone()?, old: false, line: None, cell, quote, text: text.to_string() })
    }

    /// 말하는 칸 앞에 붙는, 고른 곳의 이름.
    pub fn spot_tag(&self, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let (name, ..) = self.results.look.seen.spot().filter(|_| self.tab == crate::work::Tab::Results)?;
        let drop = cx.listener(|this, _: &gpui::ClickEvent, _, cx| {
            this.results.look.seen.let_go();
            this.unpick(cx);
            cx.notify();
        });
        Some(talk::tag(name, theme).child(plain("let-go", CLOSE, theme).size(px(20.)).tooltip(|_, cx| Hint::view(say!("Talk about the whole work instead"), cx)).on_click(drop)))
    }
}

/// 고친 글의 한 조각이 어떻게 되었나.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Edit {
    Kept,
    Gone,
    New,
}

fn text_of(line: &[Piece]) -> String {
    line.iter().map(|piece| piece.text.as_ref()).collect()
}

/// 이보다 긴 줄은 낱말마다 견주지 않는다.
const WORDS: usize = 1000;

/// 고친 줄의 전과 후를 낱말마다 견줘 한 줄로 엮는다. 그대로인 글은 한 번만 적고, 같은 자리에서 뺀 글 다음에 더한 글을 적는다.
/// 남은 낱말이 얼마 없으면 다시 쓴 것이라, 엮으면 오히려 읽기 어렵다.
fn woven(old: &str, now: &str) -> Option<Vec<(String, Edit)>> {
    let (old, now) = (old.split_inclusive(' ').collect::<Vec<_>>(), now.split_inclusive(' ').collect::<Vec<_>>());
    if old.len().max(now.len()) > WORDS {
        return None;
    }
    // 줄의 끝에 온 낱말은 뒤의 빈칸만 다를 수 있다.
    let same = |i: usize, j: usize| old[i].trim_end() == now[j].trim_end();
    // 여기부터 끝까지 함께 있는 낱말의 수
    let mut left = vec![vec![0u16; now.len() + 1]; old.len() + 1];
    for i in (0..old.len()).rev() {
        for j in (0..now.len()).rev() {
            left[i][j] = if same(i, j) { left[i + 1][j + 1] + 1 } else { left[i + 1][j].max(left[i][j + 1]) };
        }
    }
    if (left[0][0] as usize) * 3 < old.len().min(now.len()) || left[0][0] == 0 {
        return None;
    }
    let (mut i, mut j) = (0, 0);
    let mut out: Vec<(String, Edit)> = vec![];
    let mut put = |text: &str, edit: Edit| match out.last_mut().filter(|(_, last)| *last == edit) {
        Some((last, _)) => last.push_str(text),
        None => out.push((text.into(), edit)),
    };
    while i < old.len() || j < now.len() {
        if i < old.len() && j < now.len() && same(i, j) {
            // 줄의 끝이던 낱말 뒤에 글이 더 붙으면 빈칸이 있는 쪽을 적는다.
            put(if now[j].len() > old[i].len() { now[j] } else { old[i] }, Edit::Kept);
            (i, j) = (i + 1, j + 1);
        } else if i < old.len() && (j == now.len() || left[i + 1][j] >= left[i][j + 1]) {
            put(old[i], Edit::Gone);
            i += 1;
        } else {
            put(now[j], Edit::New);
            j += 1;
        }
    }
    Some(out)
}

fn edited(id: SharedString, line: Vec<(String, Edit)>, theme: &Theme) -> Div {
    let mut text = String::new();
    let mut highlights = vec![];
    for (piece, edit) in line {
        let range = text.len()..text.len() + piece.len();
        text.push_str(&piece);
        let style = match edit {
            _ if piece.is_empty() => continue,
            Edit::Kept => continue,
            Edit::Gone => HighlightStyle { color: Some(theme.fail.into()), background_color: Some(mix(theme.fail, 0.1, theme.panel).into()), strikethrough: Some(StrikethroughStyle { thickness: px(1.), color: None }), ..Default::default() },
            Edit::New => HighlightStyle { background_color: Some(mix(theme.tone(Tone::Done), if theme.dark { 0.25 } else { 0.14 }, theme.panel).into()), ..Default::default() },
        };
        highlights.push((range, style));
    }
    let (blank, title) = (text.trim().is_empty(), text.starts_with('#'));
    // 문단 사이의 빈 줄은 좁게 띄운다.
    div().when(blank, |this| this.h(px(12.))).when(!blank, |this| this.child(pick::text(id, text).highlights(highlights))).when(title, |this| this.font_weight(FontWeight::SEMIBOLD))
}

#[cfg(test)]
mod tests {
    #[test]
    fn weaves_the_changed_words_into_one_line() {
        let woven = |old: &str, now: &str| super::woven(old, now).map(|line| line.into_iter().map(|(text, edit)| format!("{edit:?}:{text}")).collect::<Vec<_>>().join("|"));
        assert_eq!(woven("It costs $8 a month", "It costs $16 a month now").unwrap(), "Kept:It costs |Gone:$8 |New:$16 |Kept:a month |New:now");
        assert_eq!(woven("One", "Two"), None);
        assert_eq!(woven("", "Two"), None);
        assert_eq!(woven("a b c d e f g", "a x y z u v w"), None);
    }
}
