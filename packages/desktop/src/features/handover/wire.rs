//! 다리의 같은 기능(bridge/features/handover/)과 주고받는 모양. Command는 앱이 시키는 것이다.

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::bridge::Sent;

#[derive(Clone, Debug, Deserialize)]
pub struct Pull {
    pub label: SharedString,
    pub url: SharedString,
}

/// 풀 리퀘스트로 올리기 전에 보일 것 (bridge/features/handover/pull-requests.ts의 `Proposal`).
#[derive(Clone, Debug, Deserialize)]
pub struct Proposal {
    pub key: SharedString,
    pub about: SharedString,
    pub title: String,
    pub body: String,
    pub notes: Vec<SharedString>,
}

/// 고친 폴더를 열 수 있는 앱.
#[derive(Clone, Debug, Deserialize)]
pub struct Opener {
    pub id: SharedString,
    pub label: SharedString,
    pub kind: OpenerKind,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OpenerKind {
    Editor,
    Terminal,
    Folder,
}

/// clash: 사용자도 같은 곳을 고쳐 넣지 못했다는 말. pull: 더할 수 있는 풀 리퀘스트.
#[derive(Clone, Debug, Deserialize)]
pub struct Take {
    pub clash: Option<SharedString>,
    pub pull: Option<SharedString>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TakeHow {
    /// 내 폴더에 커밋하지 않은 수정으로
    Apply,
    /// 새 브랜치로
    Branch,
    /// 나도 고친 곳을 리드가 합치게 한다.
    Combine,
    /// 올린 풀 리퀘스트에 더한다.
    Extend,
}

/// 앱이 다리에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    /// 따로 고친 것을 넣는다.
    Take { how: TakeHow },
    Propose,
    Publish { key: SharedString, title: String, body: String, draft: bool },
    /// 고친 폴더를 이 앱에서 연다.
    Launch { app: SharedString },
}

impl Sent for Command {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_how_to_take_what_was_made() {
        let sent = |command| serde_json::to_string(&command).unwrap();
        assert_eq!(sent(Command::Take { how: TakeHow::Combine }), r#"{"do":"take","how":"combine"}"#);
    }
}
