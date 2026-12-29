//! 아래쪽 칸: 리드가 마지막으로 한 말과 리드에게 할 말. 카드에 자리가 없는 물음도 여기서 답한다.

use gpui::{AnyElement, ClickEvent, Context, Div, Entity, Focusable as _, SharedString, Stateful, Window, div, prelude::*, px};

use crate::{
    app::{Desk, Hint},
    attach::accept_pastes,
    input::{Input, Submitted},
    code::counts,
    parts::{CHECK, CHEVRON, CLOSE, CODE, FOLD_UP, UP, blocks, button, floating, icon, logo, mark, plain, primary, state},
    pick,
    scene::{Command, Detail, Join, LeadAction, Map, Report, Request, Tone},
    tabs::Tab,
    theme::Theme,
};

pub const WIDTH: f32 = 640.;
const HINT: &str = word!("Ask for a change, or add something");
/// 칸의 위아래에 두는 자리.
pub const GAP: f32 = 40.;

impl Desk {
    /// 지도와 대화 위에 떠 있는 칸. 여기서 할 말도 답할 것도 없으면 없다. map: 대화에서는 말이 다 보이므로 할 말만 적는다.
    pub fn dock(&self, map: Option<&Map>, request: Option<&Request>, join: Option<&Join>, theme: &Theme, cx: &mut Context<Self>) -> Option<AnyElement> {
        let asks = map.map(|map| self.loose_asks(map.loose_asks(), theme, cx)).unwrap_or_default();
        if request.is_none() && join.is_none() && asks.is_empty() {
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
        let mut parts: Vec<Div> = vec![];
        if let Some(request) = request {
            parts.extend(map.is_some().then(|| match request.report.as_ref().filter(|_| !self.brief) {
                Some(report) => self.report(request, report, theme, cx),
                None => self.lead_line(request, theme, cx),
            }));
            parts.extend(self.say_line(request, map.and_then(|map| map.detail.as_ref()), theme, cx));
        }
        if let Some(join) = join {
            parts.extend(self.join_lines(join, theme, cx));
        }
        let key = request.map(|request| request.key.clone()).or_else(|| join.map(|join| join.key.clone()));
        let dock = floating(theme).occlude().w_full().max_w(px(WIDTH)).children(asks).children(parts.into_iter().enumerate().map(|(i, part)| rule(part.px(px(12.)).py(px(9.)).pl(px(16.)), i + first)));
        let dock = match &key {
            Some(key) => self.catch(dock, key, theme, cx),
            None => dock,
        };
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
        self.catch(div(), &request.key, theme, cx)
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
        let color = if request.failed || !request.broken.is_empty() { theme.fail } else if begin { theme.ink } else { theme.muted };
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
                    .tooltip(|_, cx| Hint::view(say!("Read the whole chat"), cx))
                    .on_click(cx.listener(|this, _, _, cx| this.show_tab(Tab::Chat, cx)))
                    .child(request.line.clone()),
            )
            .children(self.lead_action(request, theme, cx))
            .children(request.report.is_some().then(|| self.fold_report(theme, cx)))
    }

    /// 끝난 일의 보고와, 바뀐 코드와 통과한 명령으로 가는 길. 지도가 가리면 한 줄로 접는다.
    fn report(&self, request: &Request, report: &Report, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let chip = |id: SharedString| button(id, theme).h(px(30.)).max_w(px(220.)).px(px(10.)).text_size(px(12.5));
        let changed = self.changes.as_ref().map(|changes| {
            let n = changes.files.len();
            chip("changed".into())
                .child(icon(CODE, 14., 2., theme.ink))
                .child(if n == 1 { say!("{n} file", n = n) } else { say!("{n} files", n = n) })
                .child(counts(changes.added, changes.removed, theme))
                .on_click(cx.listener(|this, _, _, cx| this.show_tab(Tab::Code, cx)))
        });
        let checks = report.checks.iter().map(|check| {
            let id = check.id.clone();
            chip(format!("check/{id}").into())
                .child(state(Tone::Done, "done", CHECK, 14., theme))
                .child(div().min_w_0().truncate().child(check.title.clone()))
                .on_click(cx.listener(move |this, _, _, cx| this.go_to(&id, cx)))
        });
        let chips: Vec<_> = changed.into_iter().chain(checks).collect();
        let text = div().id("report").max_h(px(190.)).overflow_y_scroll().track_scroll(&self.report_scroll).text_size(px(13.5)).line_height(px(21.)).child(blocks("report", &report.text, theme));
        let text = pick::area("report", self.report_scroll.clone(), &self.focus, text);
        div()
            .flex()
            .items_start()
            .gap(px(9.))
            .py(px(4.))
            .child(div().flex_none().pt(px(3.)).child(mark(&request.agent, 16., theme)))
            .child(div().flex().flex_col().flex_1().min_w_0().gap(px(12.)).child(text).when(!chips.is_empty(), |this| this.child(div().flex().flex_wrap().gap(px(8.)).children(chips))))
            .child(self.fold_report(theme, cx))
    }

    /// 보고를 한 줄로 접거나 다시 펼친다.
    fn fold_report(&self, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let brief = self.brief;
        plain("fold-report", if brief { FOLD_UP } else { CHEVRON }, theme)
            .tooltip(move |_, cx| Hint::view(if brief { say!("Show the whole report") } else { say!("Fold the report") }, cx))
            .on_click(cx.listener(|this, _, _, cx| {
                this.brief = !this.brief;
                this.unpick(cx);
                cx.notify();
            }))
    }

    /// 앱 밖에서 하던 일을 이어서 시키는 줄. 다른 곳에서 아직 돌고 있으면 가져오겠다고 한 뒤에 쓸 수 있다.
    fn join_lines(&self, join: &Join, theme: &Theme, cx: &mut Context<Self>) -> Vec<Div> {
        let row = || div().flex().items_center().gap(px(10.)).min_h(px(32.)).text_size(px(13.)).text_color(theme.muted);
        let taking = self.taking.as_ref() == Some(&join.key);
        if let Some(held) = join.held.as_ref().filter(|_| !taking) {
            let key = join.key.clone();
            let take = button("take", theme).child(say!("Take over")).on_click(cx.listener(move |this, _, window, cx| {
                this.taking = Some(key.clone());
                if let Some(input) = this.chats.get(&key) {
                    input.focus_handle(cx).focus(window, cx);
                }
                cx.notify();
            }));
            return vec![row().child(mark(&held.mark, 16., theme)).child(div().flex_1().min_w_0().truncate().child(held.line.clone())).child(take)];
        }
        let ready: Vec<_> = self.works.agents.iter().filter(|agent| agent.ready).collect();
        let (Some(agent), Some(input)) = (self.agent(), self.chats.get(&join.key)) else {
            return vec![row().child(div().flex_1().child(say!("Install Claude Code or Codex to continue this work here.")))];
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
        let warning = join.held.as_ref().map(|_| row().child(say!("Stop it there first. This app cannot stop it, and both would change the same files.")));
        input.update(cx, |input, _| input.set_hint(word!("Continue this work here")));
        let line = self.write_line(&join.key, input, None, None, None, theme, cx);
        warning.into_iter().chain([div().flex().items_end().gap(px(8.)).child(agents).child(line.flex_1().min_w_0())]).collect()
    }

    pub fn lead_action(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (label, command) = match request.action? {
            LeadAction::Read => {
                let draft = request.draft.clone()?;
                return Some(primary("lead", true, theme).child(say!("Read the skill")).on_click(cx.listener(move |this, _, window, cx| this.read_draft(&draft, window, cx))).into_any_element());
            }
            LeadAction::Begin => (say!("Start as planned"), Command::Begin),
            LeadAction::Resume => (say!("Continue"), Command::Resume),
            LeadAction::Mend => {
                let again = button("again-all", theme).child(say!("Run again")).on_click(self.ask_lead(&request.broken, false, cx));
                let fix = primary("lead", true, theme).child(say!("Ask the lead to fix it")).on_click(self.ask_lead(&request.broken, true, cx));
                return Some(div().flex().flex_none().gap(px(8.)).child(again).child(fix).into_any_element());
            }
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
            _ if notes.is_some() && about.is_some() => word!("Add more"),
            _ if notes.is_some() => word!("Add anything else, or just send"),
            _ if about.is_some() => word!("Tell the lead about this task"),
            _ if self.tab == Tab::Code => word!("Say what to change, or click a line number"),
            Some(LeadAction::Begin) => word!("Say what to change in the plan"),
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
                .child(plain("apart", CLOSE, theme).size(px(20.)).tooltip(|_, cx| Hint::view(say!("Talk about the whole work instead"), cx)).on_click(apart))
        });
        let later = request.working.then_some(say!("Sent when this turn ends"));
        Some(self.write_line(&request.key, input, tag, notes, later, theme, cx))
    }

    /// 글 쓰는 칸과 보내기 단추. tag: 무엇에 대한 말인가. notes: 함께 보낼, 코드에 단 말. later: 글을 쓰는 동안 그 옆에 보일 말.
    #[allow(clippy::too_many_arguments)]
    fn write_line(&self, key: &SharedString, input: &Entity<Input>, tag: Option<Div>, notes: Option<Div>, later: Option<&'static str>, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let (files, clip) = (self.attached(key, theme, cx), self.clip(key, theme, cx));
        let empty = notes.is_none() && self.unsent_files(key).is_empty() && input.read(cx).text().trim().is_empty();
        let key = key.clone();
        let send = primary("say", !empty, theme).size(px(30.)).min_w(px(30.)).px(px(0.)).child(icon(UP, 16., 2.2, if empty { theme.faint } else { theme.panel }));
        let line = div()
            .flex()
            .items_end()
            .gap(px(10.))
            .children(tag)
            .children(notes)
            .child(div().flex_1().min_w_0().py(px(5.)).child(input.clone()))
            .children(later.filter(|_| !empty).map(|later| div().flex_none().text_size(px(12.)).line_height(px(30.)).text_color(theme.faint).child(later)))
            .child(div().flex().flex_none().items_center().gap(px(4.)).child(clip).child(send.when(!empty, |this| this.on_click(cx.listener(move |this, _, window, cx| this.say(&key, window, cx))))));
        div().flex().flex_col().gap(px(8.)).children(files.map(|files| files.pt(px(8.)))).child(line)
    }

    /// 일마다 리드에게 쓰던 말을 따로 둔다.
    pub fn open_chat(&mut self, key: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        if self.chats.contains_key(key) {
            return;
        }
        let input = cx.new(|cx| Input::new(HINT, cx).line().files());
        cx.observe(&input, |_, _, cx| cx.notify()).detach();
        if let Some(unsent) = self.kept.drafts.get(key) {
            input.update(cx, |input, cx| input.set_text(&unsent.text, window, cx));
        }
        accept_pastes(key.clone(), &input, cx);
        let name = key.clone();
        cx.subscribe_in(&input, window, move |this, _, _: &Submitted, window, cx| this.say(&name, window, cx)).detach();
        self.chats.insert(key.clone(), input);
    }

    fn say(&mut self, key: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        let Some(input) = self.chats.get(key).cloned() else { return };
        let text = input.read(cx).text().trim().to_string();
        let notes = self.remarks(key, cx);
        if text.is_empty() && notes.is_empty() && self.unsent_files(key).is_empty() || self.lost_files(key, cx) {
            return;
        }
        let command = match self.joining(key) {
            Some(join) => {
                let Some(agent) = self.agent() else { return };
                Command::Join { agent, text, files: self.unsent_files(key).to_vec(), taken: join.held.is_some() }
            }
            None => {
                let id = self.selected().filter(|_| self.tab == Tab::Map && !self.sight.apart).cloned();
                Command::Say { text, files: self.unsent_files(key).to_vec(), notes, id }
            }
        };
        self.taking = None;
        self.drop_notes(key);
        self.take_files(key);
        self.send(command);
        input.update(cx, |input, cx| {
            input.set_text("", window, cx);
            input.focus_handle(cx).focus(window, cx);
        });
    }
}
