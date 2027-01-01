//! 백본의 같은 기능(bridge/features/projects/)과 주고받는 모양. Command는 앱이 시키는 것이다.

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::bridge::Sent;

#[derive(Clone, Debug, Deserialize)]
pub struct Project {
    pub id: SharedString,
    pub name: SharedString,
    pub folders: Vec<Folder>,
    /// 이 프로젝트의 작업이 묻지 않고 쓰는 연결된 도구
    #[serde(default)]
    pub tools: Vec<Tool>,
}

/// id는 에이전트가 부르는 이름이고, service와 name은 그것을 나눠 보이는 말이다.
#[derive(Clone, Debug, Deserialize)]
pub struct Tool {
    pub id: SharedString,
    pub service: SharedString,
    pub name: SharedString,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Folder {
    pub path: SharedString,
    pub label: SharedString,
    /// 사본(worktree)을 만들어 고칠 수 있다. 커밋이 있는 Git 저장소만 된다. 프로젝트의 폴더에만 있다.
    #[serde(default)]
    pub apart: bool,
    /// 사본을 만들면 에이전트보다 먼저 돌릴 준비 명령. 이것도 프로젝트의 폴더에만 있다.
    #[serde(default)]
    pub setup: SharedString,
}

/// 프로젝트에 등록할 폴더와 그 준비 명령.
#[derive(Clone, Debug, Serialize)]
pub struct Member {
    pub path: SharedString,
    pub setup: SharedString,
}

/// 앱이 백본에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    /// id가 없으면 새로 만든다.
    Project { id: Option<SharedString>, name: String, folders: Vec<Member> },
    Remove { id: SharedString },
    /// 이 도구들은 다시 묻는다.
    Revoke { id: SharedString, tools: Vec<SharedString> },
}

impl Sent for Command {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::Output;

    #[test]
    fn reads_what_the_bridge_says_about_projects() {
        assert!(matches!(serde_json::from_str(r#"{"saved":null}"#).unwrap(), Output::Saved(None)));
        let sent = |command| serde_json::to_string(&command).unwrap();
        assert_eq!(sent(Command::Project { id: None, name: "shop".into(), folders: vec![Member { path: "/dev/api".into(), setup: "npm ci".into() }] }), r#"{"do":"project","id":null,"name":"shop","folders":[{"path":"/dev/api","setup":"npm ci"}]}"#);
        assert_eq!(sent(Command::Revoke { id: "p1".into(), tools: vec!["mcp__gmail__send".into()] }), r#"{"do":"revoke","id":"p1","tools":["mcp__gmail__send"]}"#);
    }
}
