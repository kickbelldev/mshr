//! 백본의 같은 기능(bridge/features/task/)과 주고받는 모양. Command는 앱이 시키는 것이다.

use std::sync::Arc;

use gpui::SharedString;
use serde::Deserialize;

use crate::lib::wire::{Block, LogLine, Row, Said};

/// 결과나 할 일.
#[derive(Clone, Debug, Deserialize)]
pub struct Top {
    pub blocks: Vec<Block>,
    pub error: bool,
}

/// 접어 둔 한 줄과, 펼치면 나오는 것.
#[derive(Clone, Debug, Deserialize)]
pub struct Drawer {
    pub title: SharedString,
    pub hint: SharedString,
    #[serde(default)]
    pub mono: bool,
    pub blocks: Option<Vec<Block>>,
    pub rows: Option<Vec<Row>>,
    pub said: Option<Vec<Said>>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Detail {
    pub row: Row,
    pub status: SharedString,
    pub top: Vec<Top>,
    pub folds: Vec<Drawer>,
    pub acts: Acts,
}

/// 여기서 이 태스크만 할 수 있는 것
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Acts {
    pub stop: bool,
    /// 그대로 다시 돌리기
    pub again: bool,
    /// 실패한 것을 리드에게 고치게 하기
    pub fix: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DoingState {
    Open,
    Done,
    Failed,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Doing {
    pub id: SharedString,
    pub icon: SharedString,
    pub verb: SharedString,
    pub what: SharedString,
    pub state: DoingState,
    pub added: usize,
    pub removed: usize,
    pub lines: Vec<LogLine>,
    pub open: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StepShown {
    Said(Vec<Block>),
    Did(Doing),
}

#[derive(Clone, Debug, Deserialize)]
pub struct View {
    pub label: SharedString,
    pub title: Option<SharedString>,
    pub about: Option<SharedString>,
    pub note: Option<SharedString>,
    pub steps: Option<Vec<StepShown>>,
    pub excerpt: Option<Vec<LogLine>>,
    pub log: Option<Arc<Vec<LogLine>>>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Touched {
    pub path: SharedString,
    /// 코드 탭에서 이 파일의 경로
    pub code: Option<SharedString>,
    pub added: usize,
    pub removed: usize,
}

/// 고른 태스크가 하고 있는 일 (bridge/features/task/task.ts의 `TaskNow`).
#[derive(Clone, Debug, Deserialize)]
pub struct TaskNow {
    pub id: SharedString,
    pub live: bool,
    pub views: Vec<View>,
    pub files: Vec<Touched>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{lib::wire::LogLook, wire::Output};

    #[test]
    fn reads_the_task_the_bridge_writes() {
        let Output::Task(Some(task)) = serde_json::from_str(include_str!("../../../bridge/features/task/task.fixture.json")).unwrap() else { panic!() };
        let steps = task.views[0].steps.as_ref().unwrap();
        assert!(matches!(steps[0], StepShown::Said(_)));
        assert!(steps.iter().any(|step| matches!(step, StepShown::Did(doing) if doing.state == DoingState::Failed && doing.lines.iter().any(|line| line.look == Some(LogLook::Error)))));
        assert!(task.live && task.views[1].log.is_some());
        assert!(matches!(serde_json::from_str(r#"{"task":null}"#).unwrap(), Output::Task(None)));
        let Output::Doing(doing) = serde_json::from_str(r#"{"doing":{"cart":"Editing Cart.tsx"}}"#).unwrap() else { panic!() };
        assert_eq!(doing["cart"], "Editing Cart.tsx");
    }
}
