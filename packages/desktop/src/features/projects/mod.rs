//! 프로젝트 만들기(create)와 고치기(editor): 이름, 폴더와 준비 명령, 그 프로젝트의 설정, 지우기.

mod create;
mod editor;
pub mod wire;

use gpui::SharedString;

use create::Maker;
use editor::Editor;

pub use create::Next;

#[derive(Default)]
pub struct State {
    /// 하던 화면 위에서 만드는 프로젝트
    maker: Option<Maker>,
    /// 고치는 프로젝트
    editor: Option<Editor>,
}

/// 이름을 쓰지 않았으면 첫 폴더의 이름을 쓴다.
fn called(written: &str, first: Option<&SharedString>) -> String {
    match written.trim() {
        "" => first.map_or(String::new(), |first| first.to_string()),
        written => written.to_string(),
    }
}
