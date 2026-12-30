pub mod ask;
pub mod graph;
pub mod wire;

use gpui::{Entity, SharedString};

use crate::lib::input::Input;

/// 물음마다 쓰던 답. 상세를 열거나 화면이 갱신돼도 남는다.
pub struct Draft {
    pub input: Entity<Input>,
    pub error: Option<SharedString>,
    pub sending: bool,
}
