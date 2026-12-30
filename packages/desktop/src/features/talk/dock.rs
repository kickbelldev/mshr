//! 아래쪽 칸: 리드가 마지막으로 한 말과 리드에게 할 말. 카드에 자리가 없는 물음도 여기서 답한다.

use gpui::{AnyElement, ClickEvent, Context, Div, Entity, Focusable as _, FontWeight, SharedString, Stateful, Window, div, prelude::*, px};

use crate::{
    app::Desk,
    features::{
        context::{self, wire::{Handed, HandedState}},
        map::wire::Map,
        results::code::title_of,
        talk::{attach::accept_pastes, wire::{Command, Join, LeadAction, Report, Request}},
        task::wire::Detail,
    },
    lib::{
        files::{counts, sign_of},
        input::{Input, Submitted},
        parts::{blocks, button, floating, icon, logo, mark, plain, primary, state, CHECK, CHEVRON, CLOSE, FOLD_UP, Hint, MINUS, MORE, PENCIL, PLUS, REDO, UNDO, UP},
        pick,
        theme::{MONO, Theme},
        wire::{How, Kind, Tone},
    },
    work::Tab,
};

pub const WIDTH: f32 = 660.;
/// 보고 옆에 줄마다 보일 파일의 수. 더 있으면 나머지는 코드 탭으로 가는 한 줄이다.
const FILES_MAX: usize = 4;
const HINT: &str = word!("Ask for a change, or add something");
/// 칸의 위아래에 두는 자리.
pub const GAP: f32 = 40.;

/// 칸 안에서 말과 쓰는 칸을 나누는 선. 둘레에 닿지 않는다.
fn rule(theme: &Theme) -> Div {
    div().h(px(1.)).mx(px(16.)).bg(theme.line)
}

impl Desk {
    /// 지도와 대화 위에 떠 있는 칸. 여기서 할 말도 답할 것도 없으면 없다. map: 대화에서는 말이 다 보이므로 할 말만 적는다.
    pub fn dock(&self, map: Option<&Map>, request: Option<&Request>, join: Option<&Join>, theme: &Theme, cx: &mut Context<Self>) -> Option<AnyElement> {
        let asks = map.map(|map| self.loose_asks(map.loose_asks(), theme, cx)).unwrap_or_default();
        if request.is_none() && join.is_none() && asks.is_empty() {
            return None;
        }
        let asks = (!asks.is_empty()).then(|| {
            div()
                .id("asks")
                .max_h(px(380.))
                .overflow_y_scroll()
                .children(asks.into_iter().enumerate().map(|(i, ask)| div().when(i > 0, |this| this.child(rule(theme))).child(ask.px(px(16.)).py(px(12.)))))
        });
        let told = map.is_some() && request.is_some_and(|request| request.report.is_some()) && !self.brief;
        let mut parts: Vec<Div> = vec![];
        if let Some(request) = request {
            parts.extend(map.is_some().then(|| match request.report.as_ref().filter(|_| !self.brief) {
                Some(report) => self.report(request, report, theme, cx),
                None => self.lead_line(request, theme, cx),
            }));
            parts.extend((told && !self.handed.is_empty()).then(|| self.handed_files(theme, cx)));
            parts.extend(self.say_line(request, map.and_then(|map| map.detail.as_ref()), theme, cx));
        }
        if let Some(join) = join {
            parts.extend(self.join_lines(join, theme, cx));
        }
        let key = request.map(|request| request.key.clone()).or_else(|| join.map(|join| join.key.clone()));
        let dock = floating(theme).occlude().w_full().max_w(px(WIDTH)).pb(px(5.)).children(asks.map(|asks| div().child(asks).child(rule(theme)))).children(parts.into_iter().enumerate().map(|(i, part)| {
            // 한 줄로 이어지는 말과 쓰는 칸은 나누지 않는다.
            div().when(i > 0 && told, |this| this.child(rule(theme))).child(part.pl(px(16.)).pr(px(9.)).pt(px(if i > 0 && !told { 1. } else { 8. })).pb(px(3.)))
        }));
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
            .py(px(9.))
            .pl(px(16.))
            .pr(px(9.))
            .border_t_1()
            .border_color(theme.line)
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
        // 첫 문단이 결론이라 조금 굵게 쓴다.
        let (first, rest) = report.text.split_at(report.text.len().min(1));
        let text = div()
            .id("report")
            .max_h(px(200.))
            .overflow_y_scroll()
            .track_scroll(&self.report_scroll)
            .flex()
            .flex_col()
            .gap(px(10.))
            .text_size(px(14.))
            .line_height(px(22.))
            .child(blocks("report", first, theme).font_weight(FontWeight::MEDIUM))
            .when(!rest.is_empty(), |this| this.child(blocks("report-rest", rest, theme)));
        let text = pick::area("report", self.report_scroll.clone(), &self.focus, text);
        let results = self.results(report, theme, cx);
        div()
            .flex()
            .items_start()
            .gap(px(12.))
            .pt(px(9.))
            .pb(px(11.))
            .child(div().flex_none().pt(px(2.)).child(mark(&request.agent, 18., theme)))
            .child(div().flex().flex_col().flex_1().min_w_0().gap(px(10.)).child(text).when(!results.is_empty(), |this| this.child(div().flex().flex_col().ml(px(-8.)).children(results))))
            .child(self.fold_report(theme, cx))
    }

    /// 바뀐 파일과 통과한 명령을 한 줄씩. 누르면 그 코드나 태스크로 간다.
    pub fn results(&self, report: &Report, theme: &Theme, cx: &mut Context<Self>) -> Vec<Stateful<Div>> {
        let hover = theme.sunken;
        let line = |id: SharedString| div().id(id).flex().flex_none().items_center().gap(px(10.)).h(px(30.)).px(px(8.)).rounded(px(8.)).text_size(px(13.)).cursor_pointer().hover(move |style| style.bg(hover));
        // 중간 자료는 결과 탭에서 펼쳐 본다.
        let files = self.changes.iter().flat_map(|changes| &changes.files).filter(|file| !file.step).collect::<Vec<_>>();
        // 한 줄만 남으면 줄이지 않고 그대로 보인다.
        let shown = if files.len() > FILES_MAX + 1 { FILES_MAX } else { files.len() };
        let mut lines = vec![];
        for file in &files[..shown] {
            let path = file.path.clone();
            let code = file.kind == Kind::Code;
            lines.push(
                line(format!("changed/{path}").into())
                    .child(icon(sign_of(file.kind), 15., 1.8, theme.faint))
                    .child(if code { div().font_family(MONO).text_size(px(12.)).child(path.clone()) } else { div().child(title_of(file)) }.flex_1().min_w_0().truncate())
                    .when(code, |this| this.child(counts(file.added, file.removed, theme)))
                    .on_click(cx.listener(move |this, _, _, cx| this.code_of(None, Some(&path), cx))),
            );
        }
        if shown < files.len() {
            lines.push(line("changed".into()).child(icon(MORE, 15., 1.8, theme.faint)).child(div().text_color(theme.muted).child(say!("{n} more", n = files.len() - shown))).on_click(cx.listener(|this, _, _, cx| this.show_tab(Tab::Results, cx))));
        }
        for check in &report.checks {
            let id = check.id.clone();
            lines.push(
                line(format!("check/{id}").into())
                    .child(state(Tone::Done, "done", CHECK, 15., theme))
                    .child(div().min_w_0().truncate().text_color(theme.muted).child(check.title.clone()))
                    .on_click(cx.listener(move |this, _, _, cx| this.go_to(&id, cx))),
            );
        }
        lines
    }

    /// 이 일이 컨텍스트에서 바꾼 파일. 하나씩 되돌릴 수 있고, 되돌린 것은 다시 넣을 수 있다.
    fn handed_files(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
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
                        this.send(context::wire::Command::Swap { path: path.clone() });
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
        div()
            .flex()
            .flex_col()
            .pb(px(4.))
            .child(div().flex().items_center().h(px(30.)).text_size(px(12.5)).text_color(theme.muted).child(say!("Changed in the context")))
            .child(div().id("handed").flex().flex_col().ml(px(-8.)).max_h(px(174.)).overflow_y_scroll().children(self.handed.iter().map(row)))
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
        let tag = about.map(|detail| {
            let apart = cx.listener(|this, _: &ClickEvent, _, cx| {
                this.sight.apart = true;
                cx.notify();
            });
            tag(detail.row.title.clone(), theme)
                .child(plain("apart", CLOSE, theme).size(px(20.)).tooltip(|_, cx| Hint::view(say!("Talk about the whole work instead"), cx)).on_click(apart))
        });
        let spot = self.spot_tag(theme, cx);
        let hint = match request.action {
            // 앞에 둘이 붙으면 자리가 좁다.
            _ if notes.is_some() && about.is_some() => word!("Add more"),
            _ if notes.is_some() => word!("Add anything else, or just send"),
            _ if about.is_some() => word!("Tell the lead about this task"),
            _ if spot.is_some() => word!("What should change here?"),
            _ if self.tab == Tab::Results && self.look.seen.path.is_some() => word!("Say what to change, or select the part you mean"),
            _ if self.tab == Tab::Results => word!("Say what to change, or click a line number"),
            Some(LeadAction::Begin) => word!("Say what to change in the plan"),
            _ => HINT,
        };
        input.update(cx, |input, _| input.set_hint(hint));
        let tag = tag.or(spot);
        let later = request.working.then_some(say!("Sent when this turn ends"));
        Some(self.write_line(&request.key, input, tag, notes, later, theme, cx))
    }

    /// 글 쓰는 칸과 보내기 단추. tag: 무엇에 대한 말인가. notes: 함께 보낼, 코드에 단 말. later: 글을 쓰는 동안 그 옆에 보일 말.
    #[allow(clippy::too_many_arguments)]
    fn write_line(&self, key: &SharedString, input: &Entity<Input>, tag: Option<Div>, notes: Option<Div>, later: Option<&'static str>, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let (files, clip) = (self.attached(key, theme, cx), self.clip(key, theme, cx));
        let empty = notes.is_none() && self.unsent_files(key).is_empty() && input.read(cx).text().trim().is_empty();
        let key = key.clone();
        let send = primary("say", !empty, theme).rounded_full().size(px(30.)).min_w(px(30.)).px(px(0.)).child(icon(UP, 16., 2.2, if empty { theme.faint } else { theme.panel }));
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
        let mut text = input.read(cx).text().trim().to_string();
        let mut notes = self.remarks(key, cx);
        // 고른 곳이 있으면 쓴 말은 그곳을 두고 한 말이다.
        if let Some(remark) = self.spot_remark(&text) {
            notes.push(remark);
            text.clear();
        }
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
        self.look.seen.let_go();
        self.take_files(key);
        self.send(command);
        input.update(cx, |input, cx| {
            input.set_text("", window, cx);
            input.focus_handle(cx).focus(window, cx);
        });
    }
}

/// 말하는 칸 앞에 붙는, 무엇에 대한 말인지.
pub fn tag(name: SharedString, theme: &Theme) -> Div {
    div().flex().flex_none().items_center().gap(px(4.)).h(px(26.)).mb(px(2.)).max_w(px(240.)).pl(px(9.)).pr(px(3.)).rounded(px(8.)).bg(theme.sunken).text_size(px(12.)).child(div().min_w_0().truncate().child(name))
}
