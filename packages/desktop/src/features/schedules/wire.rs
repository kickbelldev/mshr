//! 백본의 같은 기능(bridge/features/schedules/)과 주고받는 모양. Command는 앱이 시키는 것이다.

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::{bridge::Sent, features::{projects::wire::Folder, settings::wire::Way}};

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Every {
    Once,
    Hour,
    Week,
}

/// 고르는 중인 때. 고르지 않은 칸도 함께 있다. days는 요일이고 일요일이 0, time은 사용자가 쓴 그대로다.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Draft {
    pub every: Every,
    pub day: SharedString,
    pub days: Vec<u8>,
    pub time: SharedString,
}

/// 고를 수 있는 날과, 그 말의 차례로 놓은 요일.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Calendar {
    pub days: Vec<Day>,
    pub week: Vec<Weekday>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Day {
    pub day: SharedString,
    pub label: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Weekday {
    pub day: u8,
    pub label: SharedString,
}

/// 고른 때를 읽은 것. ok가 아니면 label은 까닭이다.
#[derive(Clone, Debug, Deserialize)]
pub struct Timing {
    pub ok: bool,
    pub label: SharedString,
    pub next: SharedString,
}

/// 붙인 파일
#[derive(Clone, Debug, Deserialize)]
pub struct Attachment {
    pub path: SharedString,
    pub name: SharedString,
}

/// 예약 하나.
#[derive(Clone, Debug, Deserialize)]
pub struct Schedule {
    pub id: SharedString,
    /// 속한 프로젝트의 id. 없으면 비어 있다.
    pub project: SharedString,
    pub title: SharedString,
    pub text: SharedString,
    pub files: Vec<Attachment>,
    pub folders: Vec<Folder>,
    pub agent: SharedString,
    pub model: Option<SharedString>,
    pub apart: Way,
    pub review: bool,
    pub web: bool,
    pub skills: Vec<SharedString>,
    /// 비용 상한 (달러)
    pub limit: Option<u32>,
    pub when: SharedString,
    pub draft: Draft,
    /// 다음 때. 꺼 두었거나 지나갔으면 비어 있다.
    pub next: SharedString,
    /// 목록에 쓸 짧은 것
    pub short: SharedString,
    pub on: bool,
    /// 때가 됐는데 지난번 일이 아직 끝나지 않았다.
    pub waits: bool,
    /// 지난번에 맡기지 못한 까닭
    pub why: Option<SharedString>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct AllSchedules {
    pub cards: Vec<Schedule>,
    pub calendar: Calendar,
}

/// 예약하거나 고친 결과.
#[derive(Clone, Debug, Deserialize)]
pub struct Booked {
    pub ok: bool,
    pub note: SharedString,
    pub id: SharedString,
}

/// 앱이 백본에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    Timing { when: Draft },
    /// id가 없으면 새 예약이다. project와 folders가 비었으면 폴더 없이 맡긴다.
    Book { id: Option<SharedString>, when: Draft, project: Option<SharedString>, folders: Vec<SharedString>, agent: SharedString, model: Option<SharedString>, text: String, files: Vec<SharedString>, apart: Way, review: bool, skills: Vec<SharedString>, web: bool, limit: Option<u32> },
    Pause { id: SharedString, on: bool },
    Run { id: SharedString },
    Unbook { id: SharedString },
}

impl Sent for Command {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_the_bridge_sends() {
        let all: AllSchedules = serde_json::from_str(include_str!("../../../bridge/features/schedules/schedules.fixture.json")).unwrap();
        assert_eq!((all.calendar.days.len(), all.calendar.week.len()), (90, 7));
        let [daily, once] = &all.cards[..] else { panic!("two schedules") };
        assert_eq!((daily.draft.every, &daily.draft.days[..], daily.on), (Every::Week, &[1, 2, 3, 4, 5][..], true));
        assert_eq!((once.draft.every, once.on, once.why.is_some(), once.files.len()), (Every::Once, false, true, 1));
    }
}
