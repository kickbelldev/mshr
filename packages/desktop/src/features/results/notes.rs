//! 바뀐 코드의 줄에 다는 말. 줄 아래에 칸을 열어 쓰고, 모아 두었다가 리드에게 할 말과 함께 보낸다.

use gpui::{Context, Div, Entity, Focusable as _, SharedString, Window, div, prelude::*, px};

use crate::{
    app::Desk,
    features::results::wire::{Remark, Sheet},
    lib::{
        input::{Input, Submitted},
        parts::{CLOSE, TALK, Hint, icon, plain},
        theme::Theme,
    },
};

/// 처음 그려 재기 전의 높이
const TALL: f32 = 42.;
/// 칸의 위아래에 두는 자리
pub const ROOM: f32 = 6.;

pub struct Note {
    /// 어느 일의 코드에 달았나. 다른 일을 보다 돌아와도 남는다.
    pub work: SharedString,
    pub path: SharedString,
    /// 전(0)과 후(1) 가운데 어느 쪽의 몇 번째 줄인가
    pub side: usize,
    pub line: usize,
    quote: String,
    pub input: Entity<Input>,
    /// 칸의 높이
    pub tall: f32,
}

/// 한 줄의 글.
pub fn text_of(sheet: &Sheet, side: usize, line: usize) -> Option<String> {
    let lines = if side == 0 { &sheet.old } else { &sheet.now };
    Some(lines.get(line)?.iter().map(|piece| piece.text.as_ref()).collect())
}

/// 보는 동안 코드가 바뀌어 줄이 옮겨 갔으면 같은 글이 있는 가장 가까운 줄. 없으면 그 자리.
fn follow(sheet: &Sheet, side: usize, line: usize, quote: &str) -> usize {
    let count = if side == 0 { sheet.old.len() } else { sheet.now.len() };
    let same = (0..count).filter(|at| text_of(sheet, side, *at).is_some_and(|text| text == quote)).min_by_key(|at| at.abs_diff(line));
    same.unwrap_or(line.min(count.saturating_sub(1)))
}

impl Note {
    pub fn follow(&mut self, sheet: &Sheet) {
        self.line = follow(sheet, self.side, self.line, &self.quote);
    }

    fn written(&self, cx: &gpui::App) -> bool {
        !self.input.read(cx).text().trim().is_empty()
    }
}

impl Desk {
    /// 이 줄에 말을 단다. 이미 달았으면 그 칸으로 간다.
    pub fn add_note(&mut self, path: &SharedString, side: usize, line: usize, window: &mut Window, cx: &mut Context<Self>) {
        let work = self.results.look.work.clone();
        // 쓰지 않고 떠난 칸은 닫는다.
        self.results.look.notes.retain(|note| note.written(cx));
        let at = |note: &&Note| (&note.work, &note.path, note.side, note.line) == (&work, path, side, line);
        if let Some(note) = self.results.look.notes.iter().find(at) {
            note.input.focus_handle(cx).focus(window, cx);
            return cx.notify();
        }
        let Some(quote) = self.results.look.sheet(path).and_then(|sheet| text_of(sheet, side, line)) else { return };
        let input = cx.new(|cx| Input::new(word!("What should change here?"), cx).line());
        cx.observe(&input, |_, _, cx| cx.notify()).detach();
        // Enter는 아래쪽 칸으로 넘긴다. 거기서 한 번 더 누르면 모두 보낸다.
        let key = work.clone();
        cx.subscribe_in(&input, window, move |this, _, _: &Submitted, window, cx| {
            this.focus_chat(&key, window, cx);
        })
        .detach();
        input.focus_handle(cx).focus(window, cx);
        self.results.look.notes.push(Note { work, path: path.clone(), side, line, quote, input, tall: TALL });
        cx.notify();
    }

    /// 쓰던 칸에서 나온다. 쓴 것이 없으면 칸도 닫는다.
    pub fn leave_note(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(at) = self.results.look.notes.iter().position(|note| note.input.focus_handle(cx).is_focused(window)) else { return false };
        if !self.results.look.notes[at].written(cx) {
            self.results.look.notes.remove(at);
        }
        self.focus.focus(window, cx);
        cx.notify();
        true
    }

    /// 보낼 말. 쓰지 않은 칸은 뺀다.
    pub fn remarks(&self, work: &SharedString, cx: &gpui::App) -> Vec<Remark> {
        let of = |note: &&Note| note.work == *work && note.written(cx);
        let remark = |note: &Note| Remark { path: note.path.clone(), old: note.side == 0, line: Some(note.line + 1), cell: None, quote: note.quote.trim().to_string(), text: note.input.read(cx).text().trim().to_string() };
        self.results.look.notes.iter().filter(of).map(remark).collect()
    }

    pub fn drop_notes(&mut self, work: &SharedString) {
        self.results.look.notes.retain(|note| note.work != *work);
    }

    /// 말하는 칸 앞에 붙는, 달아 둔 말의 수.
    pub fn note_count(&self, work: &SharedString, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let count = self.remarks(work, cx).len();
        let work = work.clone();
        (count > 0).then(|| {
            div()
                .flex()
                .flex_none()
                .items_center()
                .gap(px(5.))
                .h(px(26.))
                .mb(px(2.))
                .pl(px(8.))
                .pr(px(3.))
                .rounded(px(7.))
                .bg(theme.sunken)
                .text_size(px(12.))
                .child(icon(TALK, 13., 2., theme.muted))
                .child(if count == 1 { say!("{n} note", n = count) } else { say!("{n} notes", n = count) })
                .child(plain("drop-notes", CLOSE, theme).size(px(20.)).tooltip(|_, cx| Hint::view(say!("Remove the notes"), cx)).on_click(cx.listener(move |this, _, _, cx| {
                    this.drop_notes(&work);
                    cx.notify();
                })))
        })
    }

    /// 줄 아래에 여는 칸.
    pub fn note_box(&self, note: &Note, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let id = note.input.entity_id();
        let (desk, known) = (cx.weak_entity(), note.tall);
        let body = div()
            .flex()
            .items_start()
            .gap(px(6.))
            .pl(px(12.))
            .pr(px(6.))
            .py(px(5.))
            .rounded(px(8.))
            .border_1()
            .border_color(theme.line_strong)
            .bg(theme.panel)
            .text_size(px(13.))
            .child(div().flex_1().min_w_0().py(px(5.)).child(note.input.clone()))
            .child(plain(SharedString::from(format!("note/{id}")), CLOSE, theme).tooltip(|_, cx| Hint::view(say!("Remove this note"), cx)).on_click(cx.listener(move |this, _, window, cx| {
                this.results.look.notes.retain(|note| note.input.entity_id() != id);
                this.focus.focus(window, cx);
                cx.notify();
            })));
        div().occlude().child(body).on_children_prepainted(move |bounds, _, cx| {
            let Some(tall) = bounds.first().map(|bounds| f32::from(bounds.size.height)).filter(|tall| (tall - known).abs() > 0.5) else { return };
            let desk = desk.clone();
            // 그리는 도중에는 다시 그려 달라고 할 수 없다.
            cx.defer(move |cx| {
                desk.update(cx, |this, cx| {
                    if let Some(note) = this.results.look.notes.iter_mut().find(|note| note.input.entity_id() == id) {
                        note.tall = tall;
                        cx.notify();
                    }
                })
                .ok();
            });
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::results::wire::Piece;

    #[test]
    fn follows_the_line_it_was_written_on() {
        let sheet = |lines: &[&str]| Sheet {
            path: "a.ts".into(),
            old: vec![],
            now: lines.iter().map(|line| vec![Piece { text: line.to_string().into(), look: None, mark: false }]).collect(),
            parts: vec![],
            note: None,
        };
        assert_eq!(follow(&sheet(&["a", "}", "b", "}"]), 1, 3, "}"), 3);
        assert_eq!(follow(&sheet(&["new", "a", "}", "b", "}"]), 1, 0, "a"), 1);
        // 그 줄이 없어졌으면 그 자리에, 글이 짧아졌으면 마지막 줄에.
        assert_eq!(follow(&sheet(&["a", "c", "d"]), 1, 1, "b"), 1);
        assert_eq!(follow(&sheet(&["a"]), 1, 5, "b"), 0);
    }
}
