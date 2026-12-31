//! 새 프로젝트를 만드는 작은 창. 하던 화면 위에 떠서 이름과 함께 쓸 폴더만 받는다. 준비 명령과 설정은 만든 뒤 프로젝트 설정에서 고른다.

use gpui::{Context, Div, Entity, Focusable, FontWeight, MouseButton, SharedString, Stateful, Window, div, prelude::*, px};

use super::{
    called,
    wire::{Command, Folder, Member},
};
use crate::{
    app::Desk,
    features::board,
    lib::{
        home::tilde,
        input::{Input, Submitted},
        parts::{CLOSE, PLUS, check, chip, icon, over, plain, primary, sheet},
        theme::Theme,
    },
    screen::Screen,
};

/// 한 번에 보일, 최근에 쓴 폴더
const RECENT: usize = 6;
const ROW: f32 = 40.;

/// 만든 뒤에 할 일.
#[derive(Clone)]
pub enum Next {
    /// 이 프로젝트에 일을 맡긴다.
    Compose,
    /// 이 프로젝트를 본다.
    Open,
    /// 이 작업을 여기로 옮긴다.
    Move(SharedString),
}

pub struct Maker {
    name: Entity<Input>,
    /// 고른 폴더를 따라 대신 채운 이름. 사용자가 고쳐 쓴 뒤로는 따라가지 않는다.
    filled: SharedString,
    choice: Choice,
    next: Next,
    error: Option<&'static str>,
    /// 만들어 달라고 보내고 기다린다.
    sent: bool,
}

/// 고를 수 있는 폴더와 고른 것.
#[derive(Default)]
struct Choice {
    offered: Vec<Folder>,
    /// 고른 차례대로의 경로. 일은 첫 폴더에서 시작한다.
    picked: Vec<SharedString>,
}

impl Choice {
    /// given: 처음부터 골라 둘 폴더.
    fn new(given: Vec<Folder>, recent: &[Folder]) -> Self {
        let picked = given.iter().map(|folder| folder.path.clone()).collect::<Vec<_>>();
        let rest = recent.iter().filter(|folder| !picked.contains(&folder.path)).take(RECENT).cloned();
        Self { offered: given.iter().cloned().chain(rest).collect(), picked }
    }

    fn toggle(&mut self, path: &SharedString) {
        match self.picked.iter().position(|one| one == path) {
            Some(at) => drop(self.picked.remove(at)),
            None => self.picked.push(path.clone()),
        }
    }

    /// 목록에 없던 폴더는 스크롤하지 않아도 보이게 맨 위에 둔다.
    fn add(&mut self, folder: Folder) {
        if !self.picked.contains(&folder.path) {
            self.picked.push(folder.path.clone());
        }
        if self.offered.iter().all(|one| one.path != folder.path) {
            self.offered.insert(0, folder);
        }
    }

    fn folders(&self) -> impl Iterator<Item = &Folder> {
        self.picked.iter().filter_map(|path| self.offered.iter().find(|folder| folder.path == *path))
    }

    fn first(&self) -> Option<&SharedString> {
        self.folders().next().map(|folder| &folder.label)
    }
}

impl Desk {
    /// folders: 처음부터 골라 둘 폴더.
    pub fn new_project(&mut self, folders: Vec<Folder>, next: Next, window: &mut Window, cx: &mut Context<Self>) {
        self.board.close_menu();
        let name = cx.new(|cx| Input::new(word!("Name"), cx).line());
        cx.observe(&name, |_, _, cx| cx.notify()).detach();
        cx.subscribe_in(&name, window, |this, _, _: &Submitted, _, cx| this.make_project(cx)).detach();
        name.focus_handle(cx).focus(window, cx);
        let choice = Choice::new(folders, &self.works.folders);
        self.projects.maker = Some(Maker { name, filled: "".into(), choice, next, error: None, sent: false });
        self.choose(|_| {}, window, cx);
    }

    /// 고른 폴더를 바꾸고, 사용자가 이름을 쓰지 않았으면 이름도 첫 폴더를 따라 바꾼다.
    fn choose(&mut self, change: impl FnOnce(&mut Choice), window: &mut Window, cx: &mut Context<Self>) {
        let Some(maker) = &mut self.projects.maker else { return };
        change(&mut maker.choice);
        maker.error = None;
        let first = maker.choice.first().cloned().unwrap_or_default();
        if maker.name.read(cx).text() == &*maker.filled && maker.filled != first {
            maker.name.update(cx, |input, cx| input.set_text(&first, window, cx));
            maker.filled = first;
        }
        cx.notify();
    }

    /// Esc: 만들던 것을 버리고 하던 화면으로 돌아간다. 떠 있지 않았으면 false다.
    pub fn leave_maker(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.projects.maker.take().is_none() {
            return false;
        }
        if self.screens.now() == Screen::Compose {
            self.compose_again(window, cx);
        } else {
            self.focus.focus(window, cx);
        }
        cx.notify();
        true
    }

    fn make_project(&mut self, cx: &mut Context<Self>) {
        let Some(maker) = &mut self.projects.maker else { return };
        if maker.sent {
            return;
        }
        cx.notify();
        let name = called(maker.name.read(cx).text(), maker.choice.first());
        if name.is_empty() {
            maker.error = Some(say!("Give it a name, or add a folder."));
            return;
        }
        maker.sent = true;
        let folders = maker.choice.folders().map(|folder| Member { path: folder.path.clone(), setup: folder.setup.clone() }).collect();
        self.send(Command::Project { id: None, name, folders });
    }

    /// 저장했다는 답이 이 창이 기다리던 것이면, 만든 뒤에 할 일을 하고 true를 낸다.
    pub(super) fn project_made(&mut self, id: Option<&SharedString>, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(maker) = self.projects.maker.take_if(|maker| maker.sent) else { return false };
        cx.notify();
        let Some(id) = id.cloned() else {
            self.focus.focus(window, cx);
            return true;
        };
        match maker.next {
            Next::Compose if self.composing() => {
                self.pick_project(id, cx);
                self.compose_again(window, cx);
            }
            Next::Compose => self.compose_in(id, window, cx),
            Next::Open => self.open_binder(id, None, window, cx),
            Next::Move(key) => {
                self.send(board::wire::Command::Move { key, project: id });
                self.focus.focus(window, cx);
            }
        }
        true
    }

    /// 하던 화면 위에 뜨는 창.
    pub fn maker_sheet(&self, theme: &Theme, cx: &mut Context<Self>) -> Option<impl IntoElement> {
        let maker = self.projects.maker.as_ref()?;
        let picked = maker.choice.picked.len();
        let head = div()
            .flex()
            .items_center()
            .pl(px(22.))
            .pr(px(14.))
            .pt(px(16.))
            .child(div().flex_1().text_size(px(16.)).line_height(px(24.)).font_weight(FontWeight::SEMIBOLD).child(say!("New project")))
            .child(plain("close-maker", CLOSE, theme).on_click(cx.listener(|this, _, window, cx| {
                this.leave_maker(window, cx);
            })));
        let name = maker.name.clone();
        let name = div().px(px(22.)).pt(px(12.)).child(
            div()
                .min_h(px(42.))
                .px(px(14.))
                .py(px(11.))
                .rounded(px(10.))
                .bg(theme.sunken)
                .text_size(px(14.5))
                .font_weight(FontWeight::MEDIUM)
                .cursor_text()
                // 글자 둘레의 빈 곳을 눌러도 쓸 수 있다.
                .on_mouse_down(MouseButton::Left, move |_, window, cx| name.focus_handle(cx).focus(window, cx))
                .child(maker.name.clone()),
        );
        let title = div()
            .flex()
            .px(px(22.))
            .pt(px(20.))
            .pb(px(6.))
            .text_size(px(12.5))
            .text_color(theme.faint)
            .child(div().flex_1().child(say!("Folders to use together")))
            .child(match picked {
                0 => say!("Not required").to_string(),
                n => say!("{n} chosen", n = n),
            });
        let rows = maker.choice.offered.iter().map(|folder| self.folder_choice(folder, &maker.choice, theme, cx)).collect::<Vec<_>>();
        let another = line("another-folder", theme)
            .text_color(theme.muted)
            .child(icon(PLUS, 15., 2., theme.muted))
            .child(say!("Choose another folder…"))
            .on_click(cx.listener(|this, _, window, cx| this.choose_folders(|this, folder, window, cx| this.choose(|choice| choice.add(folder), window, cx), window, cx)));
        // 여섯 줄이 넘으면 다음 줄이 걸쳐 보여, 더 있다는 것을 안다.
        let list = div().px(px(12.)).child(div().id("folder-choices").max_h(px(ROW * 6.5)).overflow_y_scroll().children(rows)).child(another);
        let ready = !maker.sent && (picked > 0 || !maker.name.read(cx).text().trim().is_empty());
        let foot = div()
            .flex()
            .items_center()
            .justify_end()
            .gap(px(6.))
            .px(px(18.))
            .pt(px(14.))
            .pb(px(18.))
            .children(maker.error.map(|error| div().flex_1().pl(px(4.)).text_size(px(13.)).text_color(theme.fail).child(error)))
            .child(chip("leave-maker", theme).h(px(34.)).px(px(14.)).text_color(theme.muted).child(say!("Cancel")).on_click(cx.listener(|this, _, window, cx| {
                this.leave_maker(window, cx);
            })))
            .child(
                primary("make", ready, theme)
                    .h(px(34.))
                    .px(px(18.))
                    .rounded(px(10.))
                    .child(if matches!(maker.next, Next::Move(_)) { say!("Create and move") } else { say!("Create") })
                    .on_click(cx.listener(|this, _, _, cx| this.make_project(cx))),
            );
        let card = sheet("maker", 480., theme)
            .p(px(0.))
            .gap(px(0.))
            .rounded(px(18.))
            // 폴더를 고르는 동안에도 이름 칸이 초점을 쥐고 있어, 쓰던 이름을 잇거나 Enter로 만들 수 있다.
            .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
            .on_mouse_down_out(cx.listener(|this, _, window, cx| {
                this.leave_maker(window, cx);
            }))
            .child(head)
            .child(name)
            .child(title)
            .child(list)
            .child(foot);
        Some(over(card))
    }

    fn folder_choice(&self, folder: &Folder, choice: &Choice, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let (path, on) = (folder.path.clone(), choice.picked.contains(&folder.path));
        // 여럿이면 어느 폴더에서 시작하는지가 고른 차례에 달렸다.
        let starts = choice.picked.len() > 1 && choice.picked.first() == Some(&folder.path);
        line(format!("folder/{path}"), theme)
            .child(check(on, theme))
            .child(div().flex_none().max_w(px(200.)).truncate().font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM }).child(folder.label.clone()))
            .when(starts, |this| this.child(div().flex_none().text_size(px(12.)).text_color(theme.muted).child(say!("Work starts here"))))
            .child(div().flex().flex_1().min_w_0().justify_end().text_size(px(12.5)).text_color(theme.faint).child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis_start().child(tilde(&folder.path))))
            .on_click(cx.listener(move |this, _, window, cx| this.choose(|choice| choice.toggle(&path), window, cx)))
    }
}

/// 목록의 한 줄.
fn line(id: impl Into<SharedString>, theme: &Theme) -> Stateful<Div> {
    crate::lib::parts::line(id, theme).h(px(ROW)).gap(px(12.)).px(px(10.)).rounded(px(9.)).text_size(px(13.5))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> Folder {
        Folder { path: format!("/work/{name}").into(), label: name.to_string().into(), apart: false, setup: "".into() }
    }

    fn picked(choice: &Choice) -> Vec<&str> {
        choice.folders().map(|folder| &*folder.label).collect()
    }

    #[test]
    fn starts_where_the_first_folder_was_picked() {
        let recent = ["blog", "docs", "shop"].map(folder);
        let mut choice = Choice::new(vec![], &recent);
        assert_eq!(choice.first(), None);
        choice.toggle(&"/work/docs".into());
        choice.toggle(&"/work/blog".into());
        assert_eq!(picked(&choice), ["docs", "blog"]);
        choice.toggle(&"/work/docs".into());
        assert_eq!(choice.first().map(|label| &**label), Some("blog"));
    }

    #[test]
    fn offers_each_folder_once() {
        let recent = ["blog", "docs", "shop"].map(folder);
        // 옮길 일의 폴더는 처음부터 골라 둔다.
        let mut choice = Choice::new(vec![folder("docs")], &recent);
        choice.add(folder("docs"));
        choice.add(folder("shop"));
        choice.add(folder("new"));
        assert_eq!(picked(&choice), ["docs", "shop", "new"]);
        assert_eq!(choice.offered.iter().map(|folder| &*folder.label).collect::<Vec<_>>(), ["new", "docs", "blog", "shop"]);
    }
}
