//! 백본의 같은 기능(bridge/features/context/)과 주고받는 모양. Command는 앱이 시키는 것이다.

use std::sync::Arc;

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::{
    bridge::Sent,
    lib::wire::{How, Kind, Page, Run},
};

/// 컨텍스트 폴더의 파일 하나.
#[derive(Clone, Debug, Deserialize)]
pub struct Filed {
    pub path: SharedString,
    pub name: SharedString,
    pub kind: Kind,
    /// 찾았을 때, 그 말이 있는 줄
    pub line: Option<SharedString>,
}

/// 보고 있는 프로젝트의 컨텍스트 폴더 (bridge/features/context/project-page.ts의 `Folder`).
#[derive(Clone, Debug, Deserialize)]
pub struct Papers {
    pub project: SharedString,
    pub files: Vec<Filed>,
    /// 비어 있는 것까지
    pub folders: Vec<SharedString>,
}

/// 고른 파일 (bridge/features/context/project-page.ts의 `Note`).
#[derive(Clone, Debug, Deserialize)]
pub struct Leaf {
    pub project: SharedString,
    /// 여기서 고칠 수 없는 파일이면 없다.
    pub text: Option<String>,
    pub page: Arc<Page>,
    pub kind: Kind,
    pub name: SharedString,
    pub when: SharedString,
    pub work: Option<SharedString>,
    /// 이 글을 고친 일의 코드가 아직 사용자의 폴더에 없다.
    pub ahead: bool,
    pub rules: bool,
    pub back: Vec<Backlink>,
}

/// 여기로 이어진 파일과, 그 링크가 있는 줄.
#[derive(Clone, Debug, Deserialize)]
pub struct Backlink {
    pub path: SharedString,
    pub name: SharedString,
    pub kind: Kind,
    pub line: Vec<Run>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Found {
    pub text: SharedString,
    pub hits: Vec<Filed>,
}

/// 쓴 노트를 저장했거나 못 했다. now: 그새 에이전트가 고쳤으면 지금의 글.
#[derive(Clone, Debug, Deserialize)]
pub struct Jotted {
    pub ok: bool,
    #[serde(default)]
    pub path: SharedString,
    #[serde(default)]
    pub note: SharedString,
    pub now: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HandedState {
    Given,
    /// 사용자가 되돌렸다.
    Back,
    /// 그 뒤에 또 바뀌어 되돌릴 수 없다.
    Moved,
}

/// 보고 있는 일이 컨텍스트에서 바꾼 파일 (bridge/entities/context/span.ts의 `Handed`).
#[derive(Clone, Debug, Deserialize)]
pub struct Handed {
    pub path: SharedString,
    pub name: SharedString,
    pub how: How,
    pub text: SharedString,
    pub state: HandedState,
}

/// 앱이 백본에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    /// 프로젝트의 컨텍스트 폴더를 보거나, 그만 본다.
    Context { id: Option<SharedString>, path: Option<SharedString> },
    Note { path: SharedString },
    Hunt { text: String },
    /// path가 없으면 새 노트다. was: 고치기 시작할 때의 글.
    Jot { path: Option<SharedString>, name: String, text: String, was: Option<String> },
    Drop { files: Vec<String>, under: SharedString },
    Toss { path: SharedString },
    /// 컨텍스트의 파일이나 폴더(None)를 다른 앱에서 연다.
    Outside { path: Option<SharedString> },
    /// 컨텍스트에서 바뀐 파일을 되돌리거나 다시 넣는다.
    Swap { path: SharedString },
}

impl Sent for Command {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::Output;

    /// 프로젝트 화면과 넘겨받은 파일 (context.test.ts가 고쳐 쓴다).
    #[test]
    fn reads_the_context_the_bridge_writes() {
        let lines: Vec<Output> = serde_json::from_str(include_str!("../../../bridge/features/context/context.fixture.json")).unwrap();
        let [Output::Folder(papers), Output::Note(leaf), Output::Found(found), Output::Jotted(jotted), Output::Handed(handed)] = lines.as_slice() else { panic!() };
        assert_eq!((papers.files[0].path.as_ref(), papers.folders.contains(&"memory".into())), ("AGENTS.md", true));
        let links = leaf.page.blocks.iter().flat_map(|block| &block.runs).filter_map(|run| Some((run.note.clone()?.to_string(), run.missing))).collect::<Vec<_>>();
        assert_eq!(links, [("memory/쿠폰 사용.md".to_string(), false), ("적립금".to_string(), true)]);
        assert!(leaf.ahead && leaf.text.is_some() && leaf.back[0].line.iter().any(|run| run.note.is_some()));
        assert!(found.hits.iter().any(|hit| hit.line.is_some()));
        assert!(!jotted.ok && jotted.now.is_some());
        assert_eq!((handed[0].how, handed[0].state), (How::Changed, HandedState::Given));
        let sent = |command| serde_json::to_string(&command).unwrap();
        assert_eq!(sent(Command::Jot { path: None, name: "a".into(), text: "b".into(), was: None }), r#"{"do":"jot","path":null,"name":"a","text":"b","was":null}"#);
        assert_eq!(sent(Command::Context { id: None, path: None }), r#"{"do":"context","id":null,"path":null}"#);
    }
}
