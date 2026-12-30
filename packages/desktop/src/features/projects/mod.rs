//! 프로젝트 만들기와 고치기: 이름, 폴더와 준비 명령, 그 프로젝트의 설정, 지우기.

mod editor;
pub mod wire;

use editor::Editor;

pub use editor::Next;

#[derive(Default)]
pub struct State {
    /// 만들거나 고치는 프로젝트
    editor: Option<Editor>,
}
