//! 보고 있는 일이 컨텍스트에서 바꾼 파일. 끝난 일의 보고 아래에 보인다.

use gpui::{Context, Div, FontWeight, SharedString, div, prelude::*, px};

use super::wire::{Command, Handed, HandedState};
use crate::{
    app::Desk,
    lib::{
        parts::{MINUS, PENCIL, PLUS, REDO, UNDO, Hint, icon, plain},
        theme::Theme,
        wire::{How, Tone},
    },
};

impl Desk {
    pub fn handed(&mut self, handed: Vec<Handed>, cx: &mut Context<Self>) {
        self.context.handed = handed;
        cx.notify();
    }

    /// 이 일이 컨텍스트에서 바꾼 파일. 하나씩 되돌릴 수 있고, 되돌린 것은 다시 넣을 수 있다.
    pub fn handed_files(&self, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        if self.context.handed.is_empty() {
            return None;
        }
        let hover = theme.sunken;
        let row = |file: &Handed| {
            let gone = file.state == HandedState::Back;
            let sign = match file.how {
                How::Added => icon(PLUS, 15., 2.2, theme.tone(Tone::Done)),
                How::Deleted => icon(MINUS, 15., 2.2, theme.fail),
                _ => icon(PENCIL, 15., 2., theme.work),
            };
            let swap = (file.state != HandedState::Moved).then(|| {
                let path = file.path.clone();
                plain(SharedString::from(format!("swap/{path}")), if gone { REDO } else { UNDO }, theme)
                    .tooltip(move |_, cx| Hint::view(if gone { say!("Put this change back") } else { say!("Undo this change") }, cx))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.send(Command::Swap { path: path.clone() });
                    }))
            });
            let path = file.path.clone();
            // 지웠거나 되돌려 없어진 파일은 열 것이 없다.
            let there = if gone { file.how != How::Added } else { file.how != How::Deleted };
            div()
                .id(SharedString::from(format!("handed/{}", file.path)))
                .flex()
                .flex_none()
                .items_center()
                .gap(px(10.))
                .h(px(34.))
                .pl(px(8.))
                .pr(px(2.))
                .rounded(px(8.))
                .text_size(px(13.))
                .child(sign.when(gone, |this| this.opacity(0.45)))
                .child(div().flex_none().max_w(px(260.)).truncate().font_weight(FontWeight::SEMIBOLD).when(gone, |this| this.text_color(theme.faint).line_through()).child(file.name.clone()))
                .child(div().flex_1().min_w_0().truncate().text_color(if gone { theme.faint } else { theme.muted }).child(file.text.clone()))
                .children(swap)
                .when(there, |this| {
                    this.cursor_pointer().hover(move |style| style.bg(hover)).on_click(cx.listener(move |this, _, window, cx| {
                        if let Some(project) = this.belongs_to() {
                            this.open_binder(project, Some(path.clone()), window, cx);
                        }
                    }))
                })
        };
        let files = div()
            .flex()
            .flex_col()
            .pb(px(4.))
            .child(div().flex().items_center().h(px(30.)).text_size(px(12.5)).text_color(theme.muted).child(say!("Changed in the context")))
            .child(div().id("handed").flex().flex_col().ml(px(-8.)).max_h(px(174.)).overflow_y_scroll().children(self.context.handed.iter().map(row)));
        Some(files)
    }
}
