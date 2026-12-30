//! 설정 화면과, 고른 것을 백본에 알리기. 어느 값이 이기는지는 @mshr/settings가 정한다.

mod page;
pub mod wire;

use gpui::{Context, Entity, SharedString, Subscription};
use serde::Serialize;

use crate::{
    app::Desk,
    lib::{input::Input, words::{self, Language}},
    titlebar, wire as root,
};
use page::Section;
use wire::Command;

pub use page::{FLAGS, Flag};

#[derive(Default)]
pub struct State {
    section: Section,
    /// 전역 스킬에서 찾는 말
    find: Option<(Entity<Input>, Subscription)>,
}

impl Desk {
    /// 설정을 고른다. project가 없으면 모든 프로젝트의 기본값이다. value가 None이면 고른 것을 없앤다.
    pub fn set(&mut self, project: Option<SharedString>, name: &'static str, value: impl Serialize) {
        let value = serde_json::to_value(value).expect("a plain value");
        self.send(Command::Set { project, name, value });
    }

    /// 다른 말로 바꾼다. 백본이 정한 글은 백본이 새로 보낸다.
    pub fn speak(&mut self, language: Option<Language>, cx: &mut Context<Self>) {
        words::speak(language);
        self.set(None, "language", language);
        titlebar::set_menus(crate::menus(), cx);
        self.send(root::Command::Language { language: words::language() });
        self.map.measure_again();
        self.forget_shelf_words();
        cx.notify();
    }
}
