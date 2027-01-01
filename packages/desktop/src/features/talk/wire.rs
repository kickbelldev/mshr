//! 백본의 같은 기능(bridge/features/talk/)과 주고받는 모양. Command는 앱이 시키는 것이다.

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::{
    bridge::Sent,
    features::{
        handover::wire::{Pull, Take},
        map::wire::Ask,
        results::wire::Remark,
        settings::wire::Way,
    },
    lib::wire::{Block, Mark, Row},
};

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LeadAction {
    Stop,
    Resume,
    Begin,
    /// 새로 쓴 스킬을 읽는다.
    Read,
    /// 실패한 태스크를 고치거나 다시 돌린다.
    Mend,
    /// 닿은 비용 상한을 올리고 이어서 하게 한다.
    Raise,
}

/// 사용자와 리드가 나눈 말 하나.
#[derive(Clone, Debug, Deserialize)]
pub struct Talk {
    pub mine: bool,
    pub text: Vec<Block>,
    /// 무엇이 실패했다는 말
    pub failed: bool,
}

/// 앱에서 맡긴 요청과 그 일을 이끄는 에이전트.
#[derive(Clone, Debug, Deserialize)]
pub struct Request {
    pub key: SharedString,
    pub talk: Vec<Talk>,
    pub agent: Mark,
    /// 아래쪽 칸에 보일 한 줄과, 나눈 말이 다 보일 때 그 끝에 적을 지금 하는 일
    pub line: SharedString,
    pub doing: Option<SharedString>,
    pub working: bool,
    /// 리드나 태스크가 돌고 있어 멈출 수 있다.
    pub stops: bool,
    pub failed: bool,
    pub action: Option<LeadAction>,
    /// 이 일이 쓴 스킬의 초안
    pub draft: Option<SharedString>,
    /// 실패한 태스크들. action이 Mend일 때만 있다.
    #[serde(default)]
    pub broken: Vec<SharedString>,
    /// broken 가운데 리드가 고칠 것이 있다. 사용자가 멈춘 것뿐이면 없다.
    #[serde(default)]
    pub fix: bool,
    /// 지도가 생기기 전에 리드가 물은 것
    #[serde(default)]
    pub asks: Vec<Ask>,
    /// 올릴 수 있는 비용 상한 (달러). action이 Raise일 때만 있다.
    #[serde(default)]
    pub raises: Vec<u32>,
    /// 일이 다 끝났을 때의 보고
    pub report: Option<Report>,
    /// 따로 고친 것을 사용자가 자기 폴더에 넣을 수 있다.
    pub take: Option<Take>,
    /// 폴더 없이 맡긴 일이라, 결과를 사용자가 고른 곳에 저장한다.
    #[serde(default)]
    pub keep: bool,
    /// 만든 브랜치를 아직 올리지 않았다.
    #[serde(default)]
    pub waits: bool,
    /// 올린 풀 리퀘스트
    #[serde(default)]
    pub pulls: Vec<Pull>,
}

/// checks: 통과한 명령들.
#[derive(Clone, Debug, Deserialize)]
pub struct Report {
    pub text: Vec<Block>,
    pub checks: Vec<Check>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Check {
    pub id: SharedString,
    pub title: SharedString,
}

/// 앱 밖에서 하던 일. 여기서 말을 쓰면 앱이 리드를 붙여 이어 한다.
#[derive(Clone, Debug, Deserialize)]
pub struct Join {
    pub key: SharedString,
    /// 다른 곳에서 아직 돌고 있다. 가져오겠다고 한 뒤에만 말을 쓸 수 있다.
    pub held: Option<Held>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Held {
    pub mark: Mark,
    pub line: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Agent {
    pub name: SharedString,
    pub label: SharedString,
    pub logo: SharedString,
    pub ready: bool,
    /// 고를 수 있는 모델. 없으면 에이전트의 설정을 따를 뿐이다.
    pub models: Vec<Model>,
    /// 고를 수 있는 비용 상한 (달러). 비용을 알려 주지 않는 에이전트면 비어 있다.
    pub limits: Vec<u32>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Model {
    pub id: SharedString,
    pub label: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Started {
    pub ok: bool,
    pub note: SharedString,
}

/// 다시 돌리기 전에 물을 것: 이미 했거나 하고 있는 나머지가 어떻게 되는지.
#[derive(Clone, Debug, Deserialize)]
pub struct Weighed {
    pub ids: Vec<SharedString>,
    pub title: SharedString,
    pub groups: Vec<Affected>,
    pub kept: Option<SharedString>,
}

/// more: 줄로 적지 않은 것이 몇 개인지.
#[derive(Clone, Debug, Deserialize)]
pub struct Affected {
    pub label: SharedString,
    pub rows: Vec<Row>,
    pub more: Option<SharedString>,
}

/// 앱이 백본에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    /// project와 folders가 비었으면 폴더 없이 맡긴다.
    Start { project: Option<SharedString>, folders: Vec<SharedString>, agent: SharedString, model: Option<SharedString>, text: String, files: Vec<SharedString>, apart: Way, review: bool, skills: Vec<SharedString>, web: bool, limit: Option<u32>, makes: Option<&'static str> },
    Begin,
    Say { text: String, files: Vec<SharedString>, notes: Vec<Remark>, id: Option<SharedString> },
    /// taken: 먼저 하던 에이전트의 몫까지 가져온다.
    Join { agent: SharedString, text: String, files: Vec<SharedString>, taken: bool },
    Mend { ids: Vec<SharedString> },
    /// 끝난 태스크를 그대로 다시 돌린다. 다른 태스크도 달라지면 sure가 아닐 때는 Output::Weighed가 먼저 온다.
    Again { ids: Vec<SharedString>, sure: bool },
    /// 이 태스크만 멈춘다.
    Halt { id: SharedString },
    Resume,
    /// limit이 없으면 상한을 없앤다.
    Raise { limit: Option<u32> },
    Stop,
}

impl Sent for Command {}

#[cfg(test)]
mod tests {
    use crate::wire::Output;

    /// 백본이 실제로 만든 것(rerun.test.ts가 고쳐 쓴다)을 앱이 읽을 수 있는가.
    #[test]
    fn reads_what_a_rerun_would_change() {
        let Output::Weighed(weighed) = serde_json::from_str(include_str!("../../../bridge/features/talk/weighed.fixture.json")).unwrap() else { panic!() };
        let [asks, maybe] = &weighed.groups[..] else { panic!() };
        assert_eq!((weighed.ids.len(), weighed.kept.is_some()), (1, true));
        assert_eq!((asks.rows[0].title.as_ref(), asks.more.is_none()), ("규칙 승인", true));
        assert_eq!((maybe.rows[0].mono, maybe.more.is_some()), (true, true));
    }
}
