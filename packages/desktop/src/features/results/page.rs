//! 결과 탭에서 고른 글, 표, 그림 하나. 다 된 모습 그대로 보이고, 고친 글과 표는 바뀐 곳(diff.rs)으로 바꿔 볼 수 있다.
//! 글의 한 대목이나 표의 한 칸을 고르면 그곳을 두고 리드에게 말할 수 있다.

use std::{ops::Range, sync::Arc};

use gpui::{AnyElement, Context, Div, FontWeight, HighlightStyle, MouseButton, ScrollHandle, SharedString, Stateful, StrikethroughStyle, UniformListScrollHandle, div, prelude::*, px, uniform_list};

use crate::{
    app::Desk,
    features::results::{code::title_of, wire::{Changed, Changes, Command, Piece, Remark, Sheet}},
    lib::{
        files::sign_of,
        parts::{self, cells, icon, photo, plain, runs, table, CLOSE, Hint, OUT},
        pick,
        theme::{mix, MONO, Theme},
        wire::{Block, BlockKind, How, Kind, Page, PartKind, Shot, Tone},
    },
};

/// 글 한 줄이 읽기 좋은 폭
const PROSE: f32 = 720.;
const ROW: f32 = 38.;
/// 표의 칸 폭. 이보다 긴 글은 자르고, 올려놓으면 다 보인다.
const CELL: [f32; 2] = [72., 340.];
/// 나란히 놓은 그림 하나의 폭과 높이
const SHOT: [f32; 2] = [260., 320.];

/// 결과 탭에서 보고 있는 것.
#[derive(Default)]
pub struct Seen {
    /// 없으면 코드를 본다.
    pub path: Option<SharedString>,
    /// bridge가 읽어 준 것. path를 바꾸면 새로 올 때까지 비어 있다.
    pub page: Option<Arc<Page>>,
    /// 사용자가 골랐는가. 고르기 전에는 가장 볼 만한 것을 따라간다.
    pub chosen: bool,
    /// 중간 자료를 펼쳤는가
    pub steps: bool,
    /// 다 된 모습 대신 바뀐 곳을 본다.
    pub parts: bool,
    /// 그림을 나란히 두지 않고 하나만 크게 본다.
    pub single: bool,
    /// 고른 글
    quote: Option<String>,
    /// 고른 칸의 줄과 자리. 0번째 줄은 제목이다.
    cell: Option<(usize, usize)>,
    scroll: ScrollHandle,
    grid: UniformListScrollHandle,
}

impl Seen {
    pub fn turn_to(&mut self, path: Option<SharedString>) {
        let Self { chosen, steps, single, .. } = *self;
        *self = Self { path, chosen, steps, single, ..Self::default() };
    }

    /// 새로 읽은 것. 그 사이 다른 것을 골랐으면 버린다.
    pub fn put(&mut self, page: Arc<Page>) {
        if self.path.as_ref() != Some(&page.path) {
            return;
        }
        // 고른 칸에 있던 글이 달라졌으면 엉뚱한 것을 고른 채로 두지 않는다.
        let at = |page: &Page| self.cell.and_then(|(row, column)| page.rows.get(row)?.get(column).cloned());
        if self.page.as_ref().is_some_and(|was| at(was) != at(&page)) {
            self.cell = None;
        }
        self.page = Some(page);
    }

    /// 고른 곳: 부르는 이름, 표의 칸이면 그 자리, 거기 적힌 글.
    fn spot(&self) -> Option<(SharedString, Option<String>, String)> {
        if let Some((row, column)) = self.cell {
            let page = self.page.as_ref()?;
            let place = place_of(&page.rows, row, column);
            return Some((place.clone().into(), Some(place), page.rows.get(row)?.get(column)?.to_string()));
        }
        let quote = self.quote.clone()?;
        Some((quote.split_whitespace().collect::<Vec<_>>().join(" ").into(), None, quote))
    }

    /// 고른 칸의 글.
    pub fn copied(&self) -> Option<String> {
        self.cell.and_then(|_| self.spot()).map(|(.., text)| text)
    }

    pub fn let_go(&mut self) {
        (self.quote, self.cell) = (None, None);
    }
}

/// 칸을 부르는 이름: 그 줄의 이름과 그 자리의 제목.
fn place_of(rows: &[Vec<SharedString>], row: usize, column: usize) -> String {
    let name = |row: usize, column: usize| rows.get(row).and_then(|row| row.get(column)).map(|text| text.trim()).filter(|text| !text.is_empty());
    let names = [name(row, 0).filter(|_| row > 0 && column > 0), name(0, column)];
    let names = names.into_iter().flatten().collect::<Vec<_>>();
    if names.is_empty() { format!("{}:{}", row + 1, column + 1) } else { names.join(" · ") }
}

/// 자리마다의 폭. 남으면 고루 넓힌다.
fn widths(rows: &[Vec<SharedString>], room: f32) -> Vec<f32> {
    let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
    let long = |column: usize| rows.iter().filter_map(|row| row.get(column)).map(|text| cells(text)).max().unwrap_or(0) as f32;
    let widths = (0..columns).map(|column| (long(column) * 7.2 + 34.).clamp(CELL[0], CELL[1])).collect::<Vec<_>>();
    let all = widths.iter().sum::<f32>().max(1.);
    let more = (room / all).max(1.);
    widths.into_iter().map(|width| width * more).collect()
}

/// 숫자만 있는 자리는 오른쪽에 맞춘다.
fn numeric(rows: &[Vec<SharedString>], column: usize) -> bool {
    let mut body = rows.iter().skip(1).filter_map(|row| row.get(column)).map(|text| text.trim()).filter(|text| !text.is_empty()).peekable();
    body.peek().is_some() && body.all(|text| text.trim_start_matches(['-', '+', '$', '₩', '€', '¥', '£']).trim_end_matches('%').replace(',', "").parse::<f64>().is_ok())
}

fn size_of(bytes: u64) -> String {
    let kilo = bytes as f64 / 1024.;
    if bytes < 1024 { format!("{bytes} B") } else if kilo < 1024. { format!("{kilo:.0} KB") } else { format!("{:.1} MB", kilo / 1024.) }
}

impl Desk {
    /// 지금 화면에 있는 것: 보고 있는 스킬, 프로젝트 화면이면 거기서 연 파일, 아니면 결과 탭의 것.
    pub fn on_page(&self) -> &Seen {
        match self.bench() {
            Some(bench) if self.on_bench() => &bench.seen,
            _ if self.on_binder() => &self.binder.seen,
            _ => &self.look.seen,
        }
    }

    fn on_page_mut(&mut self) -> &mut Seen {
        if self.on_bench() { &mut self.bench_mut().seen } else if self.on_binder() { &mut self.binder.seen } else { &mut self.look.seen }
    }

    /// 고르기 전이거나 보던 것이 없어졌으면 가장 볼 만한 결과를 보인다.
    pub fn turn_to_first(&mut self) {
        let Some(changes) = &self.changes else { return };
        let seen = &self.look.seen;
        let here = match &seen.path {
            Some(path) => changes.files.iter().any(|file| file.path == *path),
            None => changes.files.iter().any(|file| file.kind == Kind::Code),
        };
        if seen.chosen && here {
            return;
        }
        let first = changes.first.clone().or_else(|| changes.files.first().filter(|file| !here && file.kind != Kind::Code).map(|file| file.path.clone()));
        self.turn_to(first);
    }

    /// 이 결과를 본다. None이면 코드를 본다.
    pub fn turn_to(&mut self, path: Option<SharedString>) {
        if self.look.seen.path == path {
            return;
        }
        self.look.seen.turn_to(path.clone());
        self.look.top();
        self.send(Command::See { path });
    }

    fn see_parts(&mut self, parts: bool, cx: &mut Context<Self>) {
        self.look.seen.parts = parts;
        self.look.seen.let_go();
        self.look.top();
        let file = self.changes.as_ref().and_then(|changes| changes.files.iter().find(|file| Some(&file.path) == self.look.seen.path.as_ref()));
        // 많이 바뀐 파일은 볼 때 읽는다.
        if let Some(path) = file.filter(|file| parts && file.large && self.look.sheet(&file.path).is_none()).map(|file| file.path.clone()) {
            self.send(Command::Unfold { path });
        }
        self.unpick(cx);
        cx.notify();
    }

    /// 고른 결과. width: 놓일 칸의 폭.
    pub fn page(&self, changes: &Changes, file: &Changed, width: f32, theme: &Theme, window: &gpui::Window, cx: &mut Context<Self>) -> AnyElement {
        let seen = &self.look.seen;
        let body = match &seen.page {
            _ if seen.parts && file.kind == Kind::Doc => match self.look.sheet(&file.path) {
                None => said(say!("Reading the file…").into(), theme),
                Some(sheet) if sheet.parts.is_empty() => said(sheet.note.clone().unwrap_or_default(), theme),
                Some(sheet) => self.edits(sheet, width, theme, cx),
            },
            _ if seen.parts => div().flex_1().min_h_0().flex().flex_col().child(self.diff(changes, theme, window, cx)),
            None => said(say!("Reading the file…").into(), theme),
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
                    (None, note) => said(note.unwrap_or_default(), theme),
                }
            }
        };
        div().flex_1().min_h_0().flex().flex_col().child(self.page_head(file, theme, cx)).child(body).into_any_element()
    }

    fn page_head(&self, file: &Changed, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let seen = &self.look.seen;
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
            Some(self.two(["whole", "parts"], [say!("Contents"), say!("What changed")], seen.parts, theme, cx, |this, on, cx| this.see_parts(on, cx)))
        } else if many {
            Some(self.two(["aside", "single"], [say!("Side by side"), say!("One at a time")], seen.single, theme, cx, |this, on, cx| {
                this.look.seen.single = on;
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
            if part.kind == PartKind::Fold && !self.look.opened(&sheet.path, part.old.0) {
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
                            this.look.open(&path, line);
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

    /// 글. 고른 대목은 아래쪽 칸에서 리드에게 할 말에 붙는다.
    /// before, after: 글의 위와 아래에 함께 스크롤되는 것.
    pub fn prose(&self, page: &Page, width: f32, before: Option<Div>, after: Option<Div>, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let room = (width - 72.).min(PROSE);
        let first = before.is_none();
        let column = page.blocks.iter().enumerate().fold(div().flex().flex_col().w(px(room)).children(before), |column, (at, block)| column.child(passage(at + !first as usize, block, room, theme)));
        self.readable(column.children(after), cx)
    }

    /// 읽고 고를 수 있는 글을 가운데에 놓는다.
    fn readable(&self, column: Div, cx: &mut Context<Self>) -> Div {
        let path = self.on_page().path.clone().unwrap_or_default();
        let sheet = div().id("prose").size_full().overflow_y_scroll().track_scroll(&self.on_page().scroll).child(div().flex().justify_center().pt(px(28.)).pb(px(48.)).text_size(px(14.5)).line_height(px(25.)).child(column));
        // 고르다가 판 밖에서 떼어도 고른 것이다.
        let done = |this: &mut Self, cx: &mut Context<Self>| {
            let quote = pick::picked(cx).filter(|text| !text.trim().is_empty());
            if quote != this.on_page().quote {
                this.on_page_mut().quote = quote;
                cx.notify();
            }
        };
        div()
            .flex_1()
            .min_h_0()
            .on_mouse_up(MouseButton::Left, cx.listener(move |this, _, _, cx| done(this, cx)))
            .on_mouse_up_out(MouseButton::Left, cx.listener(move |this, _, _, cx| if pick::picking(cx) { done(this, cx) }))
            .child(pick::area(format!("page/{path}"), self.on_page().scroll.clone(), &self.focus, sheet))
    }

    pub fn grid(&self, page: &Arc<Page>, width: f32, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let seen = self.on_page();
        let widths = Arc::new(widths(&page.rows, width - 2.));
        let right = Arc::new((0..widths.len()).map(|column| numeric(&page.rows, column)).collect::<Vec<_>>());
        let (cell, colors, desk) = (seen.cell, *theme, cx.weak_entity());
        let line = {
            let (page, widths) = (page.clone(), widths.clone());
            move |row: usize| {
                let one = |(column, width): (usize, &f32)| {
                    let text = page.rows[row].get(column).cloned().unwrap_or_default();
                    let (on, desk) = (cell == Some((row, column)), desk.clone());
                    // 여러 줄이 든 칸은 한 줄로 이어 보인다.
                    let brief = SharedString::from(text.split_whitespace().collect::<Vec<_>>().join(" "));
                    let cut = cells(&brief) as f32 * 7.2 + 28. > *width || text.contains('\n');
                    div()
                        .id(("cell", row * widths.len() + column))
                        .flex()
                        .flex_none()
                        .items_center()
                        .w(px(*width))
                        .h_full()
                        .px(px(13.))
                        .border_b_1()
                        .border_color(colors.line)
                        .when(column + 1 < widths.len(), |this| this.border_r_1())
                        .when(right[column], |this| this.justify_end())
                        .when(row == 0, |this| this.bg(colors.tint(0.03, colors.panel)).text_color(colors.muted))
                        .when(row == 0 || column == 0, |this| this.font_weight(FontWeight::MEDIUM))
                        .when(on, |this| this.bg(colors.picked()).border_1().border_color(colors.work))
                        .child(div().min_w_0().truncate().child(brief))
                        .when(cut, |this| this.tooltip(move |_, cx| Hint::view(text.clone(), cx)))
                        .on_click(move |_, _, cx| {
                            desk.update(cx, |this, cx| {
                                this.on_page_mut().cell = if on { None } else { Some((row, column)) };
                                cx.notify();
                            })
                            .ok();
                        })
                };
                div().flex().h(px(ROW)).children(widths.iter().enumerate().map(one)).into_any_element()
            }
        };
        let head = line(0);
        let rows = uniform_list("rows", page.rows.len() - 1, move |range: Range<usize>, _, _| range.map(|row| line(row + 1)).collect::<Vec<_>>()).track_scroll(&seen.grid).flex_1().min_h_0();
        // 제목은 위에 남고, 옆으로는 함께 밀린다.
        let sheet = div().flex().flex_col().h_full().w(px(widths.iter().sum())).child(div().flex_none().child(head)).child(rows);
        div().flex_1().min_h_0().text_size(px(13.)).child(div().id("grid").size_full().overflow_x_scroll().restrict_scroll_to_axis().child(sheet))
    }

    /// room: 그림이 놓일 폭과 높이.
    pub fn shots(&self, page: &Page, room: [f32; 2], theme: &Theme, cx: &mut Context<Self>) -> Div {
        let alone = self.on_page().single || page.pictures.len() == 1;
        let one = |shot: &Shot, room: [f32; 2]| {
            photo(&shot.picture, room[0], room[1]).rounded(px(8.)).border_1().border_color(theme.line)
        };
        let sheet = div().id("shots").size_full().overflow_y_scroll().track_scroll(&self.on_page().scroll);
        let frame = |sheet: Stateful<Div>| div().flex_1().min_h_0().child(sheet);
        if let Some(shot) = page.pictures.iter().find(|shot| alone && shot.path == page.path) {
            return frame(sheet.child(div().flex().justify_center().p(px(28.)).child(one(shot, [room[0] - 60., room[1].max(200.)]))));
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
                .child(div().flex().items_center().justify_center().w(px(SHOT[0])).child(one(shot, SHOT)))
                .child(div().max_w(px(SHOT[0])).truncate().text_size(px(12.5)).when(here, |this| this.font_weight(FontWeight::MEDIUM)).child(shot.name.clone()))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.look.seen.chosen = true;
                    this.turn_to(Some(path.clone()));
                    cx.notify();
                }))
        });
        frame(sheet.child(div().flex().flex_wrap().justify_center().gap(px(12.)).p(px(24.)).children(shots)))
    }

    /// 앱이 그리지 못하는 파일.
    pub fn closed(&self, kind: Kind, name: &SharedString, bytes: Option<u64>, open: Option<impl Fn(&mut Self) + 'static>, theme: &Theme, cx: &mut Context<Self>) -> Div {
        div()
            .flex_1()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(px(6.))
            .child(icon(sign_of(kind), 34., 1.3, theme.faint))
            .child(div().mt(px(8.)).font_weight(FontWeight::MEDIUM).child(name.clone()))
            .children(bytes.map(|bytes| div().text_size(px(12.5)).text_color(theme.muted).child(size_of(bytes))))
            .children(open.map(|open| parts::button("open-file", theme).mt(px(10.)).child(say!("Open in another app")).on_click(cx.listener(move |this, _, _, _| open(this)))))
    }

    /// 고른 대목이나 칸을 두고 하는 말. 말을 쓰지 않았으면 보내지 않는다.
    pub fn spot_remark(&self, text: &str) -> Option<Remark> {
        let (_, cell, quote) = self.look.seen.spot().filter(|_| self.tab == crate::work::Tab::Results && !text.is_empty())?;
        Some(Remark { path: self.look.seen.path.clone()?, old: false, line: None, cell, quote, text: text.to_string() })
    }

    /// 말하는 칸 앞에 붙는, 고른 곳의 이름.
    pub fn spot_tag(&self, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let (name, ..) = self.look.seen.spot().filter(|_| self.tab == crate::work::Tab::Results)?;
        let drop = cx.listener(|this, _: &gpui::ClickEvent, _, cx| {
            this.look.seen.let_go();
            this.unpick(cx);
            cx.notify();
        });
        Some(crate::features::talk::dock::tag(name, theme).child(plain("let-go", CLOSE, theme).size(px(20.)).tooltip(|_, cx| Hint::view(say!("Talk about the whole work instead"), cx)).on_click(drop)))
    }
}

/// 보일 것이 없을 때 하는 말.
fn said(text: SharedString, theme: &Theme) -> Div {
    div().flex_1().flex().items_center().justify_center().p(px(40.)).text_size(px(13.)).text_color(theme.muted).child(text)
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

/// 글의 한 덩어리. 제목 위는 넓게, 목록의 줄 사이는 좁게 띄운다.
fn passage(at: usize, block: &Block, room: f32, theme: &Theme) -> Div {
    let id = format!("page/{at}");
    let text = runs(id.clone().into(), block, theme);
    let gap = |above: f32| div().pt(px(if at == 0 { 0. } else { above }));
    match block.kind {
        BlockKind::Text => gap(12.).child(text),
        BlockKind::Heading => {
            let (size, line, above) = match block.depth {
                0 | 1 => (25., 34., 30.),
                2 => (18., 27., 28.),
                _ => (15.5, 25., 22.),
            };
            gap(above).text_size(px(size)).line_height(px(line)).font_weight(if block.depth < 2 { FontWeight::BOLD } else { FontWeight::SEMIBOLD }).child(text)
        }
        BlockKind::Quote => gap(12.).child(div().pl(px(14.)).border_l_2().border_color(theme.line_strong).text_color(theme.muted).child(text)),
        BlockKind::Code => gap(12.).child(div().px(px(14.)).py(px(10.)).rounded(px(8.)).bg(theme.sunken).font_family(MONO).text_size(px(12.)).line_height(px(19.)).child(text)),
        BlockKind::Item => gap(6.).child(
            div()
                .flex()
                .gap(px(9.))
                .pl(px(2. + block.depth as f32 * 20.))
                .child(div().flex_none().min_w(px(12.)).text_color(theme.muted).child(block.mark.clone().unwrap_or_default()))
                .child(div().flex_1().min_w_0().child(text)),
        ),
        BlockKind::Table => gap(14.).pb(px(4.)).child(table(&id, &block.rows, 1., theme)),
        BlockKind::Rule => gap(22.).pb(px(10.)).child(div().h(px(1.)).bg(theme.line)),
        BlockKind::Image => gap(14.).children(block.picture.as_ref().map(|picture| photo(picture, room, 900.).rounded(px(8.)))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(rows: &[&[&str]]) -> Vec<Vec<SharedString>> {
        rows.iter().map(|row| row.iter().map(|text| text.to_string().into()).collect()).collect()
    }

    #[test]
    fn calls_a_cell_by_its_row_and_column() {
        let rows = rows(&[&["Tool", "Price"], &["A", "$20"], &["", "$3"]]);
        assert_eq!([place_of(&rows, 1, 1), place_of(&rows, 1, 0), place_of(&rows, 0, 1), place_of(&rows, 2, 1), place_of(&rows, 2, 4)], ["A · Price", "Tool", "Price", "Price", "3:5"]);
    }

    #[test]
    fn weaves_the_changed_words_into_one_line() {
        let woven = |old: &str, now: &str| super::woven(old, now).map(|line| line.into_iter().map(|(text, edit)| format!("{edit:?}:{text}")).collect::<Vec<_>>().join("|"));
        assert_eq!(woven("It costs $8 a month", "It costs $16 a month now").unwrap(), "Kept:It costs |Gone:$8 |New:$16 |Kept:a month |New:now");
        assert_eq!(woven("One", "Two"), None);
        assert_eq!(woven("", "Two"), None);
        assert_eq!(woven("a b c d e f g", "a x y z u v w"), None);
    }

    #[test]
    fn sets_numbers_to_the_right_and_fills_the_room() {
        let rows = rows(&[&["Tool", "Price", "Note"], &["A", "$1,200", ""], &["B", "-3.5%", ""]]);
        assert_eq!([0, 1, 2].map(|column| numeric(&rows, column)), [false, true, false]);
        assert!((widths(&rows, 900.).iter().sum::<f32>() - 900.).abs() < 0.1);
        assert_eq!(widths(&rows, 0.)[0], CELL[0]);
    }
}
