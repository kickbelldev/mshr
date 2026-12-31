//! 글과 표와 그림을 읽는 판. 결과, 컨텍스트, 스킬의 화면이 저마다 읽던 자리(Seen)를 쥐고 이 판에 그린다.

use std::{ops::Range, sync::Arc};

use gpui::{App, ClickEvent, Context, Div, FontWeight, MouseButton, ScrollHandle, SharedString, UniformListScrollHandle, Window, div, prelude::*, px, uniform_list};

use crate::{
    app::Desk,
    lib::{
        files::sign_of,
        parts::{Hint, button, cells, icon, photo, runs, table},
        pick,
        theme::{MONO, Theme},
        wire::{Block, BlockKind, Kind, Page, Shot},
    },
};

/// 글 한 줄이 읽기 좋은 폭
pub const PROSE: f32 = 720.;
const ROW: f32 = 38.;
/// 표의 칸 폭. 이보다 긴 글은 자르고, 올려놓으면 다 보인다.
const CELL: [f32; 2] = [72., 340.];

/// 한 자리에서 읽고 있는 파일과, 거기서 고른 곳.
#[derive(Default)]
pub struct Seen {
    pub path: Option<SharedString>,
    /// bridge가 읽어 준 것. path를 바꾸면 새로 올 때까지 비어 있다.
    pub page: Option<Arc<Page>>,
    /// 고른 글
    quote: Option<String>,
    /// 고른 칸의 줄과 자리. 0번째 줄은 제목이다.
    cell: Option<(usize, usize)>,
    scroll: ScrollHandle,
    grid: UniformListScrollHandle,
}

impl Seen {
    pub fn turn_to(&mut self, path: Option<SharedString>) {
        *self = Self { path, ..Self::default() };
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
    pub fn spot(&self) -> Option<(SharedString, Option<String>, String)> {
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
            Some(bench) if self.on_bench() => bench.seen(),
            _ if self.on_binder() => self.context.seen(),
            _ => self.results.seen(),
        }
    }

    fn on_page_mut(&mut self) -> &mut Seen {
        if self.on_bench() { self.bench_mut().seen_mut() } else if self.on_binder() { self.context.seen_mut() } else { self.results.seen_mut() }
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
    pub fn readable(&self, column: Div, cx: &mut Context<Self>) -> Div {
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
                        .child(match page.links.binary_search_by_key(&(row, column), |link| (link.row, link.column)) {
                            // 주소를 누르면 열고, 칸의 나머지를 누르면 고른다.
                            Ok(at) => {
                                let to = page.links[at].to.clone();
                                let open = move |_: &ClickEvent, _: &mut Window, cx: &mut App| {
                                    cx.stop_propagation();
                                    cx.open_url(&to);
                                };
                                div().id("link").min_w_0().truncate().underline().text_decoration_color(colors.muted).cursor_pointer().child(brief).on_click(open).into_any_element()
                            }
                            Err(_) => div().min_w_0().truncate().child(brief).into_any_element(),
                        })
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

    /// 그림 하나를 크게. room: 그림이 놓일 폭과 높이.
    pub fn shot(&self, shot: &Shot, room: [f32; 2], theme: &Theme) -> Div {
        self.pictures(div().flex().justify_center().p(px(28.)).child(framed(shot, [room[0] - 60., room[1].max(200.)], theme)))
    }

    /// 그림이 놓이는, 스크롤되는 자리.
    pub fn pictures(&self, pictures: Div) -> Div {
        div().flex_1().min_h_0().child(div().id("shots").size_full().overflow_y_scroll().track_scroll(&self.on_page().scroll).child(pictures))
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
            .children(open.map(|open| button("open-file", theme).mt(px(10.)).child(say!("Open in another app")).on_click(cx.listener(move |this, _, _, _| open(this)))))
    }
}

/// 보일 것이 없을 때 하는 말.
pub fn blank(text: SharedString, theme: &Theme) -> Div {
    div().flex_1().flex().items_center().justify_center().p(px(40.)).text_size(px(13.)).text_color(theme.muted).child(text)
}

/// 테두리를 두른 그림.
pub fn framed(shot: &Shot, room: [f32; 2], theme: &Theme) -> gpui::Img {
    photo(&shot.picture, room[0], room[1]).rounded(px(8.)).border_1().border_color(theme.line)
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
    fn sets_numbers_to_the_right_and_fills_the_room() {
        let rows = rows(&[&["Tool", "Price", "Note"], &["A", "$1,200", ""], &["B", "-3.5%", ""]]);
        assert_eq!([0, 1, 2].map(|column| numeric(&rows, column)), [false, true, false]);
        assert!((widths(&rows, 900.).iter().sum::<f32>() - 900.).abs() < 0.1);
        assert_eq!(widths(&rows, 0.)[0], CELL[0]);
    }
}
