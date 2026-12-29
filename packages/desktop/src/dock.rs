//! 아래쪽 칸: 리드가 마지막으로 한 말과 리드에게 할 말. 카드에 자리가 없는 물음도 여기서 답한다.

use gpui::{AnyElement, ClickEvent, Context, Div, Focusable as _, SharedString, Window, div, prelude::*, px};

use crate::{
    app::{Desk, Hint},
    input::{Input, Submitted},
    parts::{CLOSE, UP, floating, icon, mark, plain, primary},
    scene::{Command, Detail, LeadAction, Map, Request},
    tabs::Tab,
    theme::Theme,
};

pub const WIDTH: f32 = 640.;
const HINT: &str = "Ask for a change, or add something";
/// 칸의 위아래에 두는 자리.
pub const GAP: f32 = 40.;

impl Desk {
    /// 지도와 대화 위에 떠 있는 칸. 앱에서 맡긴 일이 아니고 답할 것도 없으면 없다. map: 대화에서는 말이 다 보이므로 할 말만 적는다.
    pub fn dock(&self, map: Option<&Map>, request: Option<&Request>, theme: &Theme, cx: &mut Context<Self>) -> Option<AnyElement> {
        let asks = map.map(|map| self.loose_asks(map.loose_asks(), theme, cx)).unwrap_or_default();
        if request.is_none() && asks.is_empty() {
            return None;
        }
        let rule = |part: Div, i: usize| part.when(i > 0, |this| this.border_t_1().border_color(theme.line));
        let asks = (!asks.is_empty()).then(|| {
            div()
                .id("asks")
                .max_h(px(380.))
                .overflow_y_scroll()
                .children(asks.into_iter().enumerate().map(|(i, ask)| rule(ask.px(px(16.)).py(px(12.)), i)))
        });
        let first = usize::from(asks.is_some());
        let parts = request.into_iter().flat_map(|request| [map.is_some().then(|| self.lead_line(request, theme, cx)), self.say_line(request, map.and_then(|map| map.detail.as_ref()), theme, cx)]).flatten();
        let dock = floating(theme).occlude().w_full().max_w(px(WIDTH)).children(asks).children(parts.enumerate().map(|(i, part)| rule(part.px(px(12.)).py(px(9.)).pl(px(16.)), i + first)));
        let (desk, known) = (cx.weak_entity(), self.dock_height);
        let place = div().absolute().left(px(20.)).right(px(20.)).bottom(px(20.)).flex().justify_center().on_children_prepainted(move |bounds, _, cx| {
            let Some(height) = bounds.first().map(|bounds| f32::from(bounds.size.height)).filter(|height| (height - known).abs() > 0.5) else { return };
            let desk = desk.clone();
            // 그리는 도중에는 다시 그려 달라고 할 수 없다.
            cx.defer(move |cx| {
                desk.update(cx, |this, cx| {
                    this.dock_height = height;
                    cx.notify();
                })
                .ok();
            });
        });
        Some(place.child(dock).into_any_element())
    }

    /// 코드를 볼 때는 떠 있지 않고 코드 아래에 한 줄로 붙는다. 물음은 지도로 돌아가 답한다.
    pub fn bar(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
        div()
            .flex()
            .flex_none()
            .items_end()
            .gap(px(10.))
            .py(px(11.))
            .pl(px(16.))
            .pr(px(12.))
            .border_t_1()
            .border_color(theme.line)
            .bg(theme.panel)
            .child(div().flex().items_center().h(px(30.)).child(mark(&request.agent, 16., theme)))
            .children(self.say_line(request, None, theme, cx).map(|line| line.flex_1().min_w_0()))
            .children(self.lead_action(request, theme, cx))
            .into_any_element()
    }

    /// 리드가 마지막으로 한 말, 또는 사용자가 누를 것.
    fn lead_line(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let begin = request.action == Some(LeadAction::Begin);
        let color = if request.failed { theme.fail } else if begin { theme.ink } else { theme.muted };
        div()
            .flex()
            .items_center()
            .gap(px(9.))
            .min_h(px(32.))
            .text_size(px(13.))
            .child(mark(&request.agent, 16., theme))
            .child(
                div()
                    .id("said")
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .text_color(color)
                    .cursor_pointer()
                    .tooltip(|_, cx| Hint::view("Read the whole chat", cx))
                    .on_click(cx.listener(|this, _, _, cx| this.show_tab(Tab::Chat, cx)))
                    .child(request.line.clone()),
            )
            .children(self.lead_action(request, theme, cx))
    }

    pub fn lead_action(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (label, command) = match request.action? {
            LeadAction::Read => {
                let draft = request.draft.clone()?;
                return Some(primary("lead", true, theme).child("Read the skill").on_click(cx.listener(move |this, _, window, cx| this.read_draft(&draft, window, cx))).into_any_element());
            }
            LeadAction::Begin => ("Start as planned", Command::Begin),
            LeadAction::Resume => ("Continue", Command::Resume),
            // 멈추기는 화면 위쪽에 있다.
            LeadAction::Stop => return None,
        };
        Some(primary("lead", true, theme).child(label).on_click(cx.listener(move |this, _, _, _| this.send(command.clone()))).into_any_element())
    }

    /// about: 고른 태스크. 떼지 않으면 그 태스크에 대한 말로 보낸다.
    fn say_line(&self, request: &Request, about: Option<&Detail>, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let input = self.chats.get(&request.key)?;
        let about = about.filter(|_| !self.sight.apart);
        let notes = self.note_count(&request.key, theme, cx);
        let hint = match request.action {
            // 앞에 둘이 붙으면 자리가 좁다.
            _ if notes.is_some() && about.is_some() => "Add more",
            _ if notes.is_some() => "Add anything else, or just send",
            _ if about.is_some() => "Tell the lead about this task",
            _ if self.tab == Tab::Code => "Say what to change, or click a line number",
            Some(LeadAction::Begin) => "Say what to change in the plan",
            _ => HINT,
        };
        input.update(cx, |input, _| input.set_hint(hint));
        let tag = about.map(|detail| {
            let apart = cx.listener(|this, _: &ClickEvent, _, cx| {
                this.sight.apart = true;
                cx.notify();
            });
            div()
                .flex()
                .flex_none()
                .items_center()
                .gap(px(4.))
                .h(px(26.))
                .mb(px(2.))
                .max_w(px(200.))
                .pl(px(9.))
                .pr(px(3.))
                .rounded(px(7.))
                .bg(theme.sunken)
                .text_size(px(12.))
                .child(div().min_w_0().truncate().child(detail.row.title.clone()))
                .child(plain("apart", CLOSE, theme).size(px(20.)).tooltip(|_, cx| Hint::view("Talk about the whole work instead", cx)).on_click(apart))
        });
        let empty = notes.is_none() && input.read(cx).text().trim().is_empty();
        let key = request.key.clone();
        let send = primary("say", !empty, theme).size(px(30.)).min_w(px(30.)).px(px(0.)).child(icon(UP, 16., 2.2, if empty { theme.faint } else { theme.panel }));
        Some(
            div()
                .flex()
                .items_end()
                .gap(px(10.))
                .children(tag)
                .children(notes)
                .child(div().flex_1().min_w_0().py(px(5.)).child(input.clone()))
                .when(!empty && request.working, |this| this.child(div().flex_none().text_size(px(12.)).line_height(px(30.)).text_color(theme.faint).child("Sent when this turn ends")))
                .child(send.when(!empty, |this| this.on_click(cx.listener(move |this, _, window, cx| this.say(&key, window, cx))))),
        )
    }

    /// 일마다 리드에게 쓰던 말을 따로 둔다.
    pub fn open_chat(&mut self, request: &Request, window: &mut Window, cx: &mut Context<Self>) {
        if self.chats.contains_key(&request.key) {
            return;
        }
        let input = cx.new(|cx| Input::new(HINT, cx).line());
        cx.observe(&input, |_, _, cx| cx.notify()).detach();
        let name = request.key.clone();
        cx.subscribe_in(&input, window, move |this, _, _: &Submitted, window, cx| this.say(&name, window, cx)).detach();
        self.chats.insert(request.key.clone(), input);
    }

    fn say(&mut self, key: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        let Some(input) = self.chats.get(key).cloned() else { return };
        let text = input.read(cx).text().trim().to_string();
        let notes = self.remarks(key, cx);
        if !text.is_empty() || !notes.is_empty() {
            let id = self.selected().filter(|_| self.tab == Tab::Map && !self.sight.apart).cloned();
            self.send(Command::Say { text, notes, id });
            self.drop_notes(key);
            input.update(cx, |input, cx| {
                input.set_text("", window, cx);
                input.focus_handle(cx).focus(window, cx);
            });
        }
    }
}
