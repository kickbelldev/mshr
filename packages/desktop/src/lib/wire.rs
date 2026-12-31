//! 여러 기능이 백본과 함께 쓰는 모양.

use gpui::SharedString;
use serde::Deserialize;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Done,
    Failed,
    Blocked,
    Working,
    User,
    Lead,
    Member,
    Queued,
    #[default]
    Pending,
    Removed,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Mark {
    pub icon: Option<SharedString>,
    pub logo: Option<SharedString>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Row {
    pub id: SharedString,
    pub title: SharedString,
    pub mono: bool,
    pub tone: Tone,
    pub look: SharedString,
    pub icon: SharedString,
    pub mark: Mark,
    pub by: Option<SharedString>,
    pub note: SharedString,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BlockKind {
    Text,
    Heading,
    Item,
    Quote,
    Code,
    Table,
    Image,
    Rule,
}

/// 그림 파일과 그 크기.
#[derive(Clone, Debug, Deserialize)]
pub struct Picture {
    pub file: SharedString,
    pub width: f32,
    pub height: f32,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Run {
    pub text: SharedString,
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub code: bool,
    pub link: Option<SharedString>,
    /// 이 컴퓨터의 파일로 가는 주소. 어느 파일인지는 백본이 정한다.
    pub file: Option<SharedString>,
    /// 컨텍스트의 이 파일로 이어진다. missing이면 아직 없는 노트의 이름이다.
    pub note: Option<SharedString>,
    #[serde(default)]
    pub missing: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Block {
    pub kind: BlockKind,
    pub runs: Vec<Run>,
    /// 목록에서 들어간 만큼, 제목이면 그 단계
    #[serde(default)]
    pub depth: usize,
    pub mark: Option<SharedString>,
    /// 표의 줄마다의 칸. 첫 줄은 제목이다.
    #[serde(default)]
    pub rows: Vec<Vec<Vec<Run>>>,
    pub picture: Option<Picture>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Party {
    pub name: SharedString,
    pub id: Option<SharedString>,
    pub mark: Option<Mark>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Said {
    pub from: Party,
    pub to: Vec<Party>,
    pub when: SharedString,
    pub text: Vec<Block>,
    pub answer: Option<Vec<Block>>,
    pub note: Option<SharedString>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogLook {
    Error,
    Added,
    Removed,
    Head,
}

#[derive(Clone, Debug, Deserialize)]
pub struct LogLine {
    pub text: SharedString,
    pub look: Option<LogLook>,
}

impl LogLine {
    /// 화면에 보이는 한 줄과, 거기서 앞에 붙인 글자의 수.
    pub fn shown(&self) -> (SharedString, usize) {
        let sign = match self.look {
            Some(LogLook::Added) => "+ ",
            Some(LogLook::Removed) => "- ",
            _ => return (self.text.clone(), 0),
        };
        (format!("{sign}{}", self.text).into(), sign.len())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum How {
    Added,
    Deleted,
    Changed,
    Renamed,
}

/// 무엇으로 보일까 (bridge/lib/kinds.ts). File은 앱이 그리지 못해 다른 앱에서 연다.
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Doc,
    Table,
    Image,
    File,
    #[default]
    Code,
}

/// 코드에서 무엇인지. 색을 고르는 데 쓴다.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Token {
    Keyword,
    String,
    Comment,
    Number,
    Name,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PartKind {
    Same,
    Fold,
    Changed,
    Added,
    Removed,
}

/// 나란히 보일 그림 하나. path는 Changed의 것이다.
#[derive(Clone, Debug, Deserialize)]
pub struct Shot {
    pub path: SharedString,
    pub name: SharedString,
    #[serde(flatten)]
    pub picture: Picture,
}

#[derive(Clone, Debug, Deserialize)]
pub struct CellLink {
    pub row: usize,
    pub column: usize,
    pub to: SharedString,
}

/// 고른 결과를 그릴 것 (bridge/features/results/results.ts의 `Page`). 종류에 맞는 것 하나만 있다.
#[derive(Clone, Debug, Deserialize)]
pub struct Page {
    pub path: SharedString,
    #[serde(default)]
    pub blocks: Vec<Block>,
    #[serde(default)]
    pub rows: Vec<Vec<SharedString>>,
    /// 웹 주소가 적힌 칸. 줄과 자리의 차례대로 있다.
    #[serde(default)]
    pub links: Vec<CellLink>,
    #[serde(default)]
    pub pictures: Vec<Shot>,
    pub bytes: Option<u64>,
    pub note: Option<SharedString>,
}
