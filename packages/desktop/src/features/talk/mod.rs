//! 리드와 나누는 말: 새 요청, 대화 탭, 지도 아래쪽 칸, 붙이는 파일.

mod attach;
mod chat;
mod compose;
mod dock;
mod rerun;
mod said;
pub mod wire;

use std::collections::{BTreeMap, HashMap};

use gpui::{App, Context, Entity, Focusable as _, Point, ScrollHandle, SharedString, Window};

use crate::{
    app::Desk,
    keep::{REQUEST, Kept, Unsent},
    lib::input::Input,
};
use attach::Attached;
use compose::{BOOKING, Composer};
use wire::Weighed;

pub use dock::{GAP, tag};

pub struct State {
    composer: Composer,
    /// 예약을 고치는 동안 치워 둔, 쓰던 새 요청
    aside: Option<Composer>,
    /// 일마다 리드에게 쓰던 말
    chats: HashMap<SharedString, Entity<Input>>,
    /// 할 말마다 붙인 파일. 열쇠는 일의 key, 요청 창은 keep::REQUEST.
    attached: HashMap<SharedString, Attached>,
    /// 다른 곳에서 아직 도는데도 가져오기로 한 일
    taking: Option<SharedString>,
    /// 끝난 일의 보고를 한 줄로 접어 두었다.
    brief: bool,
    /// 닿은 비용 상한을 얼마로 올릴지 고르는 목록을 펼쳤다.
    raising: bool,
    /// 다시 돌릴지 묻고 있다.
    rerunning: Option<Weighed>,
    chat_scroll: ScrollHandle,
    report_scroll: ScrollHandle,
    /// 아래쪽 칸의 높이. 처음 그리기 전에는 0이다.
    dock_height: f32,
}

impl State {
    pub fn new(kept: &Kept, window: &mut Window, cx: &mut Context<Desk>) -> Self {
        attach::sweep(&kept.drafts.values().flat_map(|unsent| &unsent.files).collect::<Vec<_>>());
        Self {
            composer: Composer::new(kept, window, cx),
            aside: None,
            chats: HashMap::new(),
            attached: kept.drafts.iter().map(|(key, unsent)| (key.clone(), Attached::from(unsent.files.clone()))).collect(),
            taking: None,
            brief: false,
            raising: false,
            rerunning: None,
            chat_scroll: ScrollHandle::new(),
            report_scroll: ScrollHandle::new(),
            dock_height: 0.,
        }
    }

    /// 다른 일의 말을 처음부터 본다.
    pub fn restart(&mut self) {
        self.brief = false;
        self.raising = false;
        self.rerunning = None;
        self.report_scroll.set_offset(Point::default());
        self.taking = None;
    }

    pub fn dock_height(&self) -> f32 {
        self.dock_height
    }

    /// 다음에 켤 때 되살릴 것. drafts에는 아직 열지 않은 일에 쓰던 말이 들어 있다.
    pub fn kept(&self, mut drafts: BTreeMap<SharedString, Unsent>, cx: &App) -> Kept {
        // 고치던 예약은 남기지 않는다. 예약은 고치기 전 그대로 있다.
        let request = self.aside.as_ref().unwrap_or(&self.composer);
        for (key, input) in self.chats.iter().chain([(&REQUEST, request.input())]) {
            drafts.insert(key.clone(), Unsent { text: input.read(cx).text().to_string(), files: vec![] });
        }
        for (key, attached) in self.attached.iter().filter(|(key, _)| **key != BOOKING) {
            drafts.entry(key.clone()).or_default().files = attached.files().to_vec();
        }
        drafts.retain(|_, unsent| !unsent.text.trim().is_empty() || !unsent.files.is_empty());
        Kept { drafts, ..request.kept() }
    }

    /// 지운 일에 쓰던 말은 남기지 않는다.
    pub fn forget(&mut self, key: &SharedString) {
        self.chats.remove(key);
        self.attached.remove(key);
    }
}

impl Desk {
    /// 이 일의 리드에게 말하는 칸으로 간다.
    pub fn focus_chat(&self, key: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(input) = self.talk.chats.get(key) {
            input.focus_handle(cx).focus(window, cx);
        }
    }
}
