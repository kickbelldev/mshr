//! 백본의 같은 기능(bridge/features/board/)과 주고받는 모양. Command는 앱이 시키는 것이다.

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::{
    bridge::Sent,
    features::{
        projects::wire::Folder,
    },
    lib::wire::Tone,
};

/// 사용자를 불러야 할 일 (bridge/features/board/notices.ts). gone: 더는 부를 일이 아니라 띄워 둔 알림을 거둘 것.
#[derive(Clone, Debug, Deserialize)]
pub struct News {
    pub show: Vec<Notice>,
    pub gone: Vec<SharedString>,
}

/// key: 어느 일인가 (Work의 key).
#[derive(Clone, Debug, Deserialize)]
pub struct Notice {
    pub key: SharedString,
    pub title: SharedString,
    pub body: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Work {
    pub key: SharedString,
    pub title: SharedString,
    pub detail: SharedString,
    /// 속한 프로젝트. 없으면 빈 글이다.
    pub project: SharedString,
    /// 묶음의 제목만으로 알 수 없을 때, 어느 프로젝트나 폴더의 일인지
    pub place: SharedString,
    /// 사용자가 맡긴 폴더의 경로
    pub folders: Vec<SharedString>,
    /// 태스크 가운데 끝난 것의 비율
    pub share: Option<f32>,
    pub when: SharedString,
    pub tone: Tone,
    pub look: SharedString,
    pub icon: SharedString,
    /// 돌고 있어 치우거나 지울 수 없다.
    pub busy: bool,
    pub archived: bool,
    /// 앱이 기록을 갖고 있어 지울 수 있다.
    pub own: bool,
    /// 아직 사용자의 폴더에 넣지 않은 것이 있다.
    pub unsaved: bool,
    /// 폴더 없이 맡긴 일이라, 지우면 만든 것도 사라진다.
    pub loose: bool,
    /// 이 일을 맡긴 예약
    pub schedule: Option<SharedString>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GroupKind {
    /// 프로젝트와 상관없이 사용자를 기다리는 일
    You,
    Project,
    /// 어느 프로젝트에도 속하지 않은 일
    Loose,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Group {
    pub id: SharedString,
    pub kind: GroupKind,
    pub title: SharedString,
    /// 여기 속한 예약의 id
    #[serde(default)]
    pub schedules: Vec<SharedString>,
    pub works: Vec<Work>,
    /// 접혀서 보이지 않는 끝난 일의 수
    pub more: usize,
    /// 모두 펼쳤다.
    pub wide: bool,
    pub archive: Option<Archive>,
}

/// 치워 둔 일들. 접혀 있으면 works에는 보고 있는 것만 있다.
#[derive(Clone, Debug, Deserialize)]
pub struct Archive {
    pub count: usize,
    pub works: Vec<Work>,
    pub open: bool,
}

/// 옮긴 작업이 쓰는 폴더 가운데 새 프로젝트에 없는 것.
#[derive(Clone, Debug, Deserialize)]
pub struct Moved {
    pub project: SharedString,
    pub name: SharedString,
    pub missing: Vec<Folder>,
}

/// 앱이 백본에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    Open { key: SharedString },
    Move { key: SharedString, project: SharedString },
    /// title이 비었으면 원래 이름으로 되돌린다.
    Rename { key: SharedString, title: String },
    Archive { key: SharedString, on: bool },
    Erase { key: SharedString },
    /// 맞는 일만 보인다. 비었으면 모두 보인다.
    Find { text: String },
    /// 끝난 일이나 치워 둔 일까지 모두 펼치거나 다시 접는다.
    More { id: SharedString },
}

impl Sent for Command {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::Output;

    #[test]
    fn moves_a_work_to_another_project() {
        let Output::Moved(moved) = serde_json::from_str(r#"{"moved":{"project":"p","name":"shop","missing":[{"path":"/dev/web","label":"web"}]}}"#).unwrap() else { panic!() };
        assert_eq!(moved.missing[0].label, "web");
        let sent = |command| serde_json::to_string(&command).unwrap();
        assert_eq!(sent(Command::Move { key: "k".into(), project: "p".into() }), r#"{"do":"move","key":"k","project":"p"}"#);
    }
}
