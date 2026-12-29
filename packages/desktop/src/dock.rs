//! 아래쪽 칸: 리드가 마지막으로 한 말과 리드에게 할 말. 카드에 자리가 없는 물음도 여기서 답한다.
//! 계획이 생기기 전에는 그 위 가운데에 지금까지 나눈 말을 보인다.

use gpui::{AnyElement, Context, Div, Entity, Focusable as _, SharedString, Stateful, Window, div, prelude::*, px};

use crate::{
    app::{Desk, Hint},
    input::{Input, Submitted},
    panel::bubbles,
    parts::{TALK, UP, button, floating, icon, logo, mark, primary, state},
    scene::{Command, Join, LeadAction, Map, Request, Tone},
    theme::Theme,
};

const WIDTH: f32 = 640.;
/// 칸의 위아래에 두는 자리.
pub const GAP: f32 = 40.;

impl Desk {
    /// 지도 위에 떠 있는 칸. 지난 실행이라 할 것이 없으면 오간 말을 여는 단추만 있다.
    pub fn dock(&self, map: Option<&Map>, request: Option<&Request>, join: Option<&Join>, theme: &Theme, cx: &mut Context<Self>) -> Option<AnyElement> {
        let asks = map.map(|map| self.loose_asks(map.loose_asks(), theme, cx)).unwrap_or_default();
        let messages = map.map_or(0, |map| map.messages.len());
        if request.is_none() && join.is_none() && asks.is_empty() {
            return (messages > 0).then(|| {
                let open = button("messages", theme).child(icon(TALK, 15., 2., theme.muted)).child(format!("Messages {messages}")).on_click(cx.listener(|this, _, _, cx| this.open_talk(cx)));
                div().absolute().left(px(20.)).bottom(px(20.)).occlude().child(open).into_any_element()
            });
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
        let mut parts: Vec<Div> = vec![];
        if let Some(request) = request {
            parts.extend(map.is_some().then(|| self.lead_line(request, theme, cx)));
            parts.extend(self.say_line(request, theme, cx));
        }
        if let Some(join) = join {
            parts.extend(self.join_lines(join, messages, theme, cx));
        }
        let dock = floating(theme).occlude().w_full().max_w(px(WIDTH)).children(asks).children(parts.into_iter().enumerate().map(|(i, part)| rule(part.px(px(12.)).py(px(9.)).pl(px(16.)), i + first)));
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

    /// 리드가 마지막으로 한 말, 또는 사용자가 누를 것.
    fn lead_line(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let begin = request.action == Some(LeadAction::Begin);
        div()
            .flex()
            .items_center()
            .gap(px(9.))
            .min_h(px(32.))
            .text_size(px(13.))
            .child(mark(&request.agent, 16., theme))
            .child(div().flex_1().min_w_0().truncate().text_color(if request.failed { theme.fail } else if begin { theme.ink } else { theme.muted }).child(request.line.clone()))
            .child(self.messages_link("All messages".into(), theme, cx))
            .children(self.lead_action(request, theme, cx))
    }

    fn messages_link(&self, label: SharedString, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        div()
            .id("all-messages")
            .flex_none()
            .text_size(px(12.))
            .text_color(theme.muted)
            .cursor_pointer()
            .hover(|style| style.underline())
            .on_click(cx.listener(|this, _, _, cx| this.open_talk(cx)))
            .child(label)
    }

    /// 앱 밖에서 하던 일을 이어서 시키는 줄. 다른 곳에서 아직 돌고 있으면 가져오겠다고 한 뒤에 쓸 수 있다.
    fn join_lines(&self, join: &Join, messages: usize, theme: &Theme, cx: &mut Context<Self>) -> Vec<Div> {
        let row = || div().flex().items_center().gap(px(10.)).min_h(px(32.)).text_size(px(13.)).text_color(theme.muted);
        let link = (messages > 0).then(|| self.messages_link(format!("Messages {messages}").into(), theme, cx));
        let taking = self.taking.as_ref() == Some(&join.key);
        if let Some(held) = join.held.as_ref().filter(|_| !taking) {
            let key = join.key.clone();
            let take = button("take", theme).child("Take over").on_click(cx.listener(move |this, _, window, cx| {
                this.taking = Some(key.clone());
                if let Some(input) = this.chats.get(&key) {
                    input.focus_handle(cx).focus(window, cx);
                }
                cx.notify();
            }));
            return vec![row().child(mark(&held.mark, 16., theme)).child(div().flex_1().min_w_0().truncate().child(held.line.clone())).children(link).child(take)];
        }
        let ready: Vec<_> = self.works.agents.iter().filter(|agent| agent.ready).collect();
        let (Some(agent), Some(input)) = (self.agent(), self.chats.get(&join.key)) else {
            return vec![row().child(div().flex_1().child("Install Claude Code or Codex to continue this work here.")).children(link)];
        };
        let agents = div().flex().flex_none().gap(px(4.)).children(ready.iter().map(|one| {
            let name = one.name.clone();
            let picture = div().id(SharedString::from(format!("by/{name}"))).flex().items_center().justify_center().size(px(30.)).rounded(px(7.)).border_1().child(logo(&one.logo, 16.));
            // 하나뿐이면 고를 것이 없으니 누가 하는지만 보인다.
            if ready.len() == 1 {
                return picture.border_color(gpui::transparent_black());
            }
            let label = one.label.clone();
            picture
                .cursor_pointer()
                .border_color(if agent == name { theme.ink.into() } else { gpui::transparent_black() })
                .tooltip(move |_, cx| Hint::view(label.clone(), cx))
                .on_click(cx.listener(move |this, _, _, cx| this.pick_agent(name.clone(), cx)))
        }));
        let warning = join.held.as_ref().map(|_| row().child("Stop it there first. This app cannot stop it, and both would change the same files."));
        let line = self.write_line(&join.key, input, None, theme, cx);
        warning.into_iter().chain([div().flex().items_end().gap(px(8.)).child(agents).child(line.flex_1().min_w_0()).children(link.map(|link| div().py(px(6.)).child(link)))]).collect()
    }

    fn lead_action(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (label, command) = match request.action? {
            LeadAction::Begin => ("Start as planned", Command::Begin),
            LeadAction::Resume => ("Continue", Command::Resume),
            // 멈추기는 화면 위쪽에 있다.
            LeadAction::Stop => return None,
        };
        Some(primary("lead", true, theme).child(label).on_click(cx.listener(move |this, _, _, _| this.send(command.clone()))).into_any_element())
    }

    fn say_line(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let input = self.chats.get(&request.key)?;
        let later = request.working.then_some("Sent when this turn ends");
        Some(self.write_line(&request.key, input, later, theme, cx))
    }

    /// 글 쓰는 칸과 보내기 단추. note: 글을 쓰는 동안 그 옆에 보일 말.
    fn write_line(&self, key: &SharedString, input: &Entity<Input>, note: Option<&'static str>, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let empty = input.read(cx).text().trim().is_empty();
        let key = key.clone();
        let send = primary("say", !empty, theme).size(px(30.)).min_w(px(30.)).px(px(0.)).child(icon(UP, 16., 2.2, if empty { theme.faint } else { theme.panel }));
        div()
            .flex()
            .items_end()
            .gap(px(10.))
            .child(div().flex_1().min_w_0().py(px(5.)).child(input.clone()))
            .children(note.filter(|_| !empty).map(|note| div().flex_none().text_size(px(12.)).line_height(px(30.)).text_color(theme.faint).child(note)))
            .child(send.when(!empty, |this| this.on_click(cx.listener(move |this, _, window, cx| this.say(&key, window, cx)))))
    }

    /// 계획이 생기기 전: 지금까지 나눈 말과, 리드가 무엇을 하는지.
    pub fn request_page(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let doing = div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(9.))
            .text_color(theme.muted)
            .when(request.working, |this| this.child(state(Tone::Working, "working", "", 16., theme)))
            .child(mark(&request.agent, 16., theme))
            .child(div().flex_1().min_w_0().truncate().child(request.line.clone()))
            .children(self.lead_action(request, theme, cx));
        div()
            .id("request")
            .size_full()
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .items_center()
            .px(px(32.))
            .pb(px(self.dock_height + GAP))
            .child(div().flex().flex_col().gap(px(14.)).w_full().max_w(px(WIDTH)).pt(px(24.)).text_size(px(14.)).line_height(px(21.)).children(bubbles(request, theme)).child(doing))
    }

    /// 일마다 리드에게 쓰던 말을 따로 둔다.
    pub fn open_chat(&mut self, key: &SharedString, hint: &'static str, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(input) = self.chats.get(key) {
            return input.update(cx, |input, _| input.set_hint(hint));
        }
        let input = cx.new(|cx| Input::new(hint, cx).line());
        cx.observe(&input, |_, _, cx| cx.notify()).detach();
        let name = key.clone();
        cx.subscribe_in(&input, window, move |this, _, _: &Submitted, window, cx| this.say(&name, window, cx)).detach();
        self.chats.insert(key.clone(), input);
    }

    fn say(&mut self, key: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        let Some(input) = self.chats.get(key).cloned() else { return };
        let text = input.read(cx).text().trim().to_string();
        if text.is_empty() {
            return;
        }
        let command = match self.joining(key) {
            Some(join) => {
                let Some(agent) = self.agent() else { return };
                Command::Join { agent, text, taken: join.held.is_some() }
            }
            None => Command::Say { text },
        };
        self.taking = None;
        self.send(command);
        input.update(cx, |input, cx| {
            input.set_text("", window, cx);
            input.focus_handle(cx).focus(window, cx);
        });
    }
}
