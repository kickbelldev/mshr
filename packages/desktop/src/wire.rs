//! 백본과 주고받는 것 가운데 여러 기능의 것을 모은 모양. 기능 하나의 것은 그 기능의 wire.rs에 있다.

use std::{collections::HashMap, sync::Arc};

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::{
    bridge::Sent,
    features::{
        board::wire::{Group, Moved, News, Work},
        context::wire::{Found, Handed, Jotted, Leaf, Papers},
        handover::wire::{Opener, Proposal},
        map::wire::Map,
        projects::wire::{Folder, Project},
        results::wire::{Changes, Sheet},
        schedules::wire::{AllSchedules, Booked, Timing},
        services::wire::Group as Services,
        settings::wire::AllSettings,
        skills::wire::{Gathering, Reading, Shelf, Shelved},
        talk::wire::{Agent, Join, Request, Started, Weighed},
        task::wire::TaskNow,
    },
    lib::{
        wire::Page,
        words::Language,
    },
};

/// 보고 있는 일이 속한 곳. 프로젝트가 없으면 폴더 이름이다.
#[derive(Clone, Debug, Deserialize)]
pub struct Home {
    pub id: Option<SharedString>,
    pub name: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Scene {
    pub title: SharedString,
    pub home: Option<Home>,
    pub message: Option<SharedString>,
    pub caption: SharedString,
    pub request: Option<Request>,
    pub join: Option<Join>,
    pub plan: SharedString,
    pub map: Option<Map>,
}

/// 왼쪽 목록과, 새 요청에서 고를 수 있는 것.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Works {
    /// 로그인 셸과 에이전트에게 물어야 아는 것(agents, openers, 폴더의 apart)까지 다 알았는가. 앱을 켜고 몇 초는 아닐 수 있다.
    pub known: bool,
    pub groups: Vec<Group>,
    pub at: SharedString,
    pub projects: Vec<Project>,
    /// 고르지 않았을 때의 프로젝트
    pub first: Option<SharedString>,
    /// 최근에 쓴 폴더
    pub folders: Vec<Folder>,
    pub agents: Vec<Agent>,
    pub openers: Vec<Opener>,
    pub shelf: Shelf,
    pub settings: AllSettings,
    #[serde(default)]
    pub booked: AllSchedules,
    /// 예약이 맡긴 일. 목록에서 접힌 것도 있다.
    #[serde(default)]
    pub runs: Vec<Work>,
}

impl Works {
    /// 목록에 보이는 일. 치워 둔 것도 찾는다.
    pub fn work(&self, key: &str) -> Option<&Work> {
        self.groups.iter().flat_map(|group| group.works.iter().chain(group.archive.iter().flat_map(|archive| &archive.works))).find(|work| work.key == key)
    }
}

/// 보낸 답이 기록됐는지.
#[derive(Clone, Debug, Deserialize)]
pub struct Replied {
    pub key: SharedString,
    pub ok: bool,
    pub closed: bool,
    pub note: SharedString,
}

/// 백본이 앱에 보내는 한 줄.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Output {
    Scene(Box<Scene>),
    Desk(Works),
    News(News),
    Replied(Replied),
    Proposal(Proposal),
    Started(Started),
    Weighed(Weighed),
    Changes(Option<Changes>),
    Saved(Option<SharedString>),
    Moved(Moved),
    Task(Option<TaskNow>),
    /// 도는 태스크마다 지금 하는 일 한 줄
    Doing(HashMap<SharedString, SharedString>),
    Sheet(Arc<Sheet>),
    Page(Arc<Page>),
    /// 누른 링크가 가리킨 결과
    Turn(SharedString),
    Handed(Vec<Handed>),
    Folder(Papers),
    Note(Arc<Leaf>),
    Found(Found),
    Jotted(Jotted),
    Reading(Reading),
    Gathering(Gathering),
    Shelved(Shelved),
    /// 다른 판의 앱이 자기 백본을 띄워, 여기 붙어 있던 백본이 물러난다.
    Replaced(()),
    Timing(Timing),
    Booked(Booked),
    /// 에이전트마다 이어 둔 서비스. 설정에서 처음 열 때부터 온다.
    Services(Vec<Services>),
}

/// 앱이 백본에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    Language {
        #[serde(rename = "as")]
        language: Language,
    },
    Refresh,
}

impl Sent for Command {}
