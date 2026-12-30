//! 사본(worktree)에서 고친 것을 내 폴더, 새 브랜치, 풀 리퀘스트에 넣는 단추. 어느 탭을 보든 위쪽의 같은 자리에 있다.

use gpui::{Context, Div, PathPromptOptions, SharedString, Stateful, deferred, div, prelude::*, px};

use crate::{
    app::Desk,
    features::{
        handover::{open::Unfolded, wire::{Command, Pull, TakeHow}},
        results,
        talk::wire::Request,
    },
    lib::{
        parts::{button, icon, menu, menu_item, menu_rule, plain, primary, BOX, BRANCH, CHEVRON, FOLDER, PROJECT, PULL},
        theme::Theme,
        wire::How,
    },
    wire::Replied,
};

impl Desk {
    /// home: 이 일이 속한 프로젝트의 id. 그리는 동안에는 self.scene이 비어 있어 받아 쓴다.
    pub fn apply_buttons(&self, request: &Request, home: Option<&SharedString>, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        // 멈춘 일은 이어서 하는 것이 먼저다.
        let first = request.action.is_none();
        let push = |id: &'static str| if first { primary(id, true, theme) } else { button(id, theme) };
        if let Some(doing) = self.applying {
            return Some(div().flex_none().child(primary("apply", false, theme).child(crate::lib::words::say(doing))));
        }
        if request.keep {
            return self.save_buttons(first, home, theme, cx);
        }
        if request.waits {
            return Some(div().flex_none().child(button("propose", theme).child(say!("Make a pull request…")).on_click(cx.listener(|this, _, _, cx| this.propose(cx)))));
        }
        let take = request.take.as_ref().filter(|take| take.clash.is_none())?;
        let open = self.unfolded == Some(Unfolded::Apply);
        let apply = push("apply").child(say!("Apply to my folder")).on_click(cx.listener(|this, _, _, cx| this.apply(TakeHow::Apply, cx)));
        let more = plain("more-ways", CHEVRON, theme).when(!open, |this| this.on_click(cx.listener(|this, _, _, cx| this.unfold(Unfolded::Apply, cx))));
        let ways = open.then(|| {
            let way = |id: &'static str, path: &'static str, text: SharedString| menu_item(id, theme).child(icon(path, 15., 1.8, theme.ink)).child(text);
            let pull = match &take.pull {
                Some(pull) => way("extend", PULL, say!("Add to pull request {pull}", pull = pull).into()).on_click(cx.listener(|this, _, _, cx| this.apply(TakeHow::Extend, cx))),
                None => way("propose", PULL, say!("Make a pull request…").into()).on_click(cx.listener(|this, _, _, cx| this.propose(cx))),
            };
            self.folding("ways", theme, cx)
                .child(way("to-folder", FOLDER, say!("Apply to my folder").into()).on_click(cx.listener(|this, _, _, cx| this.apply(TakeHow::Apply, cx))))
                .child(way("to-branch", BRANCH, say!("Make a new branch").into()).on_click(cx.listener(|this, _, _, cx| this.apply(TakeHow::Branch, cx))))
                .child(pull)
        });
        Some(div().relative().flex().flex_none().items_center().gap(px(2.)).child(apply).child(more).children(ways.map(deferred)))
    }

    /// 폴더 없이 맡긴 일의 결과를 꺼내는 단추. 꺼낼 것이 있을 때만 있다.
    fn save_buttons(&self, first: bool, home: Option<&SharedString>, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let files = || self.changes.iter().flat_map(|changes| &changes.files).filter(|file| file.how != How::Deleted);
        files().next()?;
        let push = if first { primary("save", true, theme) } else { button("save", theme) };
        let save = push.child(say!("Save…")).on_click(cx.listener(|this, _, _, cx| this.choose_place(false, cx)));
        let steps = files().any(|file| file.step);
        // 프로젝트의 일이면 그 프로젝트에만 넣는다.
        let projects = self.works.projects.iter().filter(|project| home.is_none_or(|home| project.id == *home)).map(|project| (project.id.clone(), project.name.clone())).collect::<Vec<_>>();
        let several = steps || !projects.is_empty();
        let open = self.unfolded == Some(Unfolded::Apply);
        let more = several.then(|| plain("more-ways", CHEVRON, theme).when(!open, |this| this.on_click(cx.listener(|this, _, _, cx| this.unfold(Unfolded::Apply, cx)))));
        let ways = (open && several).then(|| {
            let way = |id: &'static str, path: &'static str, text: &'static str| menu_item(id, theme).child(icon(path, 15., 1.8, theme.ink)).child(text);
            self.folding("ways", theme, cx)
                .child(way("save-results", FOLDER, say!("Save the results…")).on_click(cx.listener(|this, _, _, cx| this.choose_place(false, cx))))
                .when(steps, |this| this.child(way("save-all", BOX, say!("Save with the working files…")).on_click(cx.listener(|this, _, _, cx| this.choose_place(true, cx)))))
                .when(!projects.is_empty(), |this| {
                    this.child(menu_rule(theme)).child(div().id("into").max_h(px(260.)).overflow_y_scroll().children(projects.into_iter().map(|(id, name)| {
                        menu_item(SharedString::from(format!("into/{id}")), theme).child(icon(PROJECT, 15., 1.8, theme.ink)).child(div().min_w_0().truncate().child(say!("Add to {project}", project = name))).on_click(cx.listener(move |this, _, _, cx| {
                            this.unfolded = None;
                            this.applying = Some(word!("Saving…"));
                            this.send(results::wire::Command::Share { project: id.clone(), all: false });
                            cx.notify();
                        }))
                    })))
                })
        });
        Some(div().relative().flex().flex_none().items_center().gap(px(2.)).child(save).children(more).children(ways.map(deferred)))
    }

    /// 어디에 저장할지 묻고 저장한다.
    fn choose_place(&mut self, all: bool, cx: &mut Context<Self>) {
        self.unfolded = None;
        let work = self.look.work.clone();
        let chosen = cx.prompt_for_paths(PathPromptOptions { files: false, directories: true, multiple: false, prompt: Some(say!("Save here").into()) });
        cx.spawn(async move |this, cx| {
            let to = match chosen.await {
                Ok(Ok(Some(paths))) => Ok(paths.into_iter().next()),
                Ok(Err(error)) => Err(error),
                _ => return,
            };
            this.update(cx, |this, cx| {
                let to = match to {
                    Ok(Some(to)) => to,
                    Ok(None) => return,
                    Err(error) => {
                        this.note = Some(Replied { key: "".into(), ok: false, closed: false, note: format!("{error:#}").into() });
                        return cx.notify();
                    }
                };
                // 고르는 사이에 다른 일을 열었으면 그 일의 결과를 저장하게 된다.
                if this.look.work != work {
                    return;
                }
                this.applying = Some(word!("Saving…"));
                this.send(results::wire::Command::Keep { to: to.to_string_lossy().into_owned(), all });
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    /// 위쪽 단추 아래에 펼치는 목록. 밖을 누르면 접힌다.
    pub fn folding(&self, id: &'static str, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        menu(id, theme).absolute().top(px(38.)).right(px(0.)).min_w(px(200.)).on_mouse_down_out(cx.listener(|this, _, _, cx| {
            this.unfolded = None;
            cx.notify();
        }))
    }

    pub fn unfold(&mut self, which: Unfolded, cx: &mut Context<Self>) {
        self.unfolded = Some(which);
        cx.notify();
    }

    /// 올린 풀 리퀘스트로 가는 길.
    pub fn pull_link(&self, pull: &Pull, theme: &Theme) -> Stateful<Div> {
        let url = pull.url.clone();
        let ink = theme.ink;
        div()
            .id(pull.url.clone())
            .flex()
            .flex_none()
            .items_center()
            .gap(px(3.))
            .cursor_pointer()
            .hover(move |style| style.text_color(ink))
            .child(icon(PULL, 12., 2., theme.muted))
            .child(pull.label.clone())
            .on_click(move |_, _, cx| cx.open_url(&url))
    }

    /// 나도 같은 곳을 고쳐 넣지 못했을 때.
    pub fn clash_note(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let clash = request.take.as_ref()?.clash.clone()?;
        let combine = primary("combine", self.applying.is_none(), theme)
            .h(px(28.))
            .child(say!("Let the lead combine them"))
            .when(self.applying.is_none(), |this| this.on_click(cx.listener(|this, _, _, cx| this.apply(TakeHow::Combine, cx))));
        Some(
            div()
                .flex()
                .flex_none()
                .items_center()
                .gap(px(8.))
                .mx(px(20.))
                .mb(px(10.))
                .pl(px(12.))
                .pr(px(6.))
                .py(px(6.))
                .rounded(px(8.))
                .text_size(px(13.))
                .bg(theme.sunken)
                .child(div().flex_1().min_w_0().child(clash))
                .child(combine),
        )
    }

    fn apply(&mut self, how: TakeHow, cx: &mut Context<Self>) {
        self.unfolded = None;
        self.applying = Some(match how {
            TakeHow::Apply | TakeHow::Combine => word!("Applying…"),
            TakeHow::Branch => word!("Making the branch…"),
            TakeHow::Extend => word!("Adding to the pull request…"),
        });
        self.send(Command::Take { how });
        cx.notify();
    }
}
