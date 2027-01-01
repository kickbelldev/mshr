//! 지도: 작업 그래프를 그리고, 태스크를 고르고, 카드 안에서 물음에 답한다.

mod ask;
mod graph;
pub mod wire;

use std::collections::{HashMap, HashSet};

use gpui::{Context, Point, ScrollHandle, SharedString};

use crate::{app::Desk, wire::Scene, work::Tab};
use ask::Draft;
use graph::{Pan, Zoom};
use wire::Command;

pub struct State {
    scroll: ScrollHandle,
    zoom: Zoom,
    scale: f32,
    /// 지도의 오른쪽과 아래에서 떠 있는 것에 가린 폭과 높이
    covered: [f32; 2],
    pan: Option<Pan>,
    /// 화면에 보이게 옮겨 갈 작업
    reveal: Option<SharedString>,
    /// 높이를 잰 물음 카드
    measured: HashSet<SharedString>,
    /// 물음마다 쓰던 답
    drafts: HashMap<SharedString, Draft>,
    /// 도구를 계속 허락하는 길을 펼친 물음
    granting: Option<SharedString>,
    /// 도는 태스크마다 지금 하는 일 한 줄. 카드에 보인다.
    doing: HashMap<SharedString, SharedString>,
}

impl Default for State {
    fn default() -> Self {
        Self { scroll: ScrollHandle::new(), zoom: Zoom::Auto, scale: 1., covered: [0.; 2], pan: None, reveal: None, measured: HashSet::new(), drafts: HashMap::new(), granting: None, doing: HashMap::new() }
    }
}

impl State {
    /// 다른 일의 지도를 처음부터 본다. 답할 것이 있으면 그 카드부터 보인다.
    pub fn restart(&mut self, scene: &Scene) {
        self.scroll.set_offset(Point::default());
        self.zoom = Zoom::Auto;
        self.drafts.clear();
        self.granting = None;
        self.measured.clear();
        self.reveal = scene.map.as_ref().and_then(|map| map.asks.iter().find_map(|ask| ask.id.clone()));
    }

    /// 글이 달라져 카드의 높이를 다시 재야 한다.
    pub fn measure_again(&mut self) {
        self.measured.clear();
    }

    pub fn reveal(&mut self, id: Option<SharedString>) {
        self.reveal = id;
    }
}

impl Desk {
    pub fn doing_now(&mut self, doing: HashMap<SharedString, SharedString>, cx: &mut Context<Self>) {
        self.map.doing = doing;
        cx.notify();
    }

    pub fn selected(&self) -> Option<&SharedString> {
        Some(&self.scene()?.map.as_ref()?.detail.as_ref()?.row.id)
    }

    /// 그래프에서 누르면 고르고, 고른 것을 다시 누르면 닫는다.
    fn pick_task(&mut self, id: &SharedString, cx: &mut Context<Self>) {
        let id = (self.selected() != Some(id)).then(|| id.clone());
        self.send(Command::Select { id });
        cx.notify();
    }

    /// 다른 곳에서 누르면 고르고 그래프에서 보이게 한다.
    pub fn go_to(&mut self, id: &SharedString, cx: &mut Context<Self>) {
        self.tab = Tab::Map;
        self.map.reveal = Some(id.clone());
        self.send(Command::Select { id: Some(id.clone()) });
        cx.notify();
    }

    /// 고른 태스크의 판을 닫는다.
    pub fn close(&mut self, cx: &mut Context<Self>) {
        self.send(Command::Select { id: None });
        cx.notify();
    }
}
