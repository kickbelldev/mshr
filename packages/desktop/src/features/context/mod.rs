//! 프로젝트 화면: 컨텍스트 폴더의 파일을 읽고, 쓰고, 찾는다. 일이 거기서 바꾼 파일도 여기서 안다.

mod handed;
mod page;
pub mod wire;

use gpui::SharedString;

use crate::reader::Seen;
use page::Binder;
use wire::Handed;

#[derive(Default)]
pub struct State {
    binder: Binder,
    /// 보고 있는 일이 컨텍스트에서 바꾼 파일
    handed: Vec<Handed>,
}

impl State {
    /// 열어 둔, 또는 마지막으로 연 프로젝트.
    pub fn project(&self) -> &SharedString {
        &self.binder.project
    }

    pub fn seen(&self) -> &Seen {
        &self.binder.seen
    }

    pub fn seen_mut(&mut self) -> &mut Seen {
        &mut self.binder.seen
    }
}
